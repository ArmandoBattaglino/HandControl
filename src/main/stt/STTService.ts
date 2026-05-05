/**
 * STTService — PRD §11.11. Voice dictation engine for HandControl.
 *
 * The ONE module in the codebase allowed to import `smart-whisper` (lint-enforced
 * via `.eslintrc.cjs` no-restricted-imports rule). All offline transcription
 * flows through this class.
 *
 * Lifecycle:
 *   1. `init()` — locate the GGML model on disk, compute SHA-256, compare to
 *      pinned hashes (MUST-S-08). On mismatch, refuse to load and surface a
 *      categorized error. On missing file, do NOT throw — degrade gracefully:
 *      mark unavailable, emit toast, future `stop()` calls return
 *      `{success:false, error:'model_missing'}`.
 *   2. `start()` — reset audio buffer, mark active.
 *   3. `pushChunk(pcm)` — append Int16 PCM (16 kHz mono) to the buffer. Drops
 *      chunks when not active (defense in depth — FSMReducer should never call
 *      this outside DICTATING).
 *   4. `stop()` — concat buffer → Float32Array [-1, 1] → smart-whisper
 *      transcribe → forward transcript to `cb.injectText` (via OSController
 *      paste-with-clipboard-restore). Emit `{success}` only on `cb.onResult`.
 *   5. `dispose()` — free the model and clear references.
 *
 * Privacy invariants (MUST-S-04, MUST-S-05, DEC-016):
 *   - The transcript NEVER appears in `console.log/info/warn/error` calls.
 *   - The transcript is held in a single local variable, immediately handed to
 *     `cb.injectText`, then nulled. No retention beyond the in-flight call.
 *   - `cb.onResult` receives ONLY `{success, error?}` — error is a stable
 *     CATEGORY string (`audio_too_short`, `model_missing`, `transcribe_failed`,
 *     `model_load_failed`), NEVER a transcript fragment.
 *   - PCM buffers are dropped on the floor at `dispose()` and after each
 *     successful transcribe.
 *
 * Audio format: chunks arrive as ArrayBuffer of little-endian Int16 samples,
 * 16 kHz mono. The reducer guarantees this contract upstream (`DICTATE_AUDIO_CHUNK`
 * zod schema in `@shared/intents`). On stop, we concatenate all chunks into one
 * Int16Array, then convert to Float32 in [-1, 1] for smart-whisper.
 *
 * Language: per Research A and the agent prompt, default `language: 'auto'` is
 * mapped to smart-whisper's `language: undefined` (no override → autodetect).
 * Italian + English mixing is supported by Whisper's multilingual base model.
 */

import { app } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';

/**
 * Pinned SHA-256 hashes for the canonical ggml-* whisper.cpp models. The
 * placeholder constant `__PENDING__` mirrors `scripts/fetch-mediapipe.mjs` —
 * after first verified download the dev bakes the actual hash here. While
 * pending, `init()` computes the hash, logs it once at warn level, and
 * proceeds (Research A note: ship-and-pin pattern matches MediaPipe asset
 * bootstrap).
 */
export const WHISPER_MODEL_HASHES = {
  base: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
  small: '__PENDING__',
} as const;

export interface STTServiceOpts {
  /**
   * Override the model directory. If omitted, STTService searches in this
   * order:
   *   1. `<app.getPath('userData')>/whisper-models/`
   *   2. `<process.resourcesPath>/app.asar.unpacked/whisper-models/` (packaged)
   *   3. `<process.cwd()>/whisper-models/` (dev / repo root)
   */
  modelDir?: string;
  model: 'base' | 'small';
  /** 'auto' maps to whisper auto-detect (best for Italian + English mix). */
  language: 'auto' | 'it' | 'en';
}

export interface STTServiceCallbacks {
  /** Emitted on every dictation lifecycle completion. NEVER carries text. */
  onResult: (result: { success: boolean; error?: string }) => void;
  /** Wired to `OSController.pasteWithClipboardRestore`. */
  injectText: (text: string) => Promise<void>;
  /** Optional toast emitter — if omitted, missing-model warnings are console-only. */
  onToast?: (toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }) => void;
}

/** PCM is 16 kHz mono → 16000 samples per second; 0.5s = 8000 samples. */
const MIN_SAMPLES = 8000;

