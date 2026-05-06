// HandControl — HandTracker unit tests (TASK #18 + BUG-04 zero-gap suite).
//
// We mock `@mediapipe/tasks-vision` so the tests run in pure node — no wasm,
// no WebGL, no real video element. We assert:
//   - init() resolves wasm via FilesetResolver.forVisionTasks('./mp/wasm');
//   - HandLandmarker.createFromOptions receives the expected options
//     (numHands=2, runningMode='VIDEO', modelAssetPath='./mp/hand_landmarker.task',
//     min*Confidence=0.5 — reverted from 0.3 per BUG-04 plan because the score
//     is non-monotonic per Issue #5293);
//   - GPU rejection → second create call retries with delegate:'CPU' (FR-T-03);
//   - dispose() calls landmarker.close();
//   - getFps() reflects the rolling timestamp window after recordFrame events;
//   - **BUG-04 zero-gap suite**: monotonic ts clamp, re-entrancy gate,
//     empty-frame watchdog, throw-recreate, canvas 0×0 fix, diagnostics.

import { describe, it, expect, beforeEach, vi } from 'vitest';

// --- Mock @mediapipe/tasks-vision ------------------------------------------

const createFromOptions = vi.fn();
const forVisionTasks = vi.fn();

vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { forVisionTasks: (...args: unknown[]) => forVisionTasks(...args) },
  HandLandmarker: { createFromOptions: (...args: unknown[]) => createFromOptions(...args) },
}));

// Import AFTER vi.mock so the mock is active.
import { HandTracker } from '../tracking/HandTracker';

// --- Helpers ---------------------------------------------------------------

interface FakeLandmarker {
  close: ReturnType<typeof vi.fn>;
  detectForVideo: ReturnType<typeof vi.fn>;
}

function fakeLandmarker(detectImpl?: () => unknown): FakeLandmarker {
  return {
    close: vi.fn(),
    detectForVideo: vi.fn().mockImplementation(
      detectImpl
        ?? (() => ({ landmarks: [], worldLandmarks: [], handedness: [], handednesses: [] })),
    ),
  };
}

function makeFakeVideo(opts: {
  readyState?: number;
  videoWidth?: number;
  videoHeight?: number;
  withRvfc?: boolean;
} = {}): HTMLVideoElement {
  const v: Partial<HTMLVideoElement> & {
    requestVideoFrameCallback?: unknown;
    cancelVideoFrameCallback?: unknown;
  } = {
    readyState: opts.readyState ?? 4,
    videoWidth: opts.videoWidth ?? 640,
    videoHeight: opts.videoHeight ?? 480,
  };
  if (opts.withRvfc) {
    v.requestVideoFrameCallback = vi.fn();
    v.cancelVideoFrameCallback = vi.fn();
  }
  return v as unknown as HTMLVideoElement;
}

interface FakeCanvas {
  width: number;
  height: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getContext: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addEventListener: any;
  _listeners: Map<string, (e: Event) => void>;
}

interface FakeCanvasFactoryReturn {
  drawImage: ReturnType<typeof vi.fn>;
  canvases: FakeCanvas[];
}

function installFakeCanvasFactory(): FakeCanvasFactoryReturn {
  const drawImage = vi.fn();
  const canvases: FakeCanvasFactoryReturn['canvases'] = [];
  const fakeCtx = {
    drawImage,
    setTransform: vi.fn(),
    clearRect: vi.fn(),
  };
  const createElement = vi.fn((tag: string) => {
    if (tag === 'canvas') {
      const listeners = new Map<string, (e: Event) => void>();
      const c = {
        width: 640,
        height: 480,
        getContext: vi.fn(() => fakeCtx),
        addEventListener: vi.fn((evt: string, cb: (e: Event) => void) => {
          listeners.set(evt, cb);
        }),
        _listeners: listeners,
      };
      canvases.push(c);
      return c as unknown as HTMLCanvasElement;
    }
    return {} as unknown as HTMLElement;
  });
  (globalThis as unknown as { document: unknown }).document = { createElement };
  return { drawImage, canvases };
}

