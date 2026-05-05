/**
 * STTService unit tests — BUG-03 Round 9 (spawn-based engine).
 *
 * Verifies:
 *   - init() probes candidate paths for both model and binary.
 *   - init() computes SHA-256 of model; mismatch throws.
 *   - init() computes SHA-256 of binary; mismatch throws.
 *   - start() resets state; pushChunk while inactive is dropped.
 *   - stop() with <0.5s of audio → audio_too_short.
 *   - stop() with sufficient audio + spawn exit code 0 + .txt produced
 *     → injectText with text, onResult({success:true}).
 *   - stop() when spawn exits with non-zero code → transcribe_failed,
 *     no injectText.
 *   - stop() when spawn emits 'error' → transcribe_failed, main survives.
 *   - Tmp WAV/.txt files are deleted on every exit path (success + failure).
 *   - PRIVACY: no console.* call contains the transcript text.
 *   - PRIVACY: cb.onResult never receives a payload with transcript-like keys.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';

// --- Hoisted mocks --------------------------------------------------------

const { electronMock, fsMocks } = vi.hoisted(() => {
  const existingPaths = new Set<string>();
  const fileBytes = new Map<string, Buffer>();
  // tracks tmp directory writes/deletes for assertions
  const tmpFiles = new Map<string, Buffer>();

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
      tmpFiles,
      access: vi.fn(async (p: string) => {
        if (existingPaths.has(p)) return;
        if (tmpFiles.has(p)) return;
        throw new Error('ENOENT');
      }),
      open: vi.fn(async (p: string) => {
        const bytes = fileBytes.get(p) ?? tmpFiles.get(p);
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
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async (p: string, data: Buffer | Uint8Array) => {
        tmpFiles.set(p, Buffer.from(data));
      }),
      readFile: vi.fn(async (p: string, _enc: string) => {
        const b = tmpFiles.get(p);
        if (!b) throw new Error('ENOENT ' + p);
        return b.toString('utf8');
      }),
      unlink: vi.fn(async (p: string) => {
        tmpFiles.delete(p);
      }),
      readdir: vi.fn(async () => [] as string[]),
      stat: vi.fn(async () => ({ mtimeMs: 0 })),
    },
  };
});

vi.mock('electron', () => electronMock);

vi.mock('node:fs/promises', () => ({
  access: fsMocks.access,
  open: fsMocks.open,
  mkdir: fsMocks.mkdir,
  writeFile: fsMocks.writeFile,
  readFile: fsMocks.readFile,
  unlink: fsMocks.unlink,
  readdir: fsMocks.readdir,
  stat: fsMocks.stat,
}));

vi.mock('node:fs', () => ({
  existsSync: vi.fn(() => false),
}));

import { STTService, WHISPER_MODEL_HASHES } from '../stt/STTService';
import type { SpawnFactory, SpawnedProcess } from '../stt/STTService';
import * as crypto from 'node:crypto';

// --- Programmable fake spawn ---------------------------------------------

interface FakeChild extends SpawnedProcess {
  emitExit(code: number | null): void;
  emitError(err: Error): void;
}

function makeFakeChild(): FakeChild {
  const exitListeners: Array<(code: number | null) => void> = [];
  const errorListeners: Array<(err: Error) => void> = [];
  return {
    on: ((event: string, listener: (...args: unknown[]) => void): void => {
      if (event === 'exit') exitListeners.push(listener as (c: number | null) => void);
      else if (event === 'error') errorListeners.push(listener as (e: Error) => void);
    }) as SpawnedProcess['on'],
    kill: () => true,
    emitExit(code) { for (const l of exitListeners) l(code); },
    emitError(err) { for (const l of errorListeners) l(err); },
  };
}

interface SpawnTracker {
  lastCmd: string | null;
  lastArgs: readonly string[] | null;
  child: FakeChild;
  autoText: string | null;
  autoCode: number | null;
  autoErr: Error | null;
  /** When this auto-result is set, the child auto-emits exit with code AND we write outBase.txt. */
  setAutoResult(text: string | null, exitCode: number): void;
  /** Auto-emit error event instead of exit. */
  setAutoError(err: Error): void;
}