/**
 * Hard cap on the in-flight audio buffer. 60 s of 16 kHz Int16 mono ≈ 1.92 MB.
 * Any reasonable push-to-talk utterance fits comfortably under this cap; once
 * exceeded we assume the renderer is wedged in DICTATING and force-stop to
 * prevent unbounded main-process memory growth. Per SECURITY_AUDIT MEDIUM-2.
 */
const MAX_SAMPLES = 16000 * 60;

/** Max raw transcript length we'll forward to OS paste — defense against
 * runaway transcriptions. ~10k chars is many minutes of speech. */
const MAX_TRANSCRIPT_CHARS = 10_000;

/**
 * Categorized failure reasons emitted via `cb.onResult.error`. Stable strings
 * the renderer can switch on to surface localized messages.
 */
type STTErrorCode =
  | 'model_missing'
  | 'model_load_failed'
  | 'model_hash_mismatch'
  | 'audio_too_short'
  | 'audio_too_long'
  | 'transcribe_failed';

/**
 * BUG-03 (Step 4): factory used by tests/AppShell to override Worker construction.
 * Production code uses the default `node:worker_threads` Worker. Tests pass a
 * fake to avoid spawning the smart-whisper native runtime.
 */
export interface WorkerHandle {
  postMessage(msg: unknown, transferList?: Transferable[]): void;
  on(event: 'message', listener: (msg: unknown) => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  on(event: 'exit', listener: (code: number) => void): void;
  terminate(): Promise<number>;
}
export type WorkerFactory = (workerPath: string) => WorkerHandle;

const defaultWorkerFactory: WorkerFactory = (workerPath: string) =>
  new Worker(workerPath, {
    // BUG-03: maximised stack to absorb whisper.cpp's worst-case
    // allocations inside whisper_init_state / whisper_full. Default Node
    // thread stack on Windows is ~1 MB, which whisper.cpp regularly
    // overruns under specific input shapes — observed crash code
    // 0xC0000409 / STATUS_STACK_BUFFER_OVERRUN.
    resourceLimits: { stackSizeMb: 16 },
  }) as unknown as WorkerHandle;

export class STTService {
  /** True only when init succeeded. False when model was missing or hash mismatched. */
  private modelReady = false;
  /** Cached resolved path to the model file (set during init). */
  private resolvedModelPath: string | null = null;
  /** Why the model isn't ready, if applicable. */
  private notReadyReason: STTErrorCode | null = null;

  /** Audio assembly buffer — only appended while `active === true`. */
  private chunks: Int16Array[] = [];
  private active = false;
  /** Running sample count across all queued chunks. Mirrors the audio cap. */
  private bufferedSamples = 0;

  /** Set once an in-flight transcribe is running so a second `stop()` in flight
   * doesn't try to read a partial buffer. */
  private transcribing = false;

  /** BUG-03: persistent Worker that owns the smart-whisper handle. */
  private worker: WorkerHandle | null = null;
  /** Resolves once the worker reports `'ready'` after the init message. */
  private workerReady: Promise<void> | null = null;
  /** Pending transcribe response handler — non-null while a transcribe is in flight. */
  private pendingTranscribe: {
    resolve: (segments: Array<{ text: string }>) => void;
    reject: (err: Error) => void;
  } | null = null;
  private readonly workerFactory: WorkerFactory;

  constructor(
    private readonly opts: STTServiceOpts,
    private readonly cb: STTServiceCallbacks,
    workerFactory?: WorkerFactory,
  ) {
    this.workerFactory = workerFactory ?? defaultWorkerFactory;
  }

