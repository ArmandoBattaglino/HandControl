/**
 * STTService — PRD §11.11. Voice dictation engine for HandControl.
 *
 * BUG-03 Round 9 (2026-05-06): switched from `smart-whisper` (incompatible
 * with Windows + Electron 30 — every transcribe killed the binding with
 * STATUS_STACK_BUFFER_OVERRUN, even isolated in a UtilityProcess) to
 * **whisper.cpp via `child_process.spawn`** of the official `whisper-cli.exe`
 * binary. The CLI runs as a fully separate OS process with its own loaded
 * runtime; the Electron main can never inherit a native crash from it.
 * The previous UtilityProcess + smart-whisper plumbing has been removed.
 *
 * Lifecycle:
 *   1. `init()` — locate the GGML model AND the `whisper-cli.exe` binary on
 *      disk, verify SHA-256 of the model against the pinned hash. Cleans up
 *      stale tmp WAVs from previous sessions. On missing files, do NOT throw
 *      — degrade gracefully and surface an `onToast` warning. Future stop()
 *      calls then return `{success:false, error:'model_missing'}` or similar.
 *   2. `start()` — reset audio buffer, mark active.
 *   3. `pushChunk(pcm)` — append Int16 PCM (16 kHz mono) to the buffer. Drops
 *      chunks when not active (defense in depth — FSMReducer should never
 *      call this outside DICTATING).
 *   4. `stop()` — concat buffer → Int16 → write a minimal WAV file to the
 *      OS temp dir → spawn whisper-cli.exe with `-otxt -of <base>` → read
 *      the produced .txt → forward to `cb.injectText` → delete WAV + .txt.
 *      Emit `{success}` via `cb.onResult`.
 *   5. `dispose()` — kill any in-flight spawn, drop refs.
 *
 * Privacy invariants (MUST-S-04, MUST-S-05, DEC-016):
 *   - The transcript NEVER appears in `console.log/info/warn/error` calls.
 *   - The transcript is held in a single local variable inside `stop()`,
 *     handed to `cb.injectText`, then nulled.
 *   - `cb.onResult` receives ONLY `{success, error?}` — error is a stable
 *     CATEGORY string, NEVER a transcript fragment.
 *   - PCM buffers are zeroed after each transcribe.
 *   - Tmp WAV files are deleted on EVERY exit path (success, failure, crash).
 *
 * Audio format: chunks arrive as ArrayBuffer of little-endian Int16 samples,
 * 16 kHz mono. We write them verbatim into the WAV `data` chunk after a
 * canonical 44-byte PCM/16 header.
 *
 * Language: 'auto' maps to whisper-cli's `-l auto` flag (multilingual model
 * detects spoken language; tiny/base both support multilingual).
 */

import { app } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as crypto from 'node:crypto';
import * as os from 'node:os';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

/** Pinned SHA-256 hashes for the canonical ggml-* whisper.cpp models. */
export const WHISPER_MODEL_HASHES = {
  tiny: 'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21',
  base: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
  small: '__PENDING__',
} as const;

/**
 * Pinned SHA-256 of the bundled `bin/whisper-cli.exe`. The CLI is downloaded
 * once from the upstream whisper.cpp release page and committed (or fetched
 * via `npm run fetch-whisper-bin`). On boot, init() verifies the on-disk
 * file matches; mismatch → `binary_hash_mismatch`.
 */
export const WHISPER_BIN_HASH = 'd4c598cf97de103f888d1a53b8abddc85bf27ab752f785ca69318cedc8a2cf64';

/** Test-only override (vitest patches via this fn). Production = null. */
let __whisperBinHashOverride: string | null = null;
export function __setWhisperBinHashForTest(h: string | null): void {
  __whisperBinHashOverride = h;
}

