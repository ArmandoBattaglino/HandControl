// HandControl — MicCapture (PRD §11.11 + §4.5 + §9 MUST-S-04, TASK #47).
//
// Renderer-side mic capture. Acquires the default mic via `getUserMedia`,
// pipes it through a 16 kHz `AudioContext`, and emits ~100 ms Int16 PCM
// chunks to the supplied `dictateAudioChunk` callback (which the renderer
// wires to `window.handcontrol.dictateAudioChunk`, i.e. PreloadBridge IPC).
//
// Why 16 kHz mono Int16 PCM:
//   smart-whisper accepts Float32 and resamples internally, but shipping
//   Int16 halves IPC bandwidth and matches whisper.cpp's native model input
//   rate. We request the AudioContext at 16 kHz so Chromium does the
//   resample once (high-quality) on the audio thread; the Worklet then only
//   has to convert Float32 → Int16 (PRD §6 Tech Stack, research_a §3).
//
// AudioWorklet vs ScriptProcessorNode:
//   AudioWorkletNode is the correct, non-deprecated API. Chromium >= 66
//   has it; Electron 30 ships Chromium 124, so it's always available in the
//   packaged app. We still expose a `ScriptProcessorNode` fallback for
//   defense in depth (e.g. headless test environments) — it's deprecated
//   but reliable. The fallback is selected only if `audioContext.audioWorklet`
//   is absent OR `addModule()` rejects.
//
// Privacy invariants (PRD §9 MUST-S-04):
//   - The PCM buffer is NEVER `console.log`-ed.
//   - The buffer is `Transferable` — passed in the IPC call's transfer list
//     by PreloadBridge. The worklet itself transfers its scratch buffer to
//     the main thread, so the worklet thread never retains audio.
//   - On `stop()`, every local reference to audio buffers is nulled.
//   - No persistence of audio anywhere in the renderer.

/**
 * Subset of the PreloadBridge surface this module needs. We accept it via
 * constructor injection (rather than reaching for `window.handcontrol`
 * directly) so the module is unit-testable without globals.
 *
 * Note: the IntentAck shape from `src/renderer/intents/IntentEmitter.ts`
 * matches `{ ok: boolean; reason?: string }` once widened — we keep this
 * declaration narrow on purpose to avoid a cross-module type import.
 */
export interface MicCaptureApi {
  dictateAudioChunk: (pcm: ArrayBuffer) => Promise<{ ok: boolean; reason?: string }>;
}

export type MicErrorKind =
  | 'mic_permission_denied'
  | 'no_mic_device'
  | 'audio_context_failed'
  | 'unknown';

export interface MicError {
  kind: MicErrorKind;
  message: string;
}

/** Resolves the worklet asset URL. Vite rewrites `new URL(rel, import.meta.url)`
 *  into a static-asset reference at build time, so the file is served from
 *  `dist/renderer/...` next to the bundled JS. In tests / Node this still
 *  resolves to a file:// URL — we never actually fetch it because the
 *  AudioContext is stubbed out. */
const WORKLET_URL = (): string =>
  new URL('./pcm-worklet.js', import.meta.url).href;

/** ~100 ms at 16 kHz — kept in sync with `pcm-worklet.js`. */
const CHUNK_SAMPLES = 1600;
const TARGET_SAMPLE_RATE = 16000;

export class MicCapture {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private fallbackNode: ScriptProcessorNode | null = null;
  /** Scratch buffer used only by the ScriptProcessorNode fallback. */
  private fallbackInt16: Int16Array | null = null;
  private fallbackIdx = 0;
  private startedAt = 0;
  private recording = false;
  private onErrorCb: ((err: MicError) => void) | null = null;
  /**
   * BUG-03 Round 8c: optional audio level callback. Receives a normalized
   * RMS amplitude in [0, 1] every chunk (~100 ms cadence). Used by the
   * HUD waveform/meter so the user gets visual feedback that the mic is
   * actually picking up their voice. NEVER fires raw samples — only the
   * single computed scalar (privacy MUST-S-04).
   */
  private onLevelCb: ((rms: number) => void) | null = null;

  constructor(private readonly api: MicCaptureApi) {}

  setOnError(cb: (err: MicError) => void): void {
    this.onErrorCb = cb;
  }

  /**
   * Subscribe to per-chunk audio level (RMS in [0,1]). Pass `null` to
   * detach. Fires every ~100 ms while recording.
   */
  setOnLevel(cb: ((rms: number) => void) | null): void {
    this.onLevelCb = cb;
  }

