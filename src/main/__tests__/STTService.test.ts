/**
 * STTService unit tests — TASK #50 sub-gate, PRD §11.11.
 *
 * Verifies:
 *   - init() probes candidate paths and returns gracefully when missing.
 *   - init() computes SHA-256; pinned-mismatch throws integrity error WITHOUT loading.
 *   - init() with __PENDING__ pin warns once with computed hash and proceeds.
 *   - start() resets state; pushChunk while inactive is dropped.
 *   - stop() with <0.5s of audio → onResult({success:false, error:'audio_too_short'}).
 *   - stop() with sufficient audio → worker.postMessage('transcribe') → injectText → onResult({success:true}).
 *   - stop() when worker reports transcribe-error → onResult({success:false, error:'transcribe_failed'}); injectText NOT called.
 *   - BUG-03: a worker crash (exit code != 0 mid-transcribe) does NOT throw out
 *     of stop(); the main process survives with onResult({success:false, error:'transcribe_failed'}).
 *   - PRIVACY: no console.* call in any happy/sad path contains the transcript text.
 *   - PRIVACY: cb.onResult never receives a payload with transcript-like keys.
 *
 * BUG-03 (Step 4): smart-whisper now lives inside a node:worker_threads
 * Worker. STTService never imports smart-whisper directly any more. The
 * tests inject a `WorkerFactory` that returns a programmable fake worker;
 * we never spawn the real native worker in unit tests.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';

// --- Hoisted mocks --------------------------------------------------------

const { electronMock, fsMocks } = vi.hoisted(() => {
  // fs/promises — path-keyed file existence + read.
  const existingPaths = new Set<string>();
  const fileBytes = new Map<string, Buffer>();

  return {
    electronMock: {
      app: {
        getPath: vi.fn((name: string) => {
          if (name === 'userData') return '/tmp/handcontrol-userdata-test';
          return '/tmp/' + name;
        }),
      },
    },
    fsMocks: {
      existingPaths,
      fileBytes,
      access: vi.fn(async (p: string) => {
        if (!existingPaths.has(p)) {
          throw new Error('ENOENT');
        }
      }),
      open: vi.fn(async (p: string) => {
        const bytes = fileBytes.get(p);
        if (!bytes) throw new Error('ENOENT');
        let pos = 0;
        return {
          read: vi.fn(async (buf: Buffer, _off: number, len: number) => {
            const remaining = bytes.length - pos;
            const toCopy = Math.min(len, remaining);
            if (toCopy === 0) return { bytesRead: 0 };
            bytes.copy(buf, 0, pos, pos + toCopy);
            pos += toCopy;
            return { bytesRead: toCopy };
          }),
          close: vi.fn(async () => undefined),
        };
      }),
    },
  };
});

vi.mock('electron', () => electronMock);

vi.mock('node:fs/promises', () => ({
  access: fsMocks.access,
  open: fsMocks.open,
}));

// Import AFTER vi.mock blocks so the mocks resolve.
import { STTService, WHISPER_MODEL_HASHES } from '../stt/STTService';
import type { WorkerFactory, WorkerHandle } from '../stt/STTService';
import * as crypto from 'node:crypto';

// --- Fake Worker ----------------------------------------------------------
//
// A programmable in-memory Worker that mimics the node:worker_threads contract
// just enough to drive STTService. Each test wires up the response behaviour
// before calling stt.init() / stop().

interface FakeWorker extends WorkerHandle {
  // Test-only knobs:
  /** Last 'init' message received. */
  lastInit: { modelPath: string } | null;
  /** Last 'transcribe' message received (without the float buffer for snapshot ergonomics). */
  lastTranscribe: { language?: string; sampleCount: number } | null;
  /** Number of postMessage calls. */
  postCount: number;
  /** Has terminate() been called? */
  terminated: boolean;
  /** Manually fire a message FROM the worker TO the parent. */
  emitMessage(msg: unknown): void;
  /** Manually fire 'error'. */
  emitError(err: Error): void;
  /** Manually fire 'exit' with a code. */
  emitExit(code: number): void;
  /** When a transcribe arrives, automatically respond with these segments. */
  setAutoTranscribeResult(segments: Array<{ text: string }>): void;
  /** When a transcribe arrives, automatically respond with this error. */
  setAutoTranscribeError(message: string): void;
  /** When a transcribe arrives, exit with the given code (simulates native crash). */
  setAutoTranscribeCrash(code: number): void;
  /** When 'init' arrives, automatically reply with 'ready' (default true). */
  setAutoReady(enable: boolean): void;
}