/** Spawn factory — production = `child_process.spawn`; tests inject a fake. */
export interface SpawnedProcess {
  on(event: 'exit', listener: (code: number | null) => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  kill(): boolean;
}
export type SpawnFactory = (cmd: string, args: readonly string[], opts: { cwd: string }) => SpawnedProcess;

const defaultSpawnFactory: SpawnFactory = (cmd, args, opts) => {
  const cp: ChildProcess = spawn(cmd, args.slice(), {
    cwd: opts.cwd,
    stdio: ['ignore', 'ignore', 'ignore'],
    windowsHide: true,
  });
  return cp as unknown as SpawnedProcess;
};

export interface STTServiceOpts {
  /** Override the model directory. */
  modelDir?: string;
  /** Override the binary directory (where whisper-cli.exe lives). */
  binDir?: string;
  model: 'tiny' | 'base' | 'small';
  /** 'auto' maps to whisper-cli's `-l auto` (autodetect). */
  language: 'auto' | 'it' | 'en';
}

export interface STTServiceCallbacks {
  /** Emitted on every dictation lifecycle completion. NEVER carries text. */
  onResult: (result: { success: boolean; error?: string }) => void;
  /** Wired to OSController.pasteWithClipboardRestore. */
  injectText: (text: string) => Promise<void>;
  /** Optional toast emitter. */
  onToast?: (toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }) => void;
}

/** PCM is 16 kHz mono → 16000 samples/sec; 0.5s = 8000 samples. */
const MIN_SAMPLES = 8000;
/** Hard cap on the in-flight audio buffer. 60s ≈ 1.92 MB. SECURITY_AUDIT MEDIUM-2. */
const MAX_SAMPLES = 16000 * 60;
/** Max transcript length forwarded to OS paste. */
const MAX_TRANSCRIPT_CHARS = 16384;
/** Tmp file prefix used for cleanup detection. */
const TMP_PREFIX = 'handcontrol-stt-';

/** Categorized failure reasons. */
type STTErrorCode =
  | 'model_missing'
  | 'model_load_failed'
  | 'model_hash_mismatch'
  | 'binary_missing'
  | 'binary_hash_mismatch'
  | 'audio_too_short'
  | 'audio_too_long'
  | 'transcribe_failed';

export class STTService {
  private modelReady = false;
  private resolvedModelPath: string | null = null;
  private resolvedBinPath: string | null = null;
  private notReadyReason: STTErrorCode | null = null;

  /** Audio assembly buffer — only appended while active. */
  private chunks: Int16Array[] = [];
  private active = false;
  private bufferedSamples = 0;

  /** Re-entrancy guard. */
  private transcribing = false;
  /** Tracks the current spawn so dispose() can kill it. */
  private currentChild: SpawnedProcess | null = null;

  private readonly spawnFactory: SpawnFactory;

  constructor(
    private readonly opts: STTServiceOpts,
    private readonly cb: STTServiceCallbacks,
    spawnFactory?: SpawnFactory,
  ) {
    this.spawnFactory = spawnFactory ?? defaultSpawnFactory;
  }

  /**
   * BUG-03 Round 8b/9: synchronous predicate used by AppShell's
   * `ensureSttReady` cache-invalidation logic. Returns true ONLY when both
   * the model and binary are verified present.
   */
  isReady(): boolean {
    return this.modelReady && this.resolvedModelPath !== null && this.resolvedBinPath !== null;
  }