  /**
   * Resolve and validate the model file. Returns without throwing if the file
   * is missing — the service stays in a degraded `model_missing` state and
   * each subsequent `stop()` reports the failure via `cb.onResult`.
   *
   * Throws ONLY for unexpected I/O errors that are not "file missing".
   */
  async init(): Promise<void> {
    const modelPath = await this.resolveModelPath();
    if (!modelPath) {
      this.notReadyReason = 'model_missing';
      this.modelReady = false;
      this.emitToast('warn', 'Modello vocale assente — apri Impostazioni per scaricare', 4000);
      console.warn(`[STTService] model file not found for '${this.opts.model}'; dictation disabled until model is installed`);
      return;
    }
    this.resolvedModelPath = modelPath;

    // SHA-256 verification (MUST-S-08).
    let actualHash: string;
    try {
      actualHash = await this.sha256OfFile(modelPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      console.error(`[STTService] failed to read model file for hash check: ${msg}`);
      this.notReadyReason = 'model_load_failed';
      this.modelReady = false;
      return;
    }

    const pinned = WHISPER_MODEL_HASHES[this.opts.model];
    if (pinned === '__PENDING__') {
      console.warn(`[STTService] pinned hash for '${this.opts.model}' is __PENDING__; computed sha256=${actualHash}. Bake this into WHISPER_MODEL_HASHES to enable verification.`);
    } else if (pinned !== actualHash) {
      console.error(`[STTService] model hash mismatch for '${this.opts.model}': expected ${pinned}, got ${actualHash}`);
      this.notReadyReason = 'model_hash_mismatch';
      this.modelReady = false;
      this.emitToast('error', 'File modello vocale corrotto — riscarica dalle Impostazioni', 6000);
      // Per spec: throws integrity error WITHOUT loading the model.
      throw new Error('whisper_model_hash_mismatch');
    }

    // Hash OK (or pending) — boot the Worker.
    try {
      await this.spawnWorker(modelPath);
      this.modelReady = true;
      this.notReadyReason = null;
      if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
        // eslint-disable-next-line no-console
        console.info(`[bug03-stt] init OK — worker ready`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      console.error(`[STTService] worker init failed: ${msg}`);
      this.modelReady = false;
      this.notReadyReason = 'model_load_failed';
      this.emitToast('error', 'Errore di caricamento del motore vocale', 5000);
      // BUG-03 round 5: re-throw so AppShell's ensureSttReady can clear its
      // cache and let the next dictation re-attempt init from scratch.
      throw err;
    }
  }

  /**
   * BUG-03: spawn the whisper Worker and wait for its `'ready'` message.
   * Wires up message/error/exit handlers. If the worker dies later (native
   * crash inside whisper.cpp), `handleWorkerExit` rejects any pending
   * transcribe with `transcribe_failed` and clears `this.worker` so the
   * NEXT dictation re-spawns a fresh worker.
   */
  private spawnWorker(modelPath: string): Promise<void> {
    const workerPath = this.resolveWorkerPath();
    if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
      // eslint-disable-next-line no-console
      console.info(`[bug03-stt] spawning worker from path=${workerPath}`);
    }
    // BUG-03 round 6: pre-flight existence check. If the worker bundle is
    // missing (esbuild watch hasn't produced it yet, or path resolution is
    // wrong), fail fast with a clear error instead of letting the Worker
    // ctor throw the opaque "Cannot find module" message.
    if (!fsSync.existsSync(workerPath)) {
      const msg = `worker bundle missing at ${workerPath}`;
      console.error(`[STTService] ${msg}`);
      return Promise.reject(new Error(msg));
    }
    const worker = this.workerFactory(workerPath);
    this.worker = worker;
    this.workerReady = new Promise<void>((resolve, reject) => {
      let settled = false;
      const onMessage = (msg: unknown): void => {
        if (msg === null || typeof msg !== 'object') return;
        const m = msg as { type?: unknown };
        if (m.type === 'ready' && !settled) {
          settled = true;
          resolve();
          return;
        }
        if (m.type === 'init-error' && !settled) {
          settled = true;
          const e = (msg as { error?: unknown }).error;
          reject(new Error(typeof e === 'string' ? e : 'init_failed'));
          return;
        }
        if (m.type === 'result') {
          const segs = (msg as { segments?: unknown }).segments;
          const arr = Array.isArray(segs) ? (segs as Array<{ text: string }>) : [];
          this.pendingTranscribe?.resolve(arr);
          this.pendingTranscribe = null;
          return;
        }
        if (m.type === 'transcribe-error') {
          const e = (msg as { error?: unknown }).error;
          this.pendingTranscribe?.reject(new Error(typeof e === 'string' ? e : 'transcribe_failed'));
          this.pendingTranscribe = null;
          return;
        }
      };
      worker.on('message', onMessage);
      worker.on('error', (err: Error) => {
        console.error(`[STTService] worker error: ${err.message}`);
        if (!settled) {
          settled = true;
          reject(err);
        }
        this.pendingTranscribe?.reject(err);
        this.pendingTranscribe = null;
      });
      worker.on('exit', (code: number) => {
        // BUG-03 the load-bearing guarantee: this is where a native crash
        // inside whisper.cpp lands. The MAIN process keeps running. We
        // surface a categorised failure to any in-flight transcribe and
        // null out the handle so the next dictation can respawn cleanly.
        const isCrash = code !== 0;
        if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
          // eslint-disable-next-line no-console
          console.error(`[bug03-worker] exit code=${code}`);
        }
        if (isCrash) {
          console.error(`[STTService] worker exited with code ${code} (likely native crash)`);
          this.pendingTranscribe?.reject(new Error(`worker_crashed_code_${code}`));
          this.pendingTranscribe = null;
          if (!settled) {
            settled = true;
            reject(new Error(`worker_crashed_code_${code}`));
          }
        }
        // Clear handle so spawnWorker() can rebuild fresh.
        if (this.worker === worker) {
          this.worker = null;
          this.workerReady = null;
          this.modelReady = false;
        }
      });
      worker.postMessage({ type: 'init', modelPath });
    });
    return this.workerReady;
  }