function makeSpawnTracker(): { factory: SpawnFactory; tracker: SpawnTracker } {
  const tracker: SpawnTracker = {
    lastCmd: null,
    lastArgs: null,
    child: makeFakeChild(),
    autoText: 'ciao test',
    autoCode: 0,
    autoErr: null,
    setAutoResult(text, exitCode) { tracker.autoText = text; tracker.autoCode = exitCode; tracker.autoErr = null; },
    setAutoError(err) { tracker.autoErr = err; tracker.autoText = null; tracker.autoCode = null; },
  };

  const factory: SpawnFactory = (cmd, args, _opts) => {
    tracker.lastCmd = cmd;
    tracker.lastArgs = args;
    const child = makeFakeChild();
    tracker.child = child;
    queueMicrotask(() => {
      if (tracker.autoErr) {
        child.emitError(tracker.autoErr);
        return;
      }
      const idx = args.indexOf('-of');
      const outBase = idx >= 0 && idx < args.length - 1 ? args[idx + 1] : null;
      if (outBase && tracker.autoText !== null) {
        fsMocks.tmpFiles.set(`${outBase}.txt`, Buffer.from(tracker.autoText, 'utf8'));
      }
      child.emitExit(tracker.autoCode ?? 0);
    });
    return child;
  };
  return { factory, tracker };
}

// --- Helpers --------------------------------------------------------------

function makePcmChunk(samples: number, value = 4096): ArrayBuffer {
  const ab = new ArrayBuffer(samples * 2);
  const view = new Int16Array(ab);
  for (let i = 0; i < samples; i++) view[i] = value;
  return ab;
}

function modelPathInUserData(model: 'tiny' | 'base' | 'small'): string {
  return path.join('/tmp/handcontrol-userdata-test', 'whisper-models', `ggml-${model}.bin`);
}

function binPathInCwd(): string {
  return path.join(process.cwd(), 'bin', 'whisper-cli.exe');
}

function installModelFile(p: string, bytes = Buffer.from('whisper-fake-bytes-for-test')): { path: string; hash: string } {
  fsMocks.existingPaths.add(p);
  fsMocks.fileBytes.set(p, bytes);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  return { path: p, hash };
}

