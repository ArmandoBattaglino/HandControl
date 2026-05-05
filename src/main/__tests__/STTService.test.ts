/**
 * STTService unit tests — TASK #50 sub-gate, PRD §11.11.
 *
 * Verifies:
 *   - init() probes candidate paths and returns gracefully when missing.
 *   - init() computes SHA-256; pinned-mismatch throws integrity error WITHOUT loading.
 *   - init() with __PENDING__ pin warns once with computed hash and proceeds.
 *   - start() resets state; pushChunk while inactive is dropped.
 *   - stop() with <0.5s of audio → onResult({success:false, error:'audio_too_short'}).
 *   - stop() with sufficient audio → whisper.transcribe called → injectText → onResult({success:true}).
 *   - stop() when whisper.transcribe throws → onResult({success:false, error:'transcribe_failed'}); injectText NOT called.
 *   - PRIVACY: no console.* call in any happy/sad path contains the transcript text.
 *   - PRIVACY: cb.onResult never receives a payload with transcript-like keys.
 *
 * We mock `smart-whisper` and `electron` entirely; we mock `fs/promises` only
 * for the file-existence + hash code paths (using path-keyed fakes).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';

// --- Hoisted mocks --------------------------------------------------------

const { whisperMocks, electronMock, fsMocks } = vi.hoisted(() => {
  // smart-whisper Whisper class — capturing constructor + load + transcribe + free.
  const transcribeFn = vi.fn();
  const loadFn = vi.fn().mockResolvedValue(undefined);
  const freeFn = vi.fn().mockResolvedValue(undefined);
  const ctorFn = vi.fn();

  class FakeWhisper {
    constructor(file: string, config: unknown) {
      ctorFn(file, config);
    }
    async load(): Promise<void> {
      return loadFn();
    }
    async transcribe(pcm: Float32Array, params: unknown): Promise<unknown> {
      return transcribeFn(pcm, params);
    }
    async free(): Promise<void> {
      return freeFn();
    }
  }

  // fs/promises — path-keyed file existence + read.
  const existingPaths = new Set<string>();
  const fileBytes = new Map<string, Buffer>();

  return {
    whisperMocks: { transcribeFn, loadFn, freeFn, ctorFn, FakeWhisper },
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

vi.mock('smart-whisper', () => ({
  Whisper: whisperMocks.FakeWhisper,
}));

vi.mock('electron', () => electronMock);

vi.mock('node:fs/promises', () => ({
  access: fsMocks.access,
  open: fsMocks.open,
}));

// Import AFTER vi.mock blocks so the mocks resolve.
import { STTService, WHISPER_MODEL_HASHES } from '../stt/STTService';
import * as crypto from 'node:crypto';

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
  whisperMocks.transcribeFn.mockReset();
  whisperMocks.loadFn.mockReset().mockResolvedValue(undefined);
  whisperMocks.freeFn.mockReset().mockResolvedValue(undefined);
  whisperMocks.ctorFn.mockReset();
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
    const stt = new STTService({ model: 'base', language: 'auto' }, cb);

    await stt.init();

    expect(whisperMocks.ctorFn).not.toHaveBeenCalled();
    expect(cb.onToast).toHaveBeenCalledWith(expect.objectContaining({
      level: 'warn',
      message: expect.stringContaining('Modello'),
    }));
  });

  it('loads the model when SHA-256 pin is __PENDING__ (logs warn with computed hash)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { hash } = installModelFile(modelPathInUserData('base'));

    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb);
    await stt.init();

    expect(whisperMocks.ctorFn).toHaveBeenCalledTimes(1);
    expect(whisperMocks.loadFn).toHaveBeenCalledTimes(1);
    // The pending-hash warning should include the computed hash.
    const matched = warnSpy.mock.calls.some((args) =>
      args.some((a) => typeof a === 'string' && a.includes(hash)),
    );
    expect(matched).toBe(true);
  });

  it('throws integrity error and does NOT load when SHA-256 mismatches the pinned hash', async () => {
    installModelFile(modelPathInUserData('base'));
    // Pin a deliberately-wrong hash.
    (WHISPER_MODEL_HASHES as unknown as Record<string, string>).base =
      '0000000000000000000000000000000000000000000000000000000000000000';

    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb);

    await expect(stt.init()).rejects.toThrow('whisper_model_hash_mismatch');
    expect(whisperMocks.ctorFn).not.toHaveBeenCalled();
    expect(whisperMocks.loadFn).not.toHaveBeenCalled();
    // Toast should be emitted at error level.
    expect(cb.onToast).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
  });

  it('proceeds quietly when SHA-256 matches the pinned hash', async () => {
    const { hash } = installModelFile(modelPathInUserData('base'));
    (WHISPER_MODEL_HASHES as unknown as Record<string, string>).base = hash;

    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb);
    await stt.init();

    expect(whisperMocks.ctorFn).toHaveBeenCalledTimes(1);
    expect(whisperMocks.loadFn).toHaveBeenCalledTimes(1);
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
    const stt = new STTService({ model: 'base', language: 'auto' }, cb);
    await stt.init();
    return { stt, cb };
  }

  it('start() resets state; pushChunk while inactive is dropped', async () => {
    const { stt, cb } = await readyService();
    // Push chunk BEFORE start — should be dropped on the floor.
    stt.pushChunk(makePcmChunk(16000));
    // Now start + add insufficient audio (no chunks since the pre-start was dropped).
    stt.start();
    await stt.stop();
    // The dropped chunk means buffer was empty → audio_too_short.
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_short' });
    expect(cb.injectText).not.toHaveBeenCalled();
  });

  it('stop() with <0.5s of audio → onResult({success:false, error:"audio_too_short"})', async () => {
    const { stt, cb } = await readyService();
    stt.start();
    // 0.4s = 6400 samples at 16 kHz → below 8000-sample (0.5s) threshold.
    stt.pushChunk(makePcmChunk(6400));
    await stt.stop();

    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_short' });
    expect(cb.injectText).not.toHaveBeenCalled();
    expect(whisperMocks.transcribeFn).not.toHaveBeenCalled();
  });

  it('stop() with sufficient audio → transcribe called → injectText with text → onResult({success:true})', async () => {
    const { stt, cb } = await readyService();
    const transcript = 'Ciao questo è un test';
    whisperMocks.transcribeFn.mockResolvedValue({
      result: Promise.resolve([{ from: 0, to: 1000, text: transcript }]),
    });

    stt.start();
    // 1 second = 16000 samples — above the 0.5s threshold.
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    expect(whisperMocks.transcribeFn).toHaveBeenCalledTimes(1);
    const [pcmArg, paramsArg] = whisperMocks.transcribeFn.mock.calls[0];
    expect(pcmArg).toBeInstanceOf(Float32Array);
    expect(pcmArg.length).toBe(16000);
    // language: 'auto' → undefined override.
    expect((paramsArg as { language: unknown }).language).toBeUndefined();
    expect(cb.injectText).toHaveBeenCalledWith(transcript);
    expect(cb.onResult).toHaveBeenCalledWith({ success: true });
  });

  it('stop() when transcribe throws → onResult({success:false, error:"transcribe_failed"}); injectText NOT called', async () => {
    const { stt, cb } = await readyService();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    whisperMocks.transcribeFn.mockRejectedValue(new Error('boom'));

    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    expect(cb.injectText).not.toHaveBeenCalled();
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'transcribe_failed' });
  });

  it('stop() when transcript is empty → onResult({success:false, error:"transcribe_failed"})', async () => {
    const { stt, cb } = await readyService();
    whisperMocks.transcribeFn.mockResolvedValue({
      result: Promise.resolve([{ from: 0, to: 0, text: '   ' }]),
    });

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
    const stt = new STTService({ model: 'base', language: 'auto' }, cb);
    await stt.init();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    stt.start();
    // Feed 61 seconds of audio in 1-second chunks (16000 samples each).
    // The 61st chunk should trip the 60-second hard cap.
    const chunkSamples = 16000;
    let firedAtChunk = -1;
    for (let i = 0; i < 61; i++) {
      stt.pushChunk(makePcmChunk(chunkSamples));
      if (onResult.mock.calls.length > 0 && firedAtChunk === -1) {
        firedAtChunk = i;
      }
    }

    // The cap should have fired exactly once at the 61st chunk (index 60).
    expect(firedAtChunk).toBe(60);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_long' });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('audio buffer exceeded'));

    // After the cap fires, the service should be inactive — subsequent
    // pushChunk calls drop silently and a follow-up stop() returns
    // audio_too_short (the chunks were cleared).
    onResult.mockClear();
    stt.pushChunk(makePcmChunk(chunkSamples));
    await stt.stop();
    expect(injectText).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_short' });
    expect(whisperMocks.transcribeFn).not.toHaveBeenCalled();
  });

  it('pushChunk drops odd-byte ArrayBuffers', async () => {
    const { stt, cb } = await readyService();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    stt.start();
    // Odd byte length → dropped.
    stt.pushChunk(new ArrayBuffer(15));
    await stt.stop();

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('odd-byte'));
    expect(cb.onResult).toHaveBeenCalledWith({ success: false, error: 'audio_too_short' });
  });
});

describe('STTService when model is unavailable', () => {
  it('stop() returns model_missing error when init found no file', async () => {
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb);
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
    whisperMocks.transcribeFn.mockResolvedValue({
      result: Promise.resolve([{ from: 0, to: 1000, text: transcript }]),
    });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb);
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
    installModelFile(modelPathInUserData('base'));
    whisperMocks.transcribeFn.mockResolvedValue({
      result: Promise.resolve([{ from: 0, to: 1000, text: 'hello world' }]),
    });

    const onResult = vi.fn();
    const cb = noopCallbacks({ onResult });
    const stt = new STTService({ model: 'base', language: 'auto' }, cb);
    await stt.init();

    // Run one success + one failure cycle.
    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    whisperMocks.transcribeFn.mockRejectedValueOnce(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stt.start();
    stt.pushChunk(makePcmChunk(16000));
    await stt.stop();

    // At least one call (and we know we got two).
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
  it('frees the whisper model and is idempotent', async () => {
    installModelFile(modelPathInUserData('base'));
    const cb = noopCallbacks();
    const stt = new STTService({ model: 'base', language: 'auto' }, cb);
    await stt.init();

    await stt.dispose();
    await stt.dispose();

    expect(whisperMocks.freeFn).toHaveBeenCalledTimes(1);
  });
});