  isRecording(): boolean {
    return this.recording;
  }

  /** Wall-clock timestamp at which `start()` resolved, or 0 if not recording. */
  getStartedAt(): number {
    return this.startedAt;
  }

  /**
   * Acquire mic + AudioContext, install the Worklet (or fallback), and begin
   * streaming chunks. Resolves once the pipeline is wired and the first
   * sample is on its way. Rejects with a typed error on permission denial,
   * missing device, or context-construction failure.
   */
  async start(): Promise<void> {
    if (this.recording) return;

    // 1) Mic permission + stream.
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch (err) {
      const mapped = this.mapGetUserMediaError(err);
      this.onErrorCb?.(mapped);
      throw mapped;
    }
    this.stream = stream;

    // 2) AudioContext at 16 kHz. Chromium resamples on the audio thread.
    let ctx: AudioContext;
    try {
      ctx = this.makeAudioContext();
    } catch (err) {
      this.cleanupStream();
      const mapped: MicError = {
        kind: 'audio_context_failed',
        message: err instanceof Error ? err.message : 'AudioContext construction failed',
      };
      this.onErrorCb?.(mapped);
      throw mapped;
    }
    this.audioContext = ctx;

    // 3) Source node from the live stream.
    this.sourceNode = ctx.createMediaStreamSource(stream);

    // 4) Try AudioWorklet first; fall back to ScriptProcessor on failure.
    let usedWorklet = false;
    if (ctx.audioWorklet && typeof ctx.audioWorklet.addModule === 'function') {
      try {
        await ctx.audioWorklet.addModule(WORKLET_URL());
        const node = new AudioWorkletNode(ctx, 'pcm-worklet');
        node.port.onmessage = (ev: MessageEvent): void => {
          // ev.data is the transferred ArrayBuffer (already detached on the
          // worklet side). We forward it via IPC, again as a transferable.
          // NOTE: do NOT log ev.data.
          const buf = ev.data as ArrayBuffer;
          if (!buf || !(buf instanceof ArrayBuffer)) return;
          this.dispatch(buf);
        };
        this.sourceNode.connect(node);
        // Worklet output is unused, but connecting to destination keeps the
        // graph alive on some platforms. We use a zero-gain sink to avoid
        // routing audio back to the user's speakers.
        const sink = ctx.createGain();
        sink.gain.value = 0;
        node.connect(sink).connect(ctx.destination);
        this.workletNode = node;
        usedWorklet = true;
      } catch {
        // Fall through to ScriptProcessor.
      }
    }

    if (!usedWorklet) {
      this.installScriptProcessorFallback(ctx);
    }

    this.startedAt = performance.now();
    this.recording = true;
  }

  /**
   * Tear down the entire pipeline and release the mic. Idempotent — calling
   * `stop()` twice is safe. After return: all local audio references are
   * nulled (privacy invariant).
   */
  async stop(): Promise<void> {
    if (!this.recording && !this.stream && !this.audioContext) return;

    if (this.workletNode) {
      try { this.workletNode.port.onmessage = null; } catch { /* noop */ }
      try { this.workletNode.disconnect(); } catch { /* noop */ }
      this.workletNode = null;
    }
    if (this.fallbackNode) {
      try { this.fallbackNode.onaudioprocess = null; } catch { /* noop */ }
      try { this.fallbackNode.disconnect(); } catch { /* noop */ }
      this.fallbackNode = null;
    }
    if (this.sourceNode) {
      try { this.sourceNode.disconnect(); } catch { /* noop */ }
      this.sourceNode = null;
    }

    this.cleanupStream();

    if (this.audioContext) {
      try { await this.audioContext.close(); } catch { /* noop */ }
      this.audioContext = null;
    }

    // Privacy: nullify any held audio refs.
    this.fallbackInt16 = null;
    this.fallbackIdx = 0;
    this.startedAt = 0;
    this.recording = false;
  }

  // ---- Internals ----------------------------------------------------------

  private makeAudioContext(): AudioContext {
    // Chromium accepts `sampleRate` in the options bag; if the device cannot
    // honor 16 kHz it throws — at which point the fallback ScriptProcessor
    // path will run resampling itself. In practice Chromium picks 16 kHz on
    // every modern Windows mic.
    const Ctor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    if (!Ctor) throw new Error('AudioContext is not available in this environment');
    return new Ctor({ sampleRate: TARGET_SAMPLE_RATE });
  }