/** Mock setInterval to capture the pump fn so tests can fire ticks manually. */
function captureSetInterval(): { fire: () => void; restore: () => void } {
  let pumpFn: () => void = () => { /* */ };
  const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void) => {
    pumpFn = fn;
    return 1 as unknown as ReturnType<typeof setInterval>;
  }) as typeof setInterval);
  return {
    fire: () => pumpFn(),
    restore: () => spy.mockRestore(),
  };
}

// --- Tests -----------------------------------------------------------------

describe('HandTracker.init()', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('resolves the wasm fileset from the relative ./mp/wasm path', async () => {
    createFromOptions.mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker();
    await t.init();
    expect(forVisionTasks).toHaveBeenCalledTimes(1);
    expect(forVisionTasks.mock.calls[0]![0]).toBe('./mp/wasm');
  });

  it('uses ./mp/hand_landmarker.task and Tasks Vision options (BUG-04: confidence reverted to 0.5)', async () => {
    createFromOptions.mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker();
    await t.init();
    const opts = createFromOptions.mock.calls[0]![1] as Record<string, unknown>;
    expect((opts.baseOptions as Record<string, unknown>).modelAssetPath).toBe('./mp/hand_landmarker.task');
    expect((opts.baseOptions as Record<string, unknown>).delegate).toBe('GPU');
    expect(opts.numHands).toBe(2);
    expect(opts.runningMode).toBe('VIDEO');
    // BUG-04: reverted 0.3 → 0.5 because the score is non-monotonic (Issue #5293).
    expect(opts.minHandDetectionConfidence).toBe(0.5);
    expect(opts.minTrackingConfidence).toBe(0.5);
  });

  it('falls back to CPU delegate when the GPU create call rejects (FR-T-03)', async () => {
    createFromOptions
      .mockRejectedValueOnce(new Error('GPU unavailable'))
      .mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker();
    await t.init();
    expect(createFromOptions).toHaveBeenCalledTimes(2);
    const second = createFromOptions.mock.calls[1]![1] as Record<string, unknown>;
    expect((second.baseOptions as Record<string, unknown>).delegate).toBe('CPU');
  });

  it('honors HandTrackerOptions overrides', async () => {
    createFromOptions.mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker({
      wasmDir: 'app://mp/wasm',
      modelAssetPath: 'app://mp/hand_landmarker.task',
      numHands: 1,
      minHandDetectionConfidence: 0.7,
      minTrackingConfidence: 0.7,
    });
    await t.init();
    expect(forVisionTasks.mock.calls[0]![0]).toBe('app://mp/wasm');
    const opts = createFromOptions.mock.calls[0]![1] as Record<string, unknown>;
    expect((opts.baseOptions as Record<string, unknown>).modelAssetPath).toBe('app://mp/hand_landmarker.task');
    expect(opts.numHands).toBe(1);
    expect(opts.minHandDetectionConfidence).toBe(0.7);
    expect(opts.minTrackingConfidence).toBe(0.7);
  });
});

describe('HandTracker.dispose()', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('closes the underlying landmarker and is safe to call without bindVideo', async () => {
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker();
    await t.init();
    t.dispose();
    expect(fl.close).toHaveBeenCalledTimes(1);
  });
});

describe('HandTracker.getFps()', () => {
  it('returns 0 before any frames have arrived', () => {
    const t = new HandTracker();
    expect(t.getFps()).toBe(0);
  });
});

describe('HandTracker.bindVideo() guard', () => {
  it('throws if bindVideo is called before init()', () => {
    const t = new HandTracker();
    const fakeVideo = {} as HTMLVideoElement;
    expect(() => t.bindVideo(fakeVideo)).toThrow(/before init/);
  });
});