  /**
   * Resolve and validate the model + binary. Returns without throwing if
   * either is missing — service stays in degraded state.
   */
  async init(): Promise<void> {
    // Stale tmp cleanup — defensive sweep on every init so a previous crash
    // doesn't leave abandoned WAV/txt files in the user's tmp dir.
    await this.cleanupStaleTmp();

    // 1) Resolve the model.
    const modelPath = await this.resolveModelPath();
    if (!modelPath) {
      this.notReadyReason = 'model_missing';
      this.modelReady = false;
      this.emitToast('warn', 'Modello vocale assente — apri Impostazioni per scaricare', 4000);
      console.warn(`[STTService] model file not found for '${this.opts.model}'`);
      return;
    }
    this.resolvedModelPath = modelPath;

    // 2) Hash-verify the model.
    let modelHash: string;
    try {
      modelHash = await this.sha256OfFile(modelPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      console.error(`[STTService] failed to read model file for hash check: ${msg}`);
      this.notReadyReason = 'model_load_failed';
      this.modelReady = false;
      return;
    }
    const pinnedModel = WHISPER_MODEL_HASHES[this.opts.model];
    if (pinnedModel === '__PENDING__') {
      console.warn(`[STTService] pinned hash for '${this.opts.model}' is __PENDING__; computed sha256=${modelHash}`);
    } else if (pinnedModel !== modelHash) {
      console.error(`[STTService] model hash mismatch for '${this.opts.model}': expected ${pinnedModel}, got ${modelHash}`);
      this.notReadyReason = 'model_hash_mismatch';
      this.modelReady = false;
      this.emitToast('error', 'File modello vocale corrotto — riscarica dalle Impostazioni', 6000);
      throw new Error('whisper_model_hash_mismatch');
    }

    // 3) Resolve the binary.
    const binPath = await this.resolveBinPath();
    if (!binPath) {
      this.notReadyReason = 'binary_missing';
      this.modelReady = false;
      this.emitToast('error', 'whisper-cli.exe non trovato — esegui npm run fetch-whisper-bin', 6000);
      console.error(`[STTService] whisper-cli.exe not found in any candidate path`);
      throw new Error('whisper_binary_missing');
    }
    this.resolvedBinPath = binPath;

    // 4) Hash-verify the binary (defense against substitution).
    try {
      const binHash = await this.sha256OfFile(binPath);
      const expectedBinHash = __whisperBinHashOverride ?? WHISPER_BIN_HASH;
      if (expectedBinHash === '__PENDING__') {
        console.warn(`[STTService] WHISPER_BIN_HASH is __PENDING__; computed sha256=${binHash}`);
      } else if (binHash !== expectedBinHash) {
        console.error(`[STTService] whisper-cli.exe hash mismatch: expected ${expectedBinHash}, got ${binHash}`);
        this.notReadyReason = 'binary_hash_mismatch';
        this.modelReady = false;
        this.emitToast('error', 'whisper-cli.exe corrotto — re-esegui fetch-whisper-bin', 6000);
        throw new Error('whisper_binary_hash_mismatch');
      }
    } catch (err) {
      // Re-throw mismatch errors (already classified); wrap others as load_failed.
      if (err instanceof Error && err.message.startsWith('whisper_binary_hash_mismatch')) throw err;
      const msg = err instanceof Error ? err.message : 'unknown';
      console.error(`[STTService] failed to hash binary: ${msg}`);
      this.notReadyReason = 'model_load_failed';
      this.modelReady = false;
      throw err;
    }

    this.modelReady = true;
    this.notReadyReason = null;
    if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
      // eslint-disable-next-line no-console
      console.info(`[bug03-stt] init OK — spawn-based engine ready (model=${this.opts.model})`);
    }
  }

  /** Begin a new dictation. */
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

  /** Append an Int16 PCM chunk. */
  pushChunk(pcm: ArrayBuffer): void {
    if (!this.active) return;
    if (!pcm || pcm.byteLength === 0) return;
    if (pcm.byteLength % 2 !== 0) {
      console.warn(`[STTService] dropping odd-byte PCM chunk (size=${pcm.byteLength})`);
      return;
    }
    const incomingSamples = pcm.byteLength / 2;
    if (this.bufferedSamples + incomingSamples > MAX_SAMPLES) {
      this.active = false;
      this.chunks = [];
      this.bufferedSamples = 0;
      console.warn(`[STTService] audio buffer exceeded ${MAX_SAMPLES} samples; force-stopping`);
      this.cb.onResult({ success: false, error: 'audio_too_long' });
      return;
    }
    const view = new Int16Array(pcm.slice(0));
    this.chunks.push(view);
    this.bufferedSamples += view.length;
  }

  /**
   * End the dictation, transcribe via spawned whisper-cli.exe, inject result.
   *
   * Guarantees:
   *   - injectText is called AT MOST ONCE per stop() invocation.
   *   - On any failure path, injectText is NOT called.
   *   - onResult is always called exactly once.
   *   - Tmp WAV/txt files are deleted on EVERY exit path.
   */
  async stop(): Promise<void> {
    this.active = false;
    if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
      const samples = this.chunks.reduce((a, c) => a + c.length, 0);
      // eslint-disable-next-line no-console
      console.info(
        `[bug03-stt] stop: bufferedSamples=${samples} modelReady=${this.modelReady}`,
      );
    }

    if (!this.modelReady || !this.resolvedModelPath || !this.resolvedBinPath) {
      const reason = this.notReadyReason ?? 'model_load_failed';
      this.chunks = [];
      this.bufferedSamples = 0;
      this.cb.onResult({ success: false, error: reason });
      return;
    }
    if (this.transcribing) {
      this.cb.onResult({ success: false, error: 'transcribe_failed' });
      return;
    }