  /**
   * BUG-03: locate the whisper-worker bundle. In dev, esbuild produces it
   * next to the main bundle (`dist/main/whisper-worker.js`). In packaged
   * builds, it lives under `app.asar.unpacked/dist/main/whisper-worker.js`
   * (same asarUnpack rules as MediaPipe assets — Worker thread loads can't
   * read from inside the asar archive).
   *
   * IMPORTANT: `process.resourcesPath` is set in BOTH dev and packaged
   * Electron; in dev it points to `node_modules/electron/dist/resources/`,
   * which has nothing to do with our app. The correct discriminator is
   * `app.isPackaged` (false in dev, true in the .exe).
   */
  private resolveWorkerPath(): string {
    if (app.isPackaged && process.resourcesPath) {
      return path.join(
        process.resourcesPath,
        'app.asar.unpacked',
        'dist',
        'main',
        'whisper-worker.js',
      );
    }
    // Dev: resolve relative to the dist/main/index.js location.
    // `require.main?.filename` is set by Electron when main is loaded; if
    // somehow it's not, fall back to process.cwd().
    const baseDir = require.main?.filename
      ? path.dirname(require.main.filename)
      : path.join(process.cwd(), 'dist', 'main');
    return path.join(baseDir, 'whisper-worker.js');
  }

  /** Begin a new dictation — clears any leftover chunks and arms the buffer. */
  start(): void {
    this.chunks = [];
    this.bufferedSamples = 0;
    this.active = true;
    if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
      // eslint-disable-next-line no-console
      console.info(
        `[bug03-stt] start: bufferReset, modelReady=${this.modelReady}, model=${this.opts.model}`,
      );
    }
  }

  /**
   * Append an Int16 PCM chunk to the audio buffer. Silently drops if not
   * active (defense in depth — FSMReducer should already gate this).
   *
   * The ArrayBuffer is shape-checked: byteLength must be even (Int16). Odd
   * sizes are dropped with a warning to avoid corrupting the buffer.
   */
  pushChunk(pcm: ArrayBuffer): void {
    if (!this.active) return;
    if (!pcm || pcm.byteLength === 0) return;
    if (pcm.byteLength % 2 !== 0) {
      console.warn(`[STTService] dropping odd-byte PCM chunk (size=${pcm.byteLength})`);
      return;
    }
    // Hard cap (SECURITY_AUDIT MEDIUM-2). If this chunk would push us over the
    // 60 s envelope, drop it, force-stop the dictation, and surface the
    // categorized failure. We NEVER log the chunk contents — only the size
    // (defense in depth for MUST-S-04 / MUST-S-05).
    const incomingSamples = pcm.byteLength / 2;
    if (this.bufferedSamples + incomingSamples > MAX_SAMPLES) {
      this.active = false;
      this.chunks = [];
      this.bufferedSamples = 0;
      console.warn(
        `[STTService] audio buffer exceeded ${MAX_SAMPLES} samples (60 s); force-stopping dictation`,
      );
      this.cb.onResult({ success: false, error: 'audio_too_long' });
      return;
    }
    // Copy into our own Int16Array so the caller can recycle the underlying
    // buffer without corrupting our pending audio.
    const view = new Int16Array(pcm.slice(0));
    this.chunks.push(view);
    this.bufferedSamples += view.length;
  }