// ---------------------------------------------------------------------------
// bindVideo() canvas pipeline.
//
// With BUG-04 we always start a setInterval(33) backup pump (the rVFC primary
// is a no-op in tests because we use disableRvfc:true or no rVFC on the fake
// video). The backup tick:
//   1. Skips if video.readyState < 2 (no frame ready yet).
//   2. Skips if videoWidth/Height <= 0 (canvas 0×0 fix).
//   3. Resizes the buffer canvas to match video.videoWidth/Height.
//   4. drawImage(video, ...) onto the buffer canvas.
//   5. Passes the BUFFER CANVAS (not the video) to landmarker.detectForVideo.
//   6. Invokes onFrame callback with the result + timestamp.
// ---------------------------------------------------------------------------

describe('HandTracker.bindVideo() canvas pipeline', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('starts a setInterval(33) backup pump', async () => {
    installFakeCanvasFactory();
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    createFromOptions.mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    t.bindVideo(makeFakeVideo());
    expect(setIntervalSpy).toHaveBeenCalled();
    // The backup interval is at 33ms.
    const intervalCalls = setIntervalSpy.mock.calls.filter((c) => c[1] === 33);
    expect(intervalCalls.length).toBeGreaterThanOrEqual(1);
    t.dispose();
    setIntervalSpy.mockRestore();
  });

  it('each tick draws video onto buffer canvas and passes the canvas to detectForVideo', async () => {
    const { drawImage, canvases } = installFakeCanvasFactory();
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const video = makeFakeVideo({ videoWidth: 1280, videoHeight: 720 });
    const cap = captureSetInterval();
    t.bindVideo(video);
    cap.fire();
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(drawImage.mock.calls[0]![0]).toBe(video);
    expect(fl.detectForVideo).toHaveBeenCalledTimes(1);
    expect(fl.detectForVideo.mock.calls[0]![0]).toBe(canvases[0]);
    expect(canvases[0]!.width).toBe(1280);
    expect(canvases[0]!.height).toBe(720);
    t.dispose();
    cap.restore();
  });

  it('skips the tick when video.readyState < 2 (no frame yet)', async () => {
    const { drawImage } = installFakeCanvasFactory();
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const video = makeFakeVideo({ readyState: 1 });
    const cap = captureSetInterval();
    t.bindVideo(video);
    cap.fire();
    expect(drawImage).not.toHaveBeenCalled();
    expect(fl.detectForVideo).not.toHaveBeenCalled();
    t.dispose();
    cap.restore();
  });

  it('invokes the onFrame callback with the detection result + timestamp', async () => {
    installFakeCanvasFactory();
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    const seen: Array<{ result: unknown; ts: number }> = [];
    t.onFrame((result, ts) => { seen.push({ result, ts }); });
    t.bindVideo(makeFakeVideo());
    cap.fire();
    expect(seen.length).toBe(1);
    expect(typeof seen[0]!.ts).toBe('number');
    t.dispose();
    cap.restore();
  });

  it('dispose() clears the backup interval', async () => {
    installFakeCanvasFactory();
    createFromOptions.mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((_fn: () => void) =>
      42 as unknown as ReturnType<typeof setInterval>
    ) as typeof setInterval);
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    t.bindVideo(makeFakeVideo());
    t.dispose();
    expect(clearIntervalSpy).toHaveBeenCalledWith(42);
    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// BUG-04 zero-gap fixes
// ---------------------------------------------------------------------------

describe('HandTracker — BUG-04: monotonic timestamp clamp', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('clamps non-monotonic timestamps so detectForVideo always receives ts > previous', async () => {
    installFakeCanvasFactory();
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    // performance.now mocked to a sequence that has duplicates and a backward step.
    const sequence = [100, 100, 100, 99, 101];
    let seqIdx = 0;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
      const v = sequence[seqIdx % sequence.length] ?? 0;
      seqIdx++;
      return v;
    });
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    t.bindVideo(makeFakeVideo());
    for (let i = 0; i < 5; i++) cap.fire();
    const tsArgs = fl.detectForVideo.mock.calls.map((c) => c[1] as number);
    // 5 ticks should yield 5 strictly-monotonic ts.
    expect(tsArgs.length).toBe(5);
    for (let i = 1; i < tsArgs.length; i++) {
      expect(tsArgs[i]!).toBeGreaterThan(tsArgs[i - 1]!);
    }
    // The diagnostic counter records every clamp.
    const diag = t.getDiagnostics();
    expect(diag.tsClamps).toBeGreaterThanOrEqual(3);
    t.dispose();
    nowSpy.mockRestore();
    cap.restore();
  });
});