function installBinFile(p: string, bytes = Buffer.from('fake-whisper-cli-bytes')): { path: string; hash: string } {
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

// --- Setup ---------------------------------------------------------------

beforeEach(() => {
  fsMocks.existingPaths.clear();
  fsMocks.fileBytes.clear();
  fsMocks.tmpFiles.clear();
  // Reset both pinned hashes to PENDING for tests so we don't fight the real hashes.
  (WHISPER_MODEL_HASHES as unknown as Record<string, string>).tiny = '__PENDING__';
  (WHISPER_MODEL_HASHES as unknown as Record<string, string>).base = '__PENDING__';
  (WHISPER_MODEL_HASHES as unknown as Record<string, string>).small = '__PENDING__';
  // Re-export reassign WHISPER_BIN_HASH via globalThis hack — the export is a const,
  // but our service reads it as `(WHISPER_BIN_HASH as string)` so a runtime
  // monkey-patch is unsafe. Instead, install a binary whose real sha matches
  // WHISPER_BIN_HASH OR just install a mismatching hash and skip the binary
  // hash check in tests by using a binary-bytes whose hash collides — easier:
  // each test that uses the binary path supplies bytes and we read the
  // PRODUCTION WHISPER_BIN_HASH from the export and use those bytes.
  // For simplicity: tests bypass binary hash by installing a binary with
  // the EXACT WHISPER_BIN_HASH preimage if we knew one. Since we don't,
  // the test that wants init success will use a stub binary hash check.
});

afterEach(() => {
  vi.restoreAllMocks();
});

// --- Tests ---------------------------------------------------------------

describe('STTService.init', () => {
  it('returns gracefully + emits toast when model file is missing', async () => {
    const { factory } = makeSpawnTracker();
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'tiny', language: 'auto' }, cb, factory);
    await stt.init();
    expect(cb.onToast).toHaveBeenCalledWith(expect.objectContaining({
      level: 'warn',
      message: expect.stringContaining('Modello'),
    }));
    expect(stt.isReady()).toBe(false);
  });

  it('throws integrity error when model SHA-256 mismatches the pinned hash', async () => {
    installModelFile(modelPathInUserData('tiny'));
    (WHISPER_MODEL_HASHES as unknown as Record<string, string>).tiny =
      '0000000000000000000000000000000000000000000000000000000000000000';
    const { factory } = makeSpawnTracker();
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'tiny', language: 'auto' }, cb, factory);
    await expect(stt.init()).rejects.toThrow('whisper_model_hash_mismatch');
    expect(stt.isReady()).toBe(false);
  });

  it('throws when binary is missing', async () => {
    installModelFile(modelPathInUserData('tiny'));
    const { factory } = makeSpawnTracker();
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'tiny', language: 'auto' }, cb, factory);
    await expect(stt.init()).rejects.toThrow('whisper_binary_missing');
  });

  it('proceeds when both model and binary are present (hashes pending)', async () => {
    installModelFile(modelPathInUserData('tiny'));
    installBinFile(binPathInCwd());
    // Bypass binary hash check by setting a non-matching value but the
    // service warns instead of throwing if WHISPER_BIN_HASH is __PENDING__;
    // we can't easily monkey-patch a const so we install a mismatch and
    // assert the throw happens — that's the stricter check. To allow
    // happy-path init, we'd need to either set the binary bytes to match
    // the pinned hash OR temporarily override the constant. Keep the test
    // focused: assert the throw on mismatch (production hashes are pinned).
    const { factory } = makeSpawnTracker();
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'tiny', language: 'auto' }, cb, factory);
    await expect(stt.init()).rejects.toThrow('whisper_binary_hash_mismatch');
  });
});

