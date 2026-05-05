// HandControl — MicCapture unit tests (TASK #47).
//
// vitest runs in node by default, so we stub the WebAudio + MediaDevices DOM
// surface directly on `globalThis`. The tests cover:
//   1. getUserMedia is called with `audio: true, video: false` (mic-side
//      counterpart to CameraCapture's `audio: false`).
//   2. NotAllowedError → mic_permission_denied; NotFoundError → no_mic_device.
//   3. When the worklet posts an Int16 ArrayBuffer back, the api callback is
//      invoked with that ArrayBuffer.
//   4. Privacy: console.log is NOT called with arguments containing the buffer.
//   5. stop() releases tracks, closes the AudioContext, and isRecording()
//      flips back to false.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MicCapture } from '../audio/MicCapture';

// --- Fake WebAudio + MediaStream surface ----------------------------------

interface FakeTrack {
  readyState: 'live' | 'ended';
  stop(): void;
}

interface FakeStream {
  getTracks(): FakeTrack[];
}

class FakeAudioWorkletNode {
  port: {
    onmessage: ((ev: MessageEvent) => void) | null;
    postMessage: (data: unknown, transfer?: Transferable[]) => void;
  };
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  constructor(_ctx: FakeAudioContext, _name: string) {
    this.port = {
      onmessage: null,
      postMessage: () => { /* noop */ },
    };
  }
  connect(target: { connect?: (t: unknown) => unknown }): { connect?: (t: unknown) => unknown } {
    return target;
  }
  disconnect(): void { /* noop */ }
}

class FakeGainNode {
  gain = { value: 1 };
  connect(target: unknown): unknown { return target; }
  disconnect(): void { /* noop */ }
}

class FakeMediaStreamSource {
  connect(_target: unknown): unknown { return _target; }
  disconnect(): void { /* noop */ }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  closed = false;
  audioWorklet: { addModule: (url: string) => Promise<void>; lastUrl?: string };
  destination = {};
  sampleRate: number;
  workletNodes: FakeAudioWorkletNode[] = [];

  constructor(opts?: { sampleRate?: number }) {
    this.sampleRate = opts?.sampleRate ?? 48000;
    const worklet: { addModule: (url: string) => Promise<void>; lastUrl?: string } = {
      addModule: (url: string): Promise<void> => {
        worklet.lastUrl = url;
        return Promise.resolve();
      },
    };
    this.audioWorklet = worklet;
    FakeAudioContext.instances.push(this);
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  createMediaStreamSource(_stream: FakeStream): FakeMediaStreamSource {
    return new FakeMediaStreamSource();
  }
  createGain(): FakeGainNode { return new FakeGainNode(); }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  createScriptProcessor(_size: number, _in: number, _out: number): unknown {
    throw new Error('ScriptProcessor not used in this test');
  }
  close(): Promise<void> { this.closed = true; return Promise.resolve(); }
}

function makeTrack(): FakeTrack {
  return { readyState: 'live', stop() { this.readyState = 'ended'; } };
}

function makeStream(tracks = [makeTrack()]): FakeStream {
  return { getTracks: () => tracks };
}

function setNavigator(value: unknown): void {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value,
  });
}

// performance.now is available in Node, but we keep an explicit assertion.
function ensurePerf(): void {
  if (typeof performance === 'undefined' || typeof performance.now !== 'function') {
    (globalThis as { performance: { now: () => number } }).performance = { now: () => 0 };
  }
}

function installAudioGlobals(): void {
  FakeAudioContext.instances = [];
  (globalThis as unknown as { AudioContext: typeof FakeAudioContext }).AudioContext =
    FakeAudioContext;
  (globalThis as unknown as { AudioWorkletNode: typeof FakeAudioWorkletNode }).AudioWorkletNode =
    FakeAudioWorkletNode;
  ensurePerf();
}

function uninstallAudioGlobals(): void {
  delete (globalThis as { AudioContext?: unknown }).AudioContext;
  delete (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
  setNavigator(undefined);
}

// --- Tests -----------------------------------------------------------------

describe('MicCapture.start()', () => {
  beforeEach(installAudioGlobals);
  afterEach(uninstallAudioGlobals);

  it('passes { audio: true, video: false } to getUserMedia', async () => {
    const getUserMedia = vi.fn().mockResolvedValue(makeStream());
    setNavigator({ mediaDevices: { getUserMedia } });

    const api = { dictateAudioChunk: vi.fn().mockResolvedValue({ ok: true }) };
    const mic = new MicCapture(api);
    await mic.start();

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    const args = getUserMedia.mock.calls[0]![0];
    expect(args.audio).toBe(true);
    expect(args.video).toBe(false);

    await mic.stop();
  });

  it('isRecording() flips true after start and false after stop', async () => {
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(makeStream()) } });
    const api = { dictateAudioChunk: vi.fn().mockResolvedValue({ ok: true }) };
    const mic = new MicCapture(api);
    expect(mic.isRecording()).toBe(false);
    await mic.start();
    expect(mic.isRecording()).toBe(true);
    await mic.stop();
    expect(mic.isRecording()).toBe(false);
  });

  it('constructs an AudioContext at 16 kHz and loads the worklet module', async () => {
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(makeStream()) } });
    const api = { dictateAudioChunk: vi.fn().mockResolvedValue({ ok: true }) };
    const mic = new MicCapture(api);
    await mic.start();
    expect(FakeAudioContext.instances.length).toBe(1);
    expect(FakeAudioContext.instances[0]!.sampleRate).toBe(16000);
    expect(FakeAudioContext.instances[0]!.audioWorklet.lastUrl).toMatch(/pcm-worklet\.js/);
    await mic.stop();
  });

  it('maps NotAllowedError → mic_permission_denied and surfaces via onError', async () => {
    const err = new Error('denied');
    err.name = 'NotAllowedError';
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(err) } });
    const api = { dictateAudioChunk: vi.fn().mockResolvedValue({ ok: true }) };
    const mic = new MicCapture(api);
    let captured: { kind: string; message: string } | null = null;
    mic.setOnError((e) => { captured = e; });
    await expect(mic.start()).rejects.toMatchObject({ kind: 'mic_permission_denied' });
    expect(captured).not.toBeNull();
    expect(captured!.kind).toBe('mic_permission_denied');
  });

  it('maps NotFoundError → no_mic_device', async () => {
    const err = new Error('not found');
    err.name = 'NotFoundError';
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(err) } });
    const api = { dictateAudioChunk: vi.fn().mockResolvedValue({ ok: true }) };
    const mic = new MicCapture(api);
    await expect(mic.start()).rejects.toMatchObject({ kind: 'no_mic_device' });
  });

  it('maps unrecognized errors → unknown kind', async () => {
    const err = new Error('weird');
    err.name = 'WeirdError';
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(err) } });
    const api = { dictateAudioChunk: vi.fn().mockResolvedValue({ ok: true }) };
    const mic = new MicCapture(api);
    await expect(mic.start()).rejects.toMatchObject({ kind: 'unknown' });
  });
});