  /**
   * End the dictation, transcribe, and inject. Emits `cb.onResult({success})`.
   *
   * Guarantees:
   *   - `injectText` is called AT MOST ONCE per `stop()` invocation.
   *   - On any failure path, `injectText` is NOT called.
   *   - `onResult` is always called exactly once (success or failure).
   *   - The transcript text never leaks via console or onResult.
   */
  async stop(): Promise<void> {
    this.active = false;

    // If init() never readied the model OR the worker died and hasn't been
    // respawned yet, fail fast with the categorised reason.
    if (!this.modelReady || !this.worker) {
      const reason = this.notReadyReason ?? 'model_load_failed';
      this.chunks = [];
      this.bufferedSamples = 0;
      this.cb.onResult({ success: false, error: reason });
      return;
    }

    // Re-entrancy guard.
    if (this.transcribing) {
      this.cb.onResult({ success: false, error: 'transcribe_failed' });
      return;
    }

    // Compute total samples; bail early if too short.
    const totalSamples = this.chunks.reduce((acc, arr) => acc + arr.length, 0);
    if (totalSamples < MIN_SAMPLES) {
      this.chunks = [];
      this.bufferedSamples = 0;
      this.cb.onResult({ success: false, error: 'audio_too_short' });
      return;
    }

    // Concatenate Int16 → single Float32 in [-1, 1].
    const float = this.assembleFloat32(totalSamples);
    // Drop chunks ASAP — we've consumed them.
    this.chunks = [];
    this.bufferedSamples = 0;

    this.transcribing = true;
    // BUG-03 instrumentation (privacy-safe): metadata only, never transcript/PCM.
    const debug = process.env['HANDCONTROL_LOG_LEVEL'] === 'debug';
    const t0 = Date.now();
    if (debug) {
      const rssMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
      // eslint-disable-next-line no-console
      console.warn(
        `[bug03-stt] →transcribe begin samples=${totalSamples} ` +
        `float32Bytes=${float.byteLength} memRSS=${rssMb}MB`,
      );
    }
    try {
      // Privacy: the transcript exists only inside the worker process during
      // transcribe. We receive it back as a list of plain segments, hand it
      // to `cb.injectText`, then null all references. We never log the text.
      const language = this.opts.language === 'auto' ? undefined : this.opts.language;
      const segments = await this.runWorkerTranscribe(float, language);
      if (debug) {
        // eslint-disable-next-line no-console
        console.info(
          `[bug03-stt] ←transcribe done segments=${segments.length} ` +
          `elapsedMs=${Date.now() - t0}`,
        );
      }

      // Smart-whisper returns an array of segments; concat their .text fields.
      let composed: string | null = '';
      for (const seg of segments) {
        // Defensive: each segment has a `.text` field per smart-whisper d.ts.
        composed += (seg as { text: string }).text;
      }
      composed = composed.trim();

      if (composed.length === 0) {
        composed = null;
        this.cb.onResult({ success: false, error: 'transcribe_failed' });
        return;
      }

      if (composed.length > MAX_TRANSCRIPT_CHARS) {
        composed = composed.slice(0, MAX_TRANSCRIPT_CHARS);
      }

      try {
        await this.cb.injectText(composed);
      } finally {
        // Null the local immediately so it cannot be retained by any closure.
        composed = null;
      }
      this.cb.onResult({ success: true });
    } catch (err) {
      // CRITICAL: do not include the err message verbatim in onResult — the
      // upstream contract (DEC-016) is category-only. We do log a short
      // diagnostic to the main console (no transcript text can be in this
      // stack since we never logged it).
      const msg = err instanceof Error ? err.message : 'unknown';
      console.error(`[STTService] transcribe failed: ${msg}`);
      this.cb.onResult({ success: false, error: 'transcribe_failed' });
    } finally {
      this.transcribing = false;
    }
  }