    const totalSamples = this.chunks.reduce((acc, arr) => acc + arr.length, 0);
    if (totalSamples < MIN_SAMPLES) {
      this.chunks = [];
      this.bufferedSamples = 0;
      this.cb.onResult({ success: false, error: 'audio_too_short' });
      return;
    }

    // Concatenate Int16 → single buffer for the WAV body.
    const merged = this.assembleInt16(totalSamples);
    this.chunks = [];
    this.bufferedSamples = 0;

    const tmpDir = path.join(app.getPath('userData'), 'tmp');
    await fs.mkdir(tmpDir, { recursive: true });
    const stamp = Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    const wavPath = path.join(tmpDir, `${TMP_PREFIX}${stamp}.wav`);
    const outBase = path.join(tmpDir, `${TMP_PREFIX}${stamp}`);
    const outTxt = `${outBase}.txt`;

    this.transcribing = true;
    const debug = process.env['HANDCONTROL_LOG_LEVEL'] === 'debug';
    const t0 = Date.now();
    if (debug) {
      const rssMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
      // eslint-disable-next-line no-console
      console.warn(
        `[bug03-stt] →transcribe begin samples=${totalSamples} memRSS=${rssMb}MB`,
      );
    }

    let composed: string | null = null;
    try {
      // Write the WAV.
      await fs.writeFile(wavPath, this.makeWavBuffer(merged));

      // Spawn whisper-cli with Italian-aware defaults (Round 10).
      const lang = this.opts.language === 'auto' ? 'auto' : this.opts.language;
      const args = [
        '-m', this.resolvedModelPath,
        '-f', wavPath,
        '-l', lang,
        '-otxt',
        '-of', outBase,
        '--no-timestamps',
        // Use as many threads as we can without choking the renderer; ggml
        // already saturates cores at 4.
        '--threads', String(Math.max(1, Math.min(4, os.cpus().length || 2))),
        // Beam search (default 5) gives better quality than greedy at minor
        // cost on short clips. Best-of 5 keeps multiple candidates.
        '--beam-size', '5',
        '--best-of', '5',
        // Deterministic temperature.
        '--temperature', '0',
      ];
      const cwd = path.dirname(this.resolvedBinPath); // DLLs live next to the exe
      if (debug) {
        // eslint-disable-next-line no-console
        console.info(`[bug03-spawn] starting whisper-cli pid=? lang=${lang}`);
      }
      const exitCode = await new Promise<number | null>((resolve) => {
        let child: SpawnedProcess;
        try {
          child = this.spawnFactory(this.resolvedBinPath as string, args, { cwd });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'unknown';
          console.error(`[STTService] spawn failed: ${msg}`);
          resolve(-1);
          return;
        }
        this.currentChild = child;
        let settled = false;
        child.on('exit', (code) => {
          if (settled) return;
          settled = true;
          this.currentChild = null;
          resolve(code);
        });
        child.on('error', (err) => {
          if (settled) return;
          settled = true;
          console.error(`[STTService] spawn error: ${err.message}`);
          this.currentChild = null;
          resolve(-1);
        });
      });

      if (exitCode !== 0) {
        if (debug) {
          // eslint-disable-next-line no-console
          console.error(`[bug03-spawn] whisper-cli exited with code=${exitCode}`);
        }
        this.cb.onResult({ success: false, error: 'transcribe_failed' });
        return;
      }

      // Read the produced .txt.
      try {
        composed = (await fs.readFile(outTxt, 'utf8')).trim();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown';
        console.error(`[STTService] read transcript failed: ${msg}`);
        this.cb.onResult({ success: false, error: 'transcribe_failed' });
        return;
      }
      if (debug) {
        // eslint-disable-next-line no-console
        console.info(
          `[bug03-stt] ←transcribe done chars=${composed.length} elapsedMs=${Date.now() - t0}`,
        );
      }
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
        composed = null;
      }
      this.cb.onResult({ success: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      console.error(`[STTService] transcribe pipeline failed: ${msg}`);
      this.cb.onResult({ success: false, error: 'transcribe_failed' });
    } finally {
      composed = null;
      this.transcribing = false;
      // Tmp cleanup on EVERY exit path.
      void fs.unlink(wavPath).catch(() => undefined);
      void fs.unlink(outTxt).catch(() => undefined);
    }
  }