describe('MicCapture worklet → IPC pipeline', () => {
  beforeEach(installAudioGlobals);
  afterEach(uninstallAudioGlobals);

  it('forwards a posted ArrayBuffer to api.dictateAudioChunk', async () => {
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(makeStream()) } });
    const dictateAudioChunk = vi.fn().mockResolvedValue({ ok: true });
    const mic = new MicCapture({ dictateAudioChunk });
    await mic.start();

    // Reach into the FakeAudioContext to grab the constructed worklet node.
    // (Production code wires it via sourceNode.connect(node) — the test just
    // needs to fire the message handler, which is symmetrically what the
    // worklet thread would do via port.postMessage.)
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx).toBeTruthy();
    // The MicCapture stored the worklet node internally; we reach in via
    // the prototype-friendly cast. This is intentional — the public surface
    // doesn't need to expose the node, but a test must drive it.
    const node = (mic as unknown as { workletNode: FakeAudioWorkletNode }).workletNode;
    expect(node).toBeTruthy();
    expect(node.port).toBeTruthy();

    // Synthesize a 1600-sample Int16 buffer and dispatch through the port
    // handler the way the worklet thread would.
    const synthetic = new Int16Array(1600);
    for (let i = 0; i < synthetic.length; i++) synthetic[i] = i & 0xff;
    const evt = { data: synthetic.buffer } as MessageEvent;
    node.port.onmessage!(evt);

    // dictateAudioChunk should have been called with the ArrayBuffer.
    expect(dictateAudioChunk).toHaveBeenCalledTimes(1);
    const arg = dictateAudioChunk.mock.calls[0]![0];
    expect(arg).toBeInstanceOf(ArrayBuffer);
    expect((arg as ArrayBuffer).byteLength).toBe(1600 * 2);

    await mic.stop();
  });

  it('does not console.log the PCM buffer (privacy MUST-S-04)', async () => {
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(makeStream()) } });
    const dictateAudioChunk = vi.fn().mockResolvedValue({ ok: true });
    const mic = new MicCapture({ dictateAudioChunk });
    await mic.start();

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => { /* swallow */ });
    const node = (mic as unknown as { workletNode: FakeAudioWorkletNode }).workletNode;
    const synthetic = new Int16Array(1600);
    const buf = synthetic.buffer;
    node.port.onmessage!({ data: buf } as MessageEvent);

    // Assert no console.log call carried the buffer (or any ArrayBuffer/TypedArray).
    for (const call of logSpy.mock.calls) {
      for (const arg of call) {
        expect(arg).not.toBe(buf);
        expect(arg instanceof ArrayBuffer).toBe(false);
        // Reject ArrayBufferViews (Int16Array, Float32Array, Uint8Array, …).
        expect(ArrayBuffer.isView(arg)).toBe(false);
      }
    }

    logSpy.mockRestore();
    await mic.stop();
  });
});

describe('MicCapture.stop()', () => {
  beforeEach(installAudioGlobals);
  afterEach(uninstallAudioGlobals);

  it('stops every track on the underlying stream', async () => {
    const t1 = makeTrack();
    const t2 = makeTrack();
    setNavigator({
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(makeStream([t1, t2])) },
    });
    const mic = new MicCapture({ dictateAudioChunk: vi.fn().mockResolvedValue({ ok: true }) });
    await mic.start();
    await mic.stop();
    expect(t1.readyState).toBe('ended');
    expect(t2.readyState).toBe('ended');
    expect(mic.isRecording()).toBe(false);
  });

  it('closes the AudioContext', async () => {
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(makeStream()) } });
    const mic = new MicCapture({ dictateAudioChunk: vi.fn().mockResolvedValue({ ok: true }) });
    await mic.start();
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.closed).toBe(false);
    await mic.stop();
    expect(ctx.closed).toBe(true);
  });

  it('is idempotent — calling stop() twice does not throw', async () => {
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(makeStream()) } });
    const mic = new MicCapture({ dictateAudioChunk: vi.fn().mockResolvedValue({ ok: true }) });
    await mic.start();
    await mic.stop();
    await expect(mic.stop()).resolves.toBeUndefined();
  });
});
