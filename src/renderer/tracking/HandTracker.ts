// HandControl — HandTracker (PRD §11.2, TASK #17).
//
// Wraps `@mediapipe/tasks-vision` HandLandmarker and emits a per-frame result
// to a registered callback. Uses the NEW Tasks Vision API (HandLandmarker,
// FilesetResolver) — NOT the legacy `@mediapipe/hands` package
// (DEC-002, research B). Loads wasm + model from RELATIVE paths
// (`./mp/wasm`, `./mp/hand_landmarker.task`) so the same code works in dev
// (Vite serving from `dist/renderer/mp/...`) and packaged
// (`app.asar.unpacked/dist/renderer/mp/...` — asarUnpack handles the rewrite).
//
// GPU delegate is attempted first; on rejection (e.g. WebGL blocklisted on
// locked-down boxes) we fall back to CPU once and continue with a console
// warning (FR-T-03). MediaPipe model output is left intact: callers receive
// the raw `HandLandmarkerResult` along with the millisecond timestamp.

import {
  FilesetResolver,
  HandLandmarker,
  type HandLandmarkerResult,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';

export type { HandLandmarkerResult, NormalizedLandmark };

export type FrameCallback = (result: HandLandmarkerResult, timestampMs: number) => void;

/** Default paths under `dist/renderer/` — see vite.config.mts viteStaticCopy targets. */
const DEFAULT_WASM_DIR = './mp/wasm';
const DEFAULT_MODEL_PATH = './mp/hand_landmarker.task';

const FPS_WINDOW = 30;

// Canvas-driven pump cadence (ms). 33ms ≈ 30 FPS — matches the 30 FPS the
// HandLandmarker is tuned for. We INTENTIONALLY use setInterval (not
// requestVideoFrameCallback or requestAnimationFrame): both rVFC and rAF are
// paused / heavily throttled by Chromium when the BrowserWindow is minimized
// (`document.visibilityState === 'hidden'`). That throttling is independent
// of Electron's `webPreferences.backgroundThrottling: false` flag, which
// only protects timer-based callbacks. The canvas-pipeline approach is
// load-bearing for the v0.2.0 background-mode promise: tracking must keep
// running at full FPS while the HUD window is minimized so the user can
// continue to drive their other windows hands-free.
const PUMP_INTERVAL_MS = 33;

export interface HandTrackerOptions {
  /** Relative URL to the wasm directory. Defaults to `./mp/wasm`. */
  wasmDir?: string;
  /** Relative URL to the .task model file. Defaults to `./mp/hand_landmarker.task`. */
  modelAssetPath?: string;
  /** Override numHands (default 2). */
  numHands?: number;
  /** Override min detection confidence (default 0.5). */
  minHandDetectionConfidence?: number;
  /** Override min tracking confidence (default 0.5). */
  minTrackingConfidence?: number;
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private intervalHandle: ReturnType<typeof setInterval> | null = null;
  private bufferCanvas: HTMLCanvasElement | null = null;
  private bufferCtx: CanvasRenderingContext2D | null = null;
  private onFrameCb: FrameCallback | null = null;
  private frameTimestamps: number[] = [];
  private stopped = false;

  constructor(private readonly options: HandTrackerOptions = {}) {}

  /** Register the per-frame callback (typically wires to GestureClassifier + Overlay). */
  onFrame(cb: FrameCallback): void {
    this.onFrameCb = cb;
  }

  /** Initialize the wasm fileset and HandLandmarker. Tries GPU, falls back to CPU. */
  async init(): Promise<void> {
    const wasmDir = this.options.wasmDir ?? DEFAULT_WASM_DIR;
    const modelAssetPath = this.options.modelAssetPath ?? DEFAULT_MODEL_PATH;

    const fileset = await FilesetResolver.forVisionTasks(wasmDir);

    const baseOpts = {
      numHands: this.options.numHands ?? 2,
      runningMode: 'VIDEO' as const,
      minHandDetectionConfidence: this.options.minHandDetectionConfidence ?? 0.5,
      minTrackingConfidence: this.options.minTrackingConfidence ?? 0.5,
    };

    try {
      this.landmarker = await HandLandmarker.createFromOptions(fileset, {
        ...baseOpts,
        baseOptions: { modelAssetPath, delegate: 'GPU' },
      });
    } catch (gpuErr) {
      // FR-T-03: log and fall back once to CPU.
      // eslint-disable-next-line no-console
      console.warn('[HandTracker] GPU delegate unavailable, falling back to CPU:', gpuErr);
      this.landmarker = await HandLandmarker.createFromOptions(fileset, {
        ...baseOpts,
        baseOptions: { modelAssetPath, delegate: 'CPU' },
      });
    }
  }

  /**
   * Subscribe to per-frame video callbacks and start emitting landmark results.
   *
   * BUGFIX (v0.2.0 lag-when-minimized): we used to drive the inference loop
   * with `video.requestVideoFrameCallback` (or `requestAnimationFrame` as
   * fallback). Chromium pauses BOTH of those callback streams when the
   * BrowserWindow is minimized — independent of `backgroundThrottling: false`,
   * which only protects timers. The result was 1–5 FPS during background use,
   * making cursor / ghost / feedback-overlay all feel laggy and preventing the
   * DoublePinchReclaimDetector from firing (it needs ~18 frames in 600 ms).
   *
   * The fix: drive a `setInterval(tick, 33)` pump that draws the latest
   * decoded frame from the video element onto an offscreen canvas, then hands
   * the CANVAS to MediaPipe. setInterval is timer-based and IS protected by
   * `backgroundThrottling: false`. drawImage(video, ...) reads the latest
   * frame buffer the way any frame-grab does — even when Chromium has paused
   * the visibility-driven compositing path. MediaPipe Tasks Vision'
   * `detectForVideo()` accepts `HTMLVideoElement | HTMLCanvasElement |
   * ImageBitmap | OffscreenCanvas`, so swapping in the canvas is a no-op
   * for the inference contract.
   */
  bindVideo(video: HTMLVideoElement): void {
    if (!this.landmarker) {
      throw new Error('HandTracker.bindVideo called before init()');
    }
    this.video = video;
    this.stopped = false;

    // Lazily create the offscreen buffer canvas. Initial size mirrors a
    // reasonable VGA default; we resize on first frame once `videoWidth` /
    // `videoHeight` are populated by the camera stream.
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('HandTracker.bindVideo: failed to acquire 2D context for buffer canvas');
    }
    this.bufferCanvas = canvas;
    this.bufferCtx = ctx;

    const tick = (): void => {
      if (this.stopped) return;
      const v = this.video;
      const c = this.bufferCanvas;
      const cx = this.bufferCtx;
      const lm = this.landmarker;
      if (!v || !c || !cx || !lm) return;
      // HAVE_CURRENT_DATA — at least one frame is decoded and ready to draw.
      if (v.readyState < 2) return;
      // Sync canvas dimensions to the video stream's intrinsic size. The
      // first useful tick after camera.start() is when videoWidth flips
      // from 0 to the real value; resize once and skip further allocs.
      const vw = v.videoWidth || c.width;
      const vh = v.videoHeight || c.height;
      if (c.width !== vw || c.height !== vh) {
        c.width = vw;
        c.height = vh;
      }
      const t = performance.now();
      try {
        cx.drawImage(v, 0, 0, c.width, c.height);
        const result = lm.detectForVideo(c, t);
        this.recordFrame(t);
        this.onFrameCb?.(result, t);
      } catch (e) {
        // eslint-disable-next-line no-console
        console.warn('[HandTracker] detectForVideo threw:', e);
      }
    };

    this.intervalHandle = setInterval(tick, PUMP_INTERVAL_MS);
  }

  /** Rolling 30-sample average frame rate. Returns 0 before first sample pair. */
  getFps(): number {
    const n = this.frameTimestamps.length;
    if (n < 2) return 0;
    const elapsed = this.frameTimestamps[n - 1]! - this.frameTimestamps[0]!;
    if (elapsed <= 0) return 0;
    return ((n - 1) * 1000) / elapsed;
  }

  /** Tear down the canvas pump and close the underlying landmarker. */
  dispose(): void {
    this.stopped = true;
    if (this.intervalHandle !== null) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
    this.video = null;
    this.bufferCanvas = null;
    this.bufferCtx = null;
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
    this.frameTimestamps = [];
  }

  private recordFrame(t: number): void {
    this.frameTimestamps.push(t);
    if (this.frameTimestamps.length > FPS_WINDOW) {
      this.frameTimestamps.shift();
    }
  }
}