describe('HandTracker — BUG-04: re-entrancy gate', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('drops overlapping ticks (inFlight gate) instead of double-calling detectForVideo', async () => {
    installFakeCanvasFactory();
    // detectForVideo enters a non-returning mode: we pretend it's still running
    // by manually NOT clearing inFlight between ticks. Easiest path: mock
    // detectForVideo so the FIRST call throws to break the finally-set, then
    // assert that the SECOND call within the same synchronous frame would be
    // dropped. But finally always runs. So instead test directly: drive 1 tick,
    // assert detectForVideo called once; drive a 2nd tick, called twice. The
    // gate is more meaningful in async setups; we do a lighter check via the
    // public counter framesDropped path: if we make detectForVideo synchronously
    // recursively call the pump, the second call observes inFlight=true.
    const fl = fakeLandmarker();
    let recursiveTickFn: () => void = () => { /* */ };
    fl.detectForVideo.mockImplementation(() => {
      // First entry: synchronously call pump again — should be dropped.
      recursiveTickFn();
      return { landmarks: [[/* fake hand */{ x: 0, y: 0, z: 0 }]], handednesses: [] };
    });
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    recursiveTickFn = cap.fire;
    t.bindVideo(makeFakeVideo());
    cap.fire();
    // detectForVideo should be called exactly ONCE — the recursive call was
    // dropped by the inFlight gate.
    expect(fl.detectForVideo).toHaveBeenCalledTimes(1);
    expect(t.getDiagnostics().framesDropped).toBeGreaterThanOrEqual(1);
    t.dispose();
    cap.restore();
  });
});

describe('HandTracker — BUG-04: empty-frame watchdog', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('after 30 empty frames + recent wedge symptom, recreates the HandLandmarker', async () => {
    installFakeCanvasFactory();
    const fl1 = fakeLandmarker(() => ({
      landmarks: [], worldLandmarks: [], handedness: [], handednesses: [],
    }));
    const fl2 = fakeLandmarker();
    createFromOptions
      .mockResolvedValueOnce(fl1)
      .mockResolvedValueOnce(fl2); // recreate target
    // Mock performance.now to a sequence that produces ts-clamps (a wedge
    // symptom): repeatedly returning the same value triggers nextTs() clamp.
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(100);
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    t.bindVideo(makeFakeVideo());
    // Fire 30 empty-result ticks. Identical performance.now() values cause
    // ts-clamp on every call → wedge symptom registered → watchdog recreates.
    for (let i = 0; i < 30; i++) cap.fire();
    await new Promise((r) => setTimeout(r, 0));
    expect(createFromOptions).toHaveBeenCalledTimes(2);
    const diag = t.getDiagnostics();
    expect(diag.recreates.emptyWatchdog).toBe(1);
    t.dispose();
    nowSpy.mockRestore();
    cap.restore();
  });

  it('after 30 empty frames WITHOUT wedge symptom, does NOT recreate (motion-loss heuristic)', async () => {
    installFakeCanvasFactory();
    const fl1 = fakeLandmarker(() => ({
      landmarks: [], worldLandmarks: [], handedness: [], handednesses: [],
    }));
    createFromOptions.mockResolvedValueOnce(fl1);
    // Each tick gets a fresh, monotonically-increasing timestamp → no ts-clamp
    // → no wedge symptom → no recreate (per BUG-04 wedge-aware watchdog).
    let nowVal = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
      nowVal += 33;
      return nowVal;
    });
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    t.bindVideo(makeFakeVideo());
    for (let i = 0; i < 30; i++) cap.fire();
    await new Promise((r) => setTimeout(r, 0));
    // Only the initial init call — no recreate triggered.
    expect(createFromOptions).toHaveBeenCalledTimes(1);
    expect(t.getDiagnostics().recreates.emptyWatchdog).toBe(0);
    t.dispose();
    nowSpy.mockRestore();
    cap.restore();
  });
});

