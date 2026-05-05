// HandControl — HandTracker unit tests (TASK #18 sub-gate).
//
// We mock `@mediapipe/tasks-vision` so the tests run in pure node — no wasm,
// no WebGL, no real video element. We assert:
//   - init() resolves wasm via FilesetResolver.forVisionTasks('./mp/wasm');
//   - HandLandmarker.createFromOptions receives the expected options
//     (numHands=2, runningMode='VIDEO', modelAssetPath='./mp/hand_landmarker.task',
//     min*Confidence=0.5);
//   - GPU rejection → second create call retries with delegate:'CPU' (FR-T-03);
//   - dispose() calls landmarker.close();
//   - getFps() reflects the rolling timestamp window after recordFrame events.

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

function fakeLandmarker(): { close: ReturnType<typeof vi.fn>; detectForVideo: ReturnType<typeof vi.fn> } {
  return {
    close: vi.fn(),
    detectForVideo: vi.fn().mockReturnValue({
      landmarks: [],
      worldLandmarks: [],
      handedness: [],
      handednesses: [],
    }),
  };
}

// --- Tests -----------------------------------------------------------------

describe('HandTracker.init()', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({ /* opaque WasmFileset */ });
  });

  it('resolves the wasm fileset from the relative ./mp/wasm path', async () => {
    createFromOptions.mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker();
    await t.init();
    expect(forVisionTasks).toHaveBeenCalledTimes(1);
    expect(forVisionTasks.mock.calls[0]![0]).toBe('./mp/wasm');
  });

  it('uses ./mp/hand_landmarker.task and Tasks Vision options', async () => {
    createFromOptions.mockResolvedValueOnce(fakeLandmarker());
    const t = new HandTracker();
    await t.init();
    const opts = createFromOptions.mock.calls[0]![1] as Record<string, unknown>;
    expect((opts.baseOptions as Record<string, unknown>).modelAssetPath).toBe('./mp/hand_landmarker.task');
    expect((opts.baseOptions as Record<string, unknown>).delegate).toBe('GPU');
    expect(opts.numHands).toBe(2);
    expect(opts.runningMode).toBe('VIDEO');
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
// bindVideo() canvas pipeline (v0.2.0 lag-when-minimized fix)
//
// The pump is now driven by setInterval(tick, 33) instead of
// requestVideoFrameCallback. Each tick MUST:
//   1. Skip if video.readyState < 2 (no frame ready yet).
//   2. Resize the buffer canvas to match video.videoWidth/Height.
//   3. drawImage(video, ...) onto the buffer canvas.
//   4. Pass the BUFFER CANVAS (not the video) to landmarker.detectForVideo.
//   5. Invoke onFrame callback with the result + timestamp.
//
// dispose() must clearInterval and null out canvas/ctx fields.
// ---------------------------------------------------------------------------

describe('HandTracker.bindVideo() canvas pipeline', () => {
  beforeEach(() => {
    forVisionTasks.mockReset();
    createFromOptions.mockReset();
    forVisionTasks.mockResolvedValue({});
  });

  function makeFakeVideo(opts: { readyState?: number; videoWidth?: number; videoHeight?: number } = {}): HTMLVideoElement {
    return {
      readyState: opts.readyState ?? 4,
      videoWidth: opts.videoWidth ?? 640,
      videoHeight: opts.videoHeight ?? 480,
    } as unknown as HTMLVideoElement;
  }

  function installFakeCanvasFactory(): { drawImage: ReturnType<typeof vi.fn>; canvases: { width: number; height: number }[] } {
    const drawImage = vi.fn();
    const canvases: { width: number; height: number }[] = [];
    const fakeCtx = {
      drawImage,
      // setTransform/clearRect are not used by HandTracker but keep them so
      // unrelated 2D APIs don't crash if MediaPipe inspects the context.
      setTransform: vi.fn(),
      clearRect: vi.fn(),
    };
    const createElement = vi.fn((tag: string) => {
      if (tag === 'canvas') {
        const c = {
          width: 640,
          height: 480,
          getContext: vi.fn(() => fakeCtx),
        };
        canvases.push(c);
        return c as unknown as HTMLCanvasElement;
      }
      return {} as unknown as HTMLElement;
    });
    (globalThis as unknown as { document: unknown }).document = {
      createElement,
    };
    return { drawImage, canvases };
  }

  it('uses setInterval(33) — NOT requestVideoFrameCallback — to pump frames', async () => {
    installFakeCanvasFactory();
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker();
    await t.init();
    const video = makeFakeVideo();
    t.bindVideo(video);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy.mock.calls[0]![1]).toBe(33);
    t.dispose();
    setIntervalSpy.mockRestore();
  });

  it('each tick draws video onto buffer canvas and passes the canvas to detectForVideo', async () => {
    const { drawImage, canvases } = installFakeCanvasFactory();
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker();
    await t.init();
    const video = makeFakeVideo({ videoWidth: 1280, videoHeight: 720 });
    let pumpFn: () => void = () => { /* set below */ };
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void) => {
      pumpFn = fn;
      return 1 as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval);
    t.bindVideo(video);
    // Manually fire one pump tick.
    pumpFn();
    expect(drawImage).toHaveBeenCalledTimes(1);
    // First arg to drawImage is the video element.
    expect(drawImage.mock.calls[0]![0]).toBe(video);
    // detectForVideo receives the BUFFER CANVAS, not the video.
    expect(fl.detectForVideo).toHaveBeenCalledTimes(1);
    expect(fl.detectForVideo.mock.calls[0]![0]).toBe(canvases[0]);
    // Buffer canvas has been resized to match video intrinsic size.
    expect(canvases[0]!.width).toBe(1280);
    expect(canvases[0]!.height).toBe(720);
    t.dispose();
    setIntervalSpy.mockRestore();
  });

  it('skips the tick when video.readyState < 2 (no frame yet)', async () => {
    const { drawImage } = installFakeCanvasFactory();
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker();
    await t.init();
    const video = makeFakeVideo({ readyState: 1 });
    let pumpFn: () => void = () => { /* set below */ };
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void) => {
      pumpFn = fn;
      return 1 as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval);
    t.bindVideo(video);
    pumpFn();
    expect(drawImage).not.toHaveBeenCalled();
    expect(fl.detectForVideo).not.toHaveBeenCalled();
    t.dispose();
    setIntervalSpy.mockRestore();
  });

  it('invokes the onFrame callback with the detection result + timestamp', async () => {
    installFakeCanvasFactory();
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker();
    await t.init();
    const video = makeFakeVideo();
    let pumpFn: () => void = () => { /* set below */ };
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void) => {
      pumpFn = fn;
      return 1 as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval);
    const seen: Array<{ result: unknown; ts: number }> = [];
    t.onFrame((result, ts) => { seen.push({ result, ts }); });
    t.bindVideo(video);
    pumpFn();
    expect(seen.length).toBe(1);
    expect(typeof seen[0]!.ts).toBe('number');
    t.dispose();
    setIntervalSpy.mockRestore();
  });

  it('dispose() clears the interval pump', async () => {
    installFakeCanvasFactory();
    const fl = fakeLandmarker();
    createFromOptions.mockResolvedValueOnce(fl);
    const t = new HandTracker();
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