function makeFakeWorker(): FakeWorker {
  const messageListeners: Array<(msg: unknown) => void> = [];
  const errorListeners: Array<(err: Error) => void> = [];
  const exitListeners: Array<(code: number) => void> = [];

  let autoReady = true;
  let autoTranscribeResult: Array<{ text: string }> | null = null;
  let autoTranscribeError: string | null = null;
  let autoTranscribeCrash: number | null = null;

  const worker: FakeWorker = {
    lastInit: null,
    lastTranscribe: null,
    postCount: 0,
    terminated: false,
    postMessage(msg: unknown): void {
      worker.postCount++;
      if (msg !== null && typeof msg === 'object') {
        const m = msg as Record<string, unknown>;
        if (m.type === 'init') {
          worker.lastInit = { modelPath: String(m.modelPath ?? '') };
          if (autoReady) {
            queueMicrotask(() => worker.emitMessage({ type: 'ready' }));
          }
          return;
        }
        if (m.type === 'transcribe') {
          const buf = m.float32 as ArrayBuffer | undefined;
          const sampleCount = buf ? buf.byteLength / 4 : 0;
          const lang = m.language as string | undefined;
          worker.lastTranscribe = lang === undefined
            ? { sampleCount }
            : { language: lang, sampleCount };
          if (autoTranscribeCrash !== null) {
            const code = autoTranscribeCrash;
            queueMicrotask(() => worker.emitExit(code));
            return;
          }
          if (autoTranscribeError !== null) {
            const e = autoTranscribeError;
            queueMicrotask(() => worker.emitMessage({ type: 'transcribe-error', error: e }));
            return;
          }
          if (autoTranscribeResult !== null) {
            const segs = autoTranscribeResult;
            queueMicrotask(() => worker.emitMessage({ type: 'result', segments: segs }));
          }
          return;
        }
      }
    },
    on: ((event: string, listener: (...args: unknown[]) => void): void => {
      if (event === 'message') messageListeners.push(listener as (m: unknown) => void);
      else if (event === 'error') errorListeners.push(listener as (e: Error) => void);
      else if (event === 'exit') exitListeners.push(listener as (c: number) => void);
    }) as WorkerHandle['on'],
    async terminate(): Promise<number> {
      worker.terminated = true;
      return 0;
    },
    emitMessage(msg: unknown): void {
      for (const l of messageListeners) l(msg);
    },
    emitError(err: Error): void {
      for (const l of errorListeners) l(err);
    },
    emitExit(code: number): void {
      for (const l of exitListeners) l(code);
    },
    setAutoTranscribeResult(segments): void {
      autoTranscribeResult = segments;
      autoTranscribeError = null;
      autoTranscribeCrash = null;
    },
    setAutoTranscribeError(message): void {
      autoTranscribeError = message;
      autoTranscribeResult = null;
      autoTranscribeCrash = null;
    },
    setAutoTranscribeCrash(code): void {
      autoTranscribeCrash = code;
      autoTranscribeResult = null;
      autoTranscribeError = null;
    },
    setAutoReady(enable): void {
      autoReady = enable;
    },
  };
  return worker;
}

let lastFakeWorker: FakeWorker | null = null;
function fakeWorkerFactory(): WorkerFactory {
  return () => {
    const w = makeFakeWorker();
    lastFakeWorker = w;
    return w;
  };
}

// --- Test helpers ---------------------------------------------------------

function makePcmChunk(samples: number, value = 4096): ArrayBuffer {
  const ab = new ArrayBuffer(samples * 2);
  const view = new Int16Array(ab);
  for (let i = 0; i < samples; i++) view[i] = value;
  return ab;
}

function modelPathInUserData(model: 'base' | 'small'): string {
  return path.join('/tmp/handcontrol-userdata-test', 'whisper-models', `ggml-${model}.bin`);
}

function installModelFile(p: string, bytes = Buffer.from('whisper-fake-bytes-for-test')): {
  path: string;
  hash: string;
} {
  fsMocks.existingPaths.add(p);
  fsMocks.fileBytes.set(p, bytes);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  return { path: p, hash };
}

function noopCallbacks(overrides: Partial<{
  onResult: (r: { success: boolean; error?: string }) => void;
  injectText: (text: string) => Promise<void>;
  onToast: (t: { level: string; message: string; durationMs?: number }) => void;
}> = {}) {
  return {
    onResult: overrides.onResult ?? vi.fn(),
    injectText: overrides.injectText ?? vi.fn().mockResolvedValue(undefined),
    onToast: overrides.onToast ?? vi.fn(),
  };
}