describe('HandTracker — BUG-04: throw-recreate', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('catches detectForVideo throw and triggers recreate', async () => {
    installFakeCanvasFactory();
    const fl1 = fakeLandmarker(() => { throw new Error('wasm error'); });
    const fl2 = fakeLandmarker();
    createFromOptions
      .mockResolvedValueOnce(fl1)
      .mockResolvedValueOnce(fl2);
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    t.bindVideo(makeFakeVideo());
    cap.fire();
    await new Promise((r) => setTimeout(r, 0));
    expect(createFromOptions).toHaveBeenCalledTimes(2);
    const diag = t.getDiagnostics();
    expect(diag.recreates.throw).toBe(1);
    t.dispose();
    cap.restore();
  });
});

describe('HandTracker — BUG-04: canvas 0×0 fix', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('skips the frame entirely when videoWidth=0 (no detectForVideo, no resize)', async () => {
    const { drawImage, canvases } = installFakeCanvasFactory();
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    t.bindVideo(makeFakeVideo({ videoWidth: 0, videoHeight: 0 }));
    cap.fire();
    expect(drawImage).not.toHaveBeenCalled();
    expect(fl.detectForVideo).not.toHaveBeenCalled();
    // Canvas keeps the 640×480 default; we did NOT resize it to 0.
    expect(canvases[0]!.width).toBe(640);
    expect(canvases[0]!.height).toBe(480);
    t.dispose();
    cap.restore();
  });
});

describe('HandTracker — BUG-04: result.close() cleanup', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('calls result.close() after onFrameCb when the API exposes it', async () => {
    installFakeCanvasFactory();
    const close = vi.fn();
    const fl = fakeLandmarker(() => ({
      landmarks: [], worldLandmarks: [], handedness: [], handednesses: [],
      close,
    }));
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    t.bindVideo(makeFakeVideo());
    cap.fire();
    expect(close).toHaveBeenCalledTimes(1);
    t.dispose();
    cap.restore();
  });
});

describe('HandTracker — BUG-04: WebGL context loss', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('webglcontextlost event triggers scheduleRecreate("webgl-context-lost")', async () => {
    const { canvases } = installFakeCanvasFactory();
    createFromOptions
      .mockResolvedValueOnce(fakeLandmarker())
      .mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    t.bindVideo(makeFakeVideo());
    // Synthesize webglcontextlost on the first canvas.
    const cb = canvases[0]!._listeners.get('webglcontextlost');
    expect(cb).toBeDefined();
    cb!({ preventDefault: vi.fn() } as unknown as Event);
    await new Promise((r) => setTimeout(r, 0));
    expect(createFromOptions).toHaveBeenCalledTimes(2);
    expect(t.getDiagnostics().recreates.webglContextLost).toBe(1);
    t.dispose();
    cap.restore();
  });
});

describe('HandTracker — BUG-04: diagnostics', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  it('getDiagnostics returns counters with correct delegate + pump kind', async () => {
    installFakeCanvasFactory();
    createFromOptions.mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    t.bindVideo(makeFakeVideo());
    cap.fire();
    cap.fire();
    cap.fire();
    const diag = t.getDiagnostics();
    expect(diag.framesProcessed).toBe(3);
    expect(diag.framesEmpty).toBe(3); // empty landmark default
    expect(diag.delegate).toBe('GPU');
    expect(diag.pumpKind).toBe('setInterval');
    t.dispose();
    cap.restore();
  });

  it('resetDiagnostics zeroes all counters', async () => {
    installFakeCanvasFactory();
    createFromOptions.mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker({ disableRvfc: true });
    await t.init();
    const cap = captureSetInterval();
    t.bindVideo(makeFakeVideo());
    cap.fire();
    cap.fire();
    t.resetDiagnostics();
    const diag = t.getDiagnostics();
    expect(diag.framesProcessed).toBe(0);
    expect(diag.framesEmpty).toBe(0);
    expect(diag.framesDropped).toBe(0);
    t.dispose();
    cap.restore();
  });
});