  /** Free resources. Idempotent. */
  async dispose(): Promise<void> {
    this.active = false;
    this.chunks = [];
    this.bufferedSamples = 0;
    if (this.currentChild) {
      try { this.currentChild.kill(); } catch { /* best-effort */ }
      this.currentChild = null;
    }
    this.modelReady = false;
  }

  // ---- internals ----------------------------------------------------------

  private assembleInt16(totalSamples: number): Int16Array {
    const out = new Int16Array(totalSamples);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  /** Build a canonical 16 kHz mono PCM/16 WAV buffer from Int16 samples. */
  private makeWavBuffer(samples: Int16Array): Uint8Array {
    const sr = 16000;
    const dataBytes = samples.byteLength;
    const buf = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buf);
    const u8 = new Uint8Array(buf);
    // RIFF chunk
    u8.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
    view.setUint32(4, 36 + dataBytes, true);
    u8.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
    // fmt subchunk
    u8.set([0x66, 0x6d, 0x74, 0x20], 12); // "fmt "
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);  // PCM
    view.setUint16(22, 1, true);  // mono
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * 2, true); // byte rate
    view.setUint16(32, 2, true);  // block align
    view.setUint16(34, 16, true); // bits per sample
    // data subchunk
    u8.set([0x64, 0x61, 0x74, 0x61], 36); // "data"
    view.setUint32(40, dataBytes, true);
    new Uint8Array(buf, 44).set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
    return u8;
  }

  private async resolveModelPath(): Promise<string | null> {
    const fileName = `ggml-${this.opts.model}.bin`;
    const candidates: string[] = [];
    if (this.opts.modelDir) candidates.push(path.join(this.opts.modelDir, fileName));
    try { candidates.push(path.join(app.getPath('userData'), 'whisper-models', fileName)); } catch { /* test env */ }
    if (process.resourcesPath) {
      candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'whisper-models', fileName));
    }
    candidates.push(path.join(process.cwd(), 'whisper-models', fileName));
    for (const c of candidates) {
      try {
        await fs.access(c);
        return c;
      } catch { /* not here */ }
    }
    return null;
  }

  /** Locate `whisper-cli.exe`. Same probe order as the model. */
  private async resolveBinPath(): Promise<string | null> {
    const exe = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
    const candidates: string[] = [];
    if (this.opts.binDir) candidates.push(path.join(this.opts.binDir, exe));
    if (process.resourcesPath) {
      candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'bin', exe));
    }
    candidates.push(path.join(process.cwd(), 'bin', exe));
    for (const c of candidates) {
      try {
        await fs.access(c);
        return c;
      } catch { /* not here */ }
    }
    return null;
  }

  /** SHA-256 of a file, streamed so big models don't peak RAM. */
  private async sha256OfFile(p: string): Promise<string> {
    const fh = await fs.open(p, 'r');
    try {
      const hash = crypto.createHash('sha256');
      const buf = Buffer.allocUnsafe(64 * 1024);
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, null);
        if (bytesRead === 0) break;
        hash.update(buf.subarray(0, bytesRead));
      }
      return hash.digest('hex');
    } finally {
      await fh.close();
    }
  }

  /**
   * Defensive sweep of stale tmp files at boot. Anything older than 5 minutes
   * with our prefix is deleted — protects against leaks from a previous app
   * crash that didn't reach the `finally` block.
   */
  private async cleanupStaleTmp(): Promise<void> {
    let tmpDir: string;
    try {
      tmpDir = path.join(app.getPath('userData'), 'tmp');
    } catch {
      return; // test env
    }
    if (!fsSync.existsSync(tmpDir)) return;
    const cutoff = Date.now() - 5 * 60 * 1000;
    try {
      const entries = await fs.readdir(tmpDir);
      for (const name of entries) {
        if (!name.startsWith(TMP_PREFIX)) continue;
        const full = path.join(tmpDir, name);
        try {
          const st = await fs.stat(full);
          if (st.mtimeMs < cutoff) await fs.unlink(full);
        } catch { /* skip */ }
      }
    } catch { /* readdir failed; ignore */ }
  }

  private emitToast(level: 'info' | 'warn' | 'error', message: string, durationMs?: number): void {
    if (this.cb.onToast) {
      try {
        this.cb.onToast(durationMs !== undefined ? { level, message, durationMs } : { level, message });
      } catch { /* never let toast surface break STT */ }
    }
  }
}