// --- Setup / teardown -----------------------------------------------------

beforeEach(() => {
  fsMocks.existingPaths.clear();
  fsMocks.fileBytes.clear();
  lastFakeWorker = null;
  // Reset pinned hashes between tests by mutating the const object — we use
  // Object.assign to mutate properties since the export is `as const`.
  (WHISPER_MODEL_HASHES as unknown as Record<string, string>).base = '__PENDING__';
  (WHISPER_MODEL_HASHES as unknown as Record<string, string>).small = '__PENDING__';
});

afterEach(() => {
  vi.restoreAllMocks();
});

// --- Tests ----------------------------------------------------------------

describe('STTService.init', () => {
  it('returns gracefully + emits toast when model file is missing', async () => {
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb, fakeWorkerFactory());

    await stt.init();

    expect(lastFakeWorker).toBeNull();
    expect(cb.onToast).toHaveBeenCalledWith(expect.objectContaining({
      level: 'warn',
      message: expect.stringContaining('Modello'),
    }));
  });

  it('boots the worker when SHA-256 pin is __PENDING__ (logs warn with computed hash)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { hash } = installModelFile(modelPathInUserData('base'));

    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb, fakeWorkerFactory());
    await stt.init();

    expect(lastFakeWorker).not.toBeNull();
    expect(lastFakeWorker?.lastInit?.modelPath).toBe(modelPathInUserData('base'));
    // The pending-hash warning should include the computed hash.
    const matched = warnSpy.mock.calls.some((args) =>
      args.some((a) => typeof a === 'string' && a.includes(hash)),
    );
    expect(matched).toBe(true);
  });

  it('throws integrity error and does NOT spawn the worker when SHA-256 mismatches the pinned hash', async () => {
    installModelFile(modelPathInUserData('base'));
    (WHISPER_MODEL_HASHES as unknown as Record<string, string>).base =
      '0000000000000000000000000000000000000000000000000000000000000000';

    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb, fakeWorkerFactory());

    await expect(stt.init()).rejects.toThrow('whisper_model_hash_mismatch');
    expect(lastFakeWorker).toBeNull();
    expect(cb.onToast).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
  });

  it('proceeds quietly when SHA-256 matches the pinned hash', async () => {
    const { hash } = installModelFile(modelPathInUserData('base'));
    (WHISPER_MODEL_HASHES as unknown as Record<string, string>).base = hash;

    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb, fakeWorkerFactory());
    await stt.init();

    expect(lastFakeWorker).not.toBeNull();
    expect(cb.onToast).not.toHaveBeenCalled();
  });
});

