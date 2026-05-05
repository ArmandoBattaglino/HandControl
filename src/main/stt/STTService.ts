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

import { app, utilityProcess } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as crypto from 'node:crypto';

/**
 * Pinned SHA-256 hashes for the canonical ggml-* whisper.cpp models. The
 * placeholder constant `__PENDING__` mirrors `scripts/fetch-mediapipe.mjs` —
 * after first verified download the dev bakes the actual hash here. While
 * pending, `init()` computes the hash, logs it once at warn level, and
 * proceeds (Research A note: ship-and-pin pattern matches MediaPipe asset
 * bootstrap).
 */
export const WHISPER_MODEL_HASHES = {
  // BUG-03 Round 8i: tiny added as fallback for users hitting the
  // STATUS_STACK_BUFFER_OVERRUN crash on the base model. Tiny has smaller
  // internal buffers and rarely triggers the stack overrun.
  tiny: 'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21',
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
  model: 'tiny' | 'base' | 'small';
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
 * BUG-03 Round 8: factory used by tests/AppShell to override the
 * UtilityProcess construction. Production code uses Electron's
 * `utilityProcess.fork`, which spawns a SEPARATE OS process — a native
 * crash inside smart-whisper / whisper.cpp cannot kill the Electron main.
 * Tests pass a fake to avoid spawning the actual native runtime.
 *
 * Naming: kept generic (`UtilityProcessHandle`) so a future migration
 * (e.g. to child_process.fork) can swap the factory without touching
 * STTService callers.
 */
export interface UtilityProcessHandle {
  postMessage(msg: unknown): void;
  on(event: 'message', listener: (msg: unknown) => void): void;
  on(event: 'exit', listener: (code: number) => void): void;
  /** Synchronously terminate the process. Returns true if signal was sent. */
  kill(): boolean;
}
export type UtilityProcessFactory = (modulePath: string) => UtilityProcessHandle;

const defaultUtilityFactory: UtilityProcessFactory = (modulePath: string) =>
  utilityProcess.fork(modulePath, [], {
    serviceName: 'handcontrol-whisper',
    stdio: 'ignore',
  }) as unknown as UtilityProcessHandle;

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

  /**
   * BUG-03 Round 8: persistent Electron UtilityProcess that owns the
   * smart-whisper handle. Replaces the previous Worker thread (round 4).
   */
  private utility: UtilityProcessHandle | null = null;
  /** Resolves once the utility reports `'ready'` after the init message. */
  private utilityReady: Promise<void> | null = null;
  /** Pending transcribe response handler — non-null while a transcribe is in flight. */
  private pendingTranscribe: {
    resolve: (segments: Array<{ text: string }>) => void;
    reject: (err: Error) => void;
  } | null = null;
  private readonly utilityFactory: UtilityProcessFactory;

  constructor(
    private readonly opts: STTServiceOpts,
    private readonly cb: STTServiceCallbacks,
    utilityFactory?: UtilityProcessFactory,
  ) {
    this.utilityFactory = utilityFactory ?? defaultUtilityFactory;
  }

  /**
   * BUG-03 Round 8b: cheap synchronous predicate used by AppShell's
   * `ensureSttReady` cache-invalidation logic. Returns true ONLY when the
   * utility process is alive AND the model is loaded. After a native crash
   * the `'exit'` handler in spawnUtility nulls `this.utility` and flips
   * `modelReady` to false, so this returns false and AppShell will retry
   * `init()` on the next PTT.
   */
  isReady(): boolean {
    return this.modelReady && this.utility !== null;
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

    // Hash OK (or pending) — boot the UtilityProcess.
    try {
      await this.spawnUtility(modelPath);
      this.modelReady = true;
      this.notReadyReason = null;
      if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
        // eslint-disable-next-line no-console
        console.info(`[bug03-stt] init OK — utility process ready`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      console.error(`[STTService] utility init failed: ${msg}`);
      this.modelReady = false;
      this.notReadyReason = 'model_load_failed';
      this.emitToast('error', 'Errore di caricamento del motore vocale', 5000);
      // BUG-03 round 5: re-throw so AppShell's ensureSttReady can clear its
      // cache and let the next dictation re-attempt init from scratch.
      throw err;
    }
  }

  /**
   * BUG-03 Round 8: spawn the whisper UtilityProcess and wait for its
   * `'ready'` message. Wires up message/exit handlers. If the utility
   * process dies later (native crash inside whisper.cpp — STATUS_STACK_BUFFER_OVERRUN
   * is the typical case), the `'exit'` handler rejects any pending
   * transcribe with `transcribe_failed` and clears `this.utility` so the
   * NEXT dictation re-spawns a fresh process.
   *
   * THE LOAD-BEARING GUARANTEE: the UtilityProcess is a SEPARATE OS
   * process. A native crash in whisper.cpp can only kill that child;
   * the Electron main keeps running.
   */
  private spawnUtility(modelPath: string): Promise<void> {
    const utilityPath = this.resolveUtilityPath();
    if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
      // eslint-disable-next-line no-console
      console.info(`[bug03-stt] spawning utility from path=${utilityPath}`);
    }
    // Pre-flight existence check. If the utility bundle is missing
    // (esbuild watch hasn't produced it yet, or path resolution is wrong),
    // fail fast with a clear error instead of an opaque "Cannot find module".
    if (!fsSync.existsSync(utilityPath)) {
      const msg = `utility bundle missing at ${utilityPath}`;
      console.error(`[STTService] ${msg}`);
      return Promise.reject(new Error(msg));
    }
    const utility = this.utilityFactory(utilityPath);
    this.utility = utility;
    this.utilityReady = new Promise<void>((resolve, reject) => {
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
      utility.on('message', onMessage);
      utility.on('exit', (code: number) => {
        // THE LOAD-BEARING GUARANTEE: this is where a native crash inside
        // whisper.cpp lands. The MAIN process keeps running. We surface a
        // categorised failure to any in-flight transcribe and null out the
        // handle so the next dictation can respawn a fresh utility.
        const isCrash = code !== 0;
        if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
          // eslint-disable-next-line no-console
          console.error(`[bug03-utility] exit code=${code}`);
        }
        if (isCrash) {
          console.error(`[STTService] utility exited with code ${code} (likely native crash — main is fine)`);
          this.pendingTranscribe?.reject(new Error(`utility_crashed_code_${code}`));
          this.pendingTranscribe = null;
          if (!settled) {
            settled = true;
            reject(new Error(`utility_crashed_code_${code}`));
          }
        }
        // Clear handle so spawnUtility() can rebuild fresh.
        if (this.utility === utility) {
          this.utility = null;
          this.utilityReady = null;
          this.modelReady = false;
        }
      });
      utility.postMessage({ type: 'init', modelPath });
    });
    return this.utilityReady;
  }

  /**
   * BUG-03 Round 8: locate the whisper-utility bundle. In dev, esbuild
   * produces it next to the main bundle (`dist/main/whisper-utility.js`).
   * In packaged builds, it lives under
   * `app.asar.unpacked/dist/main/whisper-utility.js` — `utilityProcess.fork`
   * cannot read from inside `app.asar` (same constraint as MediaPipe assets
   * and the previous Worker thread).
   *
   * Discriminator is `app.isPackaged`. `process.resourcesPath` is set in
   * BOTH dev and packaged Electron; in dev it points to
   * `node_modules/electron/dist/resources/`, which has nothing to do with
   * our app.
   */
  private resolveUtilityPath(): string {
    if (app.isPackaged && process.resourcesPath) {
      return path.join(
        process.resourcesPath,
        'app.asar.unpacked',
        'dist',
        'main',
        'whisper-utility.js',
      );
    }
    // Dev: resolve relative to the dist/main/index.js location.
    const baseDir = require.main?.filename
      ? path.dirname(require.main.filename)
      : path.join(process.cwd(), 'dist', 'main');
    return path.join(baseDir, 'whisper-utility.js');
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
    if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
      const samples = this.chunks.reduce((a, c) => a + c.length, 0);
      // eslint-disable-next-line no-console
      console.info(
        `[bug03-stt] stop: bufferedSamples=${samples} modelReady=${this.modelReady} ` +
        `utility=${this.utility ? 'alive' : 'null'}`,
      );
    }

    // If init() never readied the model OR the utility died and hasn't been
    // respawned yet, fail fast with the categorised reason.
    if (!this.modelReady || !this.utility) {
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
      const segments = await this.runUtilityTranscribe(float, language);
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
    if (this.utility) {
      try {
        // Ask the utility to release whisper cleanly; we DON'T await its
        // exit (kill forcefully if shutdown takes too long).
        this.utility.postMessage({ type: 'shutdown' });
        this.utility.kill();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown';
        console.warn(`[STTService] dispose: utility kill threw: ${msg}`);
      }
      this.utility = null;
      this.utilityReady = null;
    }
    this.pendingTranscribe?.reject(new Error('disposed'));
    this.pendingTranscribe = null;
    this.modelReady = false;
  }

  /**
   * BUG-03 Round 8: send the audio to the utility process and await one
   * `result` / `transcribe-error` reply. Will reject if the utility
   * crashes mid-call (handled by the `utility.on('exit')` handler in
   * spawnUtility).
   *
   * Note: Electron's `utilityProcess.postMessage` does NOT support an
   * explicit transferList argument like Node Worker threads. ArrayBuffer
   * payloads are serialized via structuredClone (full copy in/out). For
   * the typical PTT length (≤ 10 s × 16 kHz × 4 bytes = 640 KB) this is
   * a sub-millisecond cost — acceptable.
   */
  private runUtilityTranscribe(
    float: Float32Array,
    language: string | undefined,
  ): Promise<Array<{ text: string }>> {
    return new Promise((resolve, reject) => {
      const utility = this.utility;
      if (!utility) {
        reject(new Error('no_utility'));
        return;
      }
      if (this.pendingTranscribe) {
        reject(new Error('busy'));
        return;
      }
      this.pendingTranscribe = { resolve, reject };
      utility.postMessage({
        type: 'transcribe',
        float32: float.buffer,
        language,
      });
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