  /** Free the model and drop all references. Idempotent. */
  async dispose(): Promise<void> {
    this.active = false;
    this.chunks = [];
    this.bufferedSamples = 0;
    if (this.worker) {
      try {
        // Ask the worker to release whisper cleanly; we DON'T await its
        // exit (terminate forcefully if shutdown takes too long).
        this.worker.postMessage({ type: 'shutdown' });
        await this.worker.terminate();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown';
        console.warn(`[STTService] dispose: worker terminate threw: ${msg}`);
      }
      this.worker = null;
      this.workerReady = null;
    }
    this.pendingTranscribe?.reject(new Error('disposed'));
    this.pendingTranscribe = null;
    this.modelReady = false;
  }

  /**
   * BUG-03: send the audio to the worker and await one `result` /
   * `transcribe-error` reply. Will reject if the worker crashes mid-call
   * (handled by the `worker.on('exit')` handler installed in spawnWorker).
   *
   * Float32 is transferred via the structuredClone transferList so the
   * underlying ArrayBuffer is moved (zero-copy) into the worker. After
   * postMessage `float.buffer` is detached in this process — we never
   * touch it again.
   */
  private runWorkerTranscribe(
    float: Float32Array,
    language: string | undefined,
  ): Promise<Array<{ text: string }>> {
    return new Promise((resolve, reject) => {
      const worker = this.worker;
      if (!worker) {
        reject(new Error('no_worker'));
        return;
      }
      if (this.pendingTranscribe) {
        reject(new Error('busy'));
        return;
      }
      this.pendingTranscribe = { resolve, reject };
      worker.postMessage(
        {
          type: 'transcribe',
          float32: float.buffer,
          language,
        },
        // Transfer the underlying buffer so the worker takes ownership and
        // the parent process can't accidentally retain it.
        [float.buffer as unknown as Transferable],
      );
    });
  }

  // ---- internals ----------------------------------------------------------

  /**
   * Try the configured `modelDir` first, then probe the standard locations.
   * Returns the absolute path of the first existing file, or null.
   */
  private async resolveModelPath(): Promise<string | null> {
    const fileName = `ggml-${this.opts.model}.bin`;
    const candidates: string[] = [];

    if (this.opts.modelDir) {
      candidates.push(path.join(this.opts.modelDir, fileName));
    }
    // 1. userData
    try {
      candidates.push(path.join(app.getPath('userData'), 'whisper-models', fileName));
    } catch {
      // app may not be ready in tests; skip silently.
    }
    // 2. packaged asar.unpacked
    if (process.resourcesPath) {
      candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'whisper-models', fileName));
    }
    // 3. dev / repo root
    candidates.push(path.join(process.cwd(), 'whisper-models', fileName));

    for (const candidate of candidates) {
      try {
        await fs.access(candidate);
        return candidate;
      } catch {
        // Try next candidate.
      }
    }
    return null;
  }

  /** Stream the file into a SHA-256 hash without buffering the whole 140 MB. */
  private async sha256OfFile(filePath: string): Promise<string> {
    const hash = crypto.createHash('sha256');
    const fh = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(64 * 1024);
      let done = false;
      while (!done) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, null);
        if (bytesRead === 0) {
          done = true;
        } else {
          hash.update(buf.subarray(0, bytesRead));
        }
      }
    } finally {
      await fh.close();
    }
    return hash.digest('hex');
  }

  /**
   * Concatenate all queued Int16 chunks into a single Float32Array and rescale
   * to [-1, 1]. We build a fresh Float32Array sized exactly to totalSamples
   * (no slack) so smart-whisper sees the precise audio.
   */
  private assembleFloat32(totalSamples: number): Float32Array {
    const out = new Float32Array(totalSamples);
    let offset = 0;
    for (const chunk of this.chunks) {
      for (let i = 0; i < chunk.length; i++) {
        // Int16 range [-32768, 32767] → Float32 [-1, 1].
        // `chunk[i]` is `number | undefined` under noUncheckedIndexedAccess;
        // we know `i < chunk.length`, so coerce.
        out[offset + i] = (chunk[i] ?? 0) / 32768;
      }
      offset += chunk.length;
    }
    return out;
  }

  private emitToast(level: 'info' | 'warn' | 'error', message: string, durationMs?: number): void {
    if (this.cb.onToast) {
      try {
        const toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number } = {
          level,
          message,
        };
        if (durationMs !== undefined) toast.durationMs = durationMs;
        this.cb.onToast(toast);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown';
        console.warn(`[STTService] toast emitter threw: ${msg}`);
      }
    }
  }
}