describe('STTService start / pushChunk / stop lifecycle', () => {
  async function readyService(): Promise<{
    stt: STTService;
    cb: ReturnType<typeof noopCallbacks>;
  }> {
    installModelFile(modelPathInUserData('base'));
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb, fakeWorkerFactory());
    await stt.init();
    return { stt, cb };
  }

  it('start() resets state; pushChunk while inactive is dropped', async () => {
    const { stt, cb } = await readyService();
    stt.pushChunk(makePcmChunk(16000));
    stt.start();
    await stt.stop();
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_short' });
    expect(cb.injectText).not.toHaveBeenCalled();
  });

  it('stop() with <0.5s of audio → onResult({success:false, error:"audio_too_short"})', async () => {
    const { stt, cb } = await readyService();
    stt.start();
    stt.pushChunk(makePcmChunk(6400));
    await stt.stop();

    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_short' });
    expect(cb.injectText).not.toHaveBeenCalled();
    expect(lastFakeWorker?.lastTranscribe).toBeNull();
  });

  it('stop() with sufficient audio → worker transcribe → injectText with text → onResult({success:true})', async () => {
    const { stt, cb } = await readyService();
    const transcript = 'Ciao questo è un test';
    lastFakeWorker?.setAutoTranscribeResult([{ text: transcript }]);

    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    expect(lastFakeWorker?.lastTranscribe?.sampleCount).toBe(16000);
    // language: 'auto' → undefined.
    expect(lastFakeWorker?.lastTranscribe?.language).toBeUndefined();
    expect(cb.injectText).toHaveBeenCalledWith(transcript);
    expect(cb.onResult).toHaveBeenCalledWith({ success: true });
  });

  it('stop() when worker reports transcribe-error → onResult({success:false, error:"transcribe_failed"}); injectText NOT called', async () => {
    const { stt, cb } = await readyService();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    lastFakeWorker?.setAutoTranscribeError('boom');

    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    expect(cb.injectText).not.toHaveBeenCalled();
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'transcribe_failed' });
  });

  it('stop() when transcript is empty → onResult({success:false, error:"transcribe_failed"})', async () => {
    const { stt, cb } = await readyService();
    lastFakeWorker?.setAutoTranscribeResult([{ text: '   ' }]);

    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    expect(cb.injectText).not.toHaveBeenCalled();
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'transcribe_failed' });
  });

  it('BUG-03: worker crash mid-transcribe does NOT throw — main survives with transcribe_failed', async () => {
    const { stt, cb } = await readyService();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // 0xC0000409 = STATUS_STACK_BUFFER_OVERRUN — the exact symptom we observed.
    lastFakeWorker?.setAutoTranscribeCrash(3221226505);

    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    expect(cb.injectText).not.toHaveBeenCalled();
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'transcribe_failed' });
  });

  it('pushChunk enforces 60s buffer cap → onResult({success:false, error:"audio_too_long"}) and force-stops', async () => {
    installModelFile(modelPathInUserData('base'));
    const onResult = vi.fn();
    const injectText = vi.fn().mockResolvedValue(undefined);
    const cb = noopCallbacks({ onResult, injectText });
    const stt = new STTService({ model: 'base', language: 'auto' }, cb, fakeWorkerFactory());
    await stt.init();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    stt.start();
    const chunkSamples = 16000;
    let firedAtChunk = -1;
    for (let i = 0; i < 61; i++) {
      stt.pushChunk(makePcmChunk(chunkSamples));
      if (onResult.mock.calls.length > 0 && firedAtChunk === -1) {
        firedAtChunk = i;
      }
    }

    expect(firedAtChunk).toBe(60);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_long' });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('audio buffer exceeded'));

    onResult.mockClear();
    stt.pushChunk(makePcmChunk(chunkSamples));
    await stt.stop();
    expect(injectText).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_short' });
    expect(lastFakeWorker?.lastTranscribe).toBeNull();
  });

  it('pushChunk drops odd-byte ArrayBuffers', async () => {
    const { stt, cb } = await readyService();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    stt.start();
    stt.pushChunk(new ArrayBuffer(15));
    await stt.stop();

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('odd-byte'));
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_short' });
  });
});

describe('STTService when model is unavailable', () => {
  it('stop() returns model_missing error when init found no file', async () => {
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb, fakeWorkerFactory());
    await stt.init();

    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    expect(cb.injectText).not.toHaveBeenCalled();
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'model_missing' });
  });
});

describe('STTService PRIVACY invariants (MUST-S-04 / MUST-S-05 / DEC-016)', () => {
  it('transcript text never appears in any console.* call after a full transcribe cycle', async () => {
    installModelFile(modelPathInUserData('base'));
    const transcript = 'PRIVACY-MARKER-TRANSCRIPT-9876';

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb, fakeWorkerFactory());
    await stt.init();
    lastFakeWorker?.setAutoTranscribeResult([{ text: transcript }]);

    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    const allCalls = [
      ...logSpy.mock.calls,
      ...warnSpy.mock.calls,
      ...errorSpy.mock.calls,
      ...infoSpy.mock.calls,
    ];
    for (const args of allCalls) {
      for (const a of args) {
        const s = typeof a === 'string' ? a : JSON.stringify(a);
        expect(s.includes(transcript)).toBe(false);
      }
    }
  });

  it('cb.onResult NEVER receives a payload with transcript-like keys', async () => {
    installModelFile(modelPathInUserData('base'));

    const onResult = vi.fn();
    const cb = noopCallbacks({ onResult });
    const stt = new STTService({ model: 'base', language: 'auto' }, cb, fakeWorkerFactory());
    await stt.init();
    lastFakeWorker?.setAutoTranscribeResult([{ text: 'hello world' }]);

    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    lastFakeWorker?.setAutoTranscribeError('boom');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    expect(onResult).toHaveBeenCalled();
    const FORBIDDEN = /transcript|text|content|audio|pcm/i;
    for (const callArgs of onResult.mock.calls) {
      const payload = callArgs[0] as Record<string, unknown>;
      for (const key of Object.keys(payload)) {
        expect(FORBIDDEN.test(key)).toBe(false);
      }
    }
  });
});

describe('STTService.dispose', () => {
  it('terminates the worker and is idempotent', async () => {
    installModelFile(modelPathInUserData('base'));
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb, fakeWorkerFactory());
    await stt.init();

    const w = lastFakeWorker;
    expect(w).not.toBeNull();
    await stt.dispose();
    await stt.dispose();

    expect(w?.terminated).toBe(true);
  });
});