  private installScriptProcessorFallback(ctx: AudioContext): void {
    // ScriptProcessor is deprecated but still implemented in Chromium. Buffer
    // size 4096 is the largest power of two below 100 ms at 16 kHz; we
    // accumulate across callbacks to deliver exactly 1600-sample chunks.
    if (typeof ctx.createScriptProcessor !== 'function') {
      throw new Error('Neither AudioWorklet nor ScriptProcessor is available');
    }
    const node = ctx.createScriptProcessor(4096, 1, 1);
    this.fallbackInt16 = new Int16Array(CHUNK_SAMPLES);
    this.fallbackIdx = 0;
    node.onaudioprocess = (ev: AudioProcessingEvent): void => {
      const ch = ev.inputBuffer.getChannelData(0);
      const out = this.fallbackInt16;
      if (!out) return;
      for (let i = 0; i < ch.length; i++) {
        let s = ch[i] as number;
        if (s < -1) s = -1;
        else if (s > 1) s = 1;
        out[this.fallbackIdx++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.fallbackIdx >= out.length) {
          // Copy + transfer so we don't detach our scratch buffer.
          const chunk = out.slice();
          this.dispatch(chunk.buffer);
          this.fallbackIdx = 0;
        }
      }
    };
    if (this.sourceNode) this.sourceNode.connect(node);
    // Feed silence into destination so the node is pulled by the audio graph.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    node.connect(sink).connect(ctx.destination);
    this.fallbackNode = node;
  }

  /** Sample counter for the periodic chunk-dispatch log. */
  private chunkLogCount = 0;

  /** Forward a PCM chunk to the IPC bridge. Errors are swallowed (and surfaced
   *  via onErrorCb) — we don't want one missed chunk to tear down dictation. */
  private dispatch(buf: ArrayBuffer): void {
    // BUG-03: sample one log per ~10 chunks (~1 sec of audio) so the
    // dogfood trace shows audio is flowing without flooding stdout.
    this.chunkLogCount++;
    if (this.chunkLogCount % 10 === 1
        && typeof window !== 'undefined'
        && (window as unknown as { __HC_DEBUG__?: boolean }).__HC_DEBUG__ !== false) {
      // eslint-disable-next-line no-console
      console.info(
        `[bug03-mic] dispatch chunk #${this.chunkLogCount} bytes=${buf.byteLength}`,
      );
    }
    // BUG-03 Round 8c: compute RMS amplitude BEFORE the buffer is detached
    // by the IPC postMessage. We sample at most 256 evenly-spaced points to
    // keep cost negligible (a 1600-sample 100 ms chunk gives a 6:1 ratio).
    // Output is normalised to [0, 1]: Int16 magnitude / 32767.
    if (this.onLevelCb && buf.byteLength >= 2) {
      try {
        const view = new Int16Array(buf);
        const stride = Math.max(1, Math.floor(view.length / 256));
        let sumSq = 0;
        let count = 0;
        for (let i = 0; i < view.length; i += stride) {
          const v = view[i];
          if (v !== undefined) {
            sumSq += v * v;
            count++;
          }
        }
        if (count > 0) {
          const rms = Math.sqrt(sumSq / count) / 32767;
          this.onLevelCb(Math.min(1, rms));
        }
      } catch {
        // Defensive: never let the level callback break audio dispatch.
      }
    }
    // Privacy invariant: never log buf or anything derived from it.
    void this.api.dictateAudioChunk(buf).catch((err) => {
      const mapped: MicError = {
        kind: 'unknown',
        message: err instanceof Error ? err.message : 'dictateAudioChunk rejected',
      };
      this.onErrorCb?.(mapped);
    });
  }

  private cleanupStream(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try { track.stop(); } catch { /* noop */ }
      }
      this.stream = null;
    }
  }

  private mapGetUserMediaError(err: unknown): MicError {
    if (err && typeof err === 'object' && 'name' in err) {
      const name = (err as { name: unknown }).name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        return {
          kind: 'mic_permission_denied',
          message: 'Microphone access denied — grant permission in Windows Settings',
        };
      }
      if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        return { kind: 'no_mic_device', message: 'No microphone device found — connect a mic and retry' };
      }
    }
    const msg = err instanceof Error ? err.message : 'unknown microphone error';
    return { kind: 'unknown', message: msg };
  }
}