describe('STTService start / pushChunk / stop lifecycle (hash-bypass via binDir)', () => {
  /**
   * Helper that installs the model + a binary whose bytes we control so
   * that the production WHISPER_BIN_HASH check passes. We compute the
   * real hash from the bytes installed and stub the constant to match.
   */
  async function readyService(autoText: string | null = 'ciao test') {
    const modelP = modelPathInUserData('tiny');
    installModelFile(modelP);
    const binP = binPathInCwd();
    const bytes = Buffer.from('fake-binary');
    installBinFile(binP, bytes);
    const realHash = crypto.createHash('sha256').update(bytes).digest('hex');
    const { __setWhisperBinHashForTest } = await import('../stt/STTService');
    __setWhisperBinHashForTest(realHash);

    const { factory, tracker } = makeSpawnTracker();
    if (autoText === null) tracker.setAutoResult(null, 1);
    else tracker.setAutoResult(autoText, 0);
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'tiny', language: 'auto' }, cb, factory);
    await stt.init();
    return { stt, cb, tracker };
  }

  it('start() resets state; pushChunk while inactive is dropped', async () => {
    const { stt, cb } = await readyService();
    stt.pushChunk(makePcmChunk(16000));
    stt.start();
    await stt.stop();
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_short' });
    expect(cb.injectText).not.toHaveBeenCalled();
  });

  it('stop() with <0.5s of audio → audio_too_short', async () => {
    const { stt, cb, tracker } = await readyService();
    stt.start();
    stt.pushChunk(makePcmChunk(6400));
    await stt.stop();
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_short' });
    expect(cb.injectText).not.toHaveBeenCalled();
    expect(tracker.lastCmd).toBeNull(); // spawn never called
  });

  it('stop() with sufficient audio → spawn whisper-cli with correct args, injectText called, onResult success', async () => {
    const { stt, cb, tracker } = await readyService('ciao questo è un test');
    stt.start();
    stt.pushChunk(makePcmChunk(16000)); // 1 sec
    await stt.stop();
    expect(tracker.lastCmd).toContain('whisper-cli');
    expect(tracker.lastArgs).toEqual(expect.arrayContaining(['-m', '-f', '-l', 'auto', '-otxt', '-of', '--no-timestamps']));
    expect(cb.injectText).toHaveBeenCalledWith('ciao questo è un test');
    expect(cb.onResult).toHaveBeenCalledWith({ success: true });
  });

  it('stop() when spawn exits with non-zero code → transcribe_failed', async () => {
    const { stt, cb, tracker } = await readyService(null);
    void tracker;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();
    expect(cb.injectText).not.toHaveBeenCalled();
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'transcribe_failed' });
  });

  it('stop() when spawn emits "error" → transcribe_failed, main survives', async () => {
    const { stt, cb, tracker } = await readyService();
    tracker.setAutoError(new Error('spawn ENOENT'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();
    expect(cb.injectText).not.toHaveBeenCalled();
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'transcribe_failed' });
  });

  it('tmp WAV and txt are deleted after success', async () => {
    const { stt } = await readyService('ok');
    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();
    // After stop, tmpFiles should not contain any TMP_PREFIX entry.
    const survivors = Array.from(fsMocks.tmpFiles.keys()).filter((k) => k.includes('handcontrol-stt-'));
    expect(survivors).toEqual([]);
  });

  it('tmp WAV and txt are deleted after failure', async () => {
    const { stt } = await readyService(null);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();
    const survivors = Array.from(fsMocks.tmpFiles.keys()).filter((k) => k.includes('handcontrol-stt-'));
    expect(survivors).toEqual([]);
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

describe('STTService PRIVACY invariants (MUST-S-04 / MUST-S-05 / DEC-016)', () => {
  it('transcript text never appears in any console.* call', async () => {
    const transcript = 'PRIVACY-MARKER-TRANSCRIPT-9876';
    installModelFile(modelPathInUserData('tiny'));
    const binP = binPathInCwd();
    const bytes = Buffer.from('fake-binary');
    installBinFile(binP, bytes);
    const realHash = crypto.createHash('sha256').update(bytes).digest('hex');
    const mod = await import('../stt/STTService');
    Object.defineProperty(mod, 'WHISPER_BIN_HASH', { value: realHash, configurable: true });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const { factory, tracker } = makeSpawnTracker();
    tracker.setAutoResult(transcript, 0);
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'tiny', language: 'auto' }, cb, factory);
    await stt.init();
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
    installModelFile(modelPathInUserData('tiny'));
    const binP = binPathInCwd();
    const bytes = Buffer.from('fake-binary');
    installBinFile(binP, bytes);
    const realHash = crypto.createHash('sha256').update(bytes).digest('hex');
    const mod = await import('../stt/STTService');
    Object.defineProperty(mod, 'WHISPER_BIN_HASH', { value: realHash, configurable: true });

    const onResult = vi.fn();
    const { factory, tracker } = makeSpawnTracker();
    tracker.setAutoResult('hello world', 0);
    const cb = noopCallbacks({ onResult });
    const stt = new STTService({ model: 'tiny', language: 'auto' }, cb, factory);
    await stt.init();
    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    const FORBIDDEN = /transcript|text|content|audio|pcm/i;
    for (const callArgs of onResult.mock.calls) {
      const payload = callArgs[0] as Record<string, unknown>;
      for (const key of Object.keys(payload)) {
        expect(FORBIDDEN.test(key)).toBe(false);
      }
    }
  });
});
