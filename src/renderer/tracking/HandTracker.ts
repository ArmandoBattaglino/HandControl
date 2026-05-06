// HandControl — HandTracker (PRD §11.2, TASK #17, BUG-04 zero-gap fixes).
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
//
// BUG-04 ZERO-GAP fixes (vedi `docs/debug/BUG-04-tracking-zerogap-plan.md`):
// - **Monotonic timestamp clamp** (Issue #5743, #4699): MediaPipe entra in
//   stato wedged se viene passato un ts <= previous. `nextTs()` garantisce
//   strict monotonicity con bump di 1 µs.
// - **Re-entrancy gate**: `inFlight` previene chiamate sovrapposte (synchronous
//   blocking di `detectForVideo` può causare oversubscription via setInterval
//   queue, Issue #4608).
// - **Empty-frame watchdog + scheduleRecreate**: dopo 30 frame consecutivi
//   con `landmarks=[]` ricreiamo il detector (Issue #5743 — no public reset).
// - **Try/catch + recreate on throw**: Issue #5743 pattern.
// - **Canvas 0×0 fix**: skip frame se `videoWidth=0` invece di azzerare il canvas.
// - **Confidence revert 0.3→0.5**: lo score MediaPipe è non-monotonic
//   (Issue #5293), valori più bassi possono RIDURRE le detection.
// - **WebGL contextlost handler**: recupera da driver hiccup (Issue #4720).
// - **`requestVideoFrameCallback` pump** con fallback `setInterval(33)` se rVFC
//   non firra per > 200ms (window minimizzata su alcune build Electron).
// - **`result.close()`**: free MediaPipe-allocated buffers per ridurre GC pressure.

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

/** setInterval cadence used as a backup pump when rVFC stops firing
 *  (BrowserWindow minimized on some Electron builds, document.hidden, etc). */
const PUMP_INTERVAL_MS = 33;

/** If rVFC has not fired for this many ms, activate the setInterval backup. */
const RVFC_VISIBILITY_TIMEOUT_MS = 200;

/** After N consecutive `landmarks=[]` results we recreate the detector
 *  (Issue #5743 — MediaPipe gives no public reset method). */
const EMPTY_WATCHDOG_THRESHOLD = 30;

/** Min interval between detector recreates. Lowered from 5000 → 2000 ms
 *  in dogfood: at 5s the second recreate during motion-loss bursts was
 *  always rate-limited, which delayed legit wedge recovery. */
const RECREATE_RATE_LIMIT_MS = 2000;

/** A timestamp clamp or throw within this window classifies the empty-frame
 *  burst as "likely wedge" — recreate is useful. Without recent symptoms,
 *  the empty-frame burst is "likely motion-loss" (hand out of frame / motion
 *  blur) — recreate doesn't help and we skip it to avoid latency spikes. */
const WEDGE_SYMPTOM_WINDOW_MS = 3000;

/** Diagnostic log rate-limit (per-tag). */
const DIAG_LOG_INTERVAL_MS = 1000;

/** Ring buffer size for inference latency percentiles. */
const LATENCY_BUFFER_SIZE = 200;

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
  /** Disable rVFC pump entirely (test-only). When true, only setInterval is used. */
  disableRvfc?: boolean;
}

/** Diagnostics exposed for the Settings → Avanzate UI and for E2E debugging. */
export interface TrackerDiagnostics {
  framesProcessed: number;
  framesEmpty: number;
  framesDropped: number;
  recreates: { throw: number; emptyWatchdog: number; webglContextLost: number };
  tsClamps: number;
  inferenceMs: { avg: number; p50: number; p95: number; p99: number };
  delegate: 'GPU' | 'CPU' | null;
  pumpKind: 'rvfc' | 'setInterval' | 'unknown';
  sessionStartMs: number;
  lastRecreateAt: number;
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private intervalHandle: ReturnType<typeof setInterval> | null = null;
  private rvfcHandle: number | null = null;
  private bufferCanvas: HTMLCanvasElement | null = null;
  private bufferCtx: CanvasRenderingContext2D | null = null;
  private onFrameCb: FrameCallback | null = null;
  private frameTimestamps: number[] = [];
  private stopped = false;
  private activeDelegate: 'GPU' | 'CPU' | null = null;

  // BUG-04 zero-gap state ---------------------------------------------------
  /** Last timestamp passed to detectForVideo. Used by `nextTs()` to clamp
   *  monotonically — MediaPipe wedges if ts <= previous (Issue #5743). */
  private lastTs = -1;
  /** True while a `detectForVideo` is in flight. New ticks are dropped (not
   *  queued) to prevent timestamp races / oversubscription (Issue #4608). */
  private inFlight = false;
  /** Consecutive frames with `landmarks=[]`. Empty-frame watchdog tripwire. */
  private consecutiveEmptyFrames = 0;
  /** Last successful `scheduleRecreate` time. Rate-limited to RECREATE_RATE_LIMIT_MS. */
  private lastRecreateAt = 0;
  /** Last rVFC tick wall time. The setInterval backup checks this to detect
   *  rVFC starvation (e.g. minimized window where rVFC stops firing). */
  private lastRvfcAt = 0;
  /** Tracks which pump kind is currently active. */
  private pumpKind: 'rvfc' | 'setInterval' | 'unknown' = 'unknown';
  /** Watchdog for visibility / rVFC starvation. */
  private rvfcVisibilityHandle: ReturnType<typeof setInterval> | null = null;

  // Rate-limit memory for diagnostic logs ----------------------------------
  private lastTsClampLogAt = 0;
  private lastReentryLogAt = 0;
  /** Wall time of the last "wedge symptom" (ts-clamp OR detectForVideo throw).
   *  Empty-frame watchdog uses this to decide whether to recreate (likely
   *  helpful) or skip (likely motion-loss, recreate wouldn't help). */
  private lastWedgeSymptomAt = 0;

  // Diagnostics counters ---------------------------------------------------
  private diag = {
    framesProcessed: 0,
    framesEmpty: 0,
    framesDropped: 0,
    recreatesThrow: 0,
    recreatesEmptyWatchdog: 0,
    recreatesWebglContextLost: 0,
    tsClamps: 0,
    sessionStartMs: 0,
    latencyRing: [] as number[],
  };

  constructor(private readonly options: HandTrackerOptions = {}) {}

  // -------------------------------------------------------------------------
  // Public surface
  // -------------------------------------------------------------------------

  /** Returns the delegate the HandLandmarker was actually created with. */
  getActiveDelegate(): 'GPU' | 'CPU' | null {
    return this.activeDelegate;
  }

  /** Register the per-frame callback (typically wires to GestureClassifier + Overlay). */
  onFrame(cb: FrameCallback): void {
    this.onFrameCb = cb;
  }

  /** Initialize the wasm fileset and HandLandmarker. Tries GPU, falls back to CPU. */
  async init(): Promise<void> {
    this.diag.sessionStartMs = performance.now();
    this.landmarker = await this.createLandmarker();
  }

  /**
   * Subscribe to per-frame video callbacks and start emitting landmark results.
   *
   * Pump strategy (BUG-04):
   *  1. If `requestVideoFrameCallback` is available on the HTMLVideoElement,
   *     use it as primary pump (precise, monotonic, browser-managed).
   *  2. ALWAYS start a `setInterval(33)` backup that activates if rVFC has
   *     not fired in 200 ms (covers the minimized-window case where rVFC
   *     stops). The backup tick is a no-op while rVFC is healthy.
   *
   * The backup is necessary because Chromium pauses rVFC on hidden windows
   * even with `backgroundThrottling: false`, while setInterval is honored.
   */
  bindVideo(video: HTMLVideoElement): void {
    if (!this.landmarker) {
      throw new Error('HandTracker.bindVideo called before init()');
    }
    this.video = video;
    this.stopped = false;

    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('HandTracker.bindVideo: failed to acquire 2D context for buffer canvas');
    }

    // BUG-04 — WebGL context loss recovery (Issue #4720, #2528, #5122).
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      // eslint-disable-next-line no-console
      console.warn('[track-gpu] context-lost — scheduling recreate');
      void this.scheduleRecreate('webgl-context-lost');
    });
    canvas.addEventListener('webglcontextrestored', () => {
      // eslint-disable-next-line no-console
      console.info('[track-gpu] context-restored');
    });

    this.bufferCanvas = canvas;
    this.bufferCtx = ctx;

    // Decide pump kind. Even if rVFC is supported, we ALSO start the
    // setInterval backup. The backup is fast-skipped while rVFC is healthy.
    const hasRvfc = !this.options.disableRvfc
      && typeof (video as HTMLVideoElement & {
        requestVideoFrameCallback?: unknown;
      }).requestVideoFrameCallback === 'function';

    if (hasRvfc) {
      this.pumpKind = 'rvfc';
      this.lastRvfcAt = performance.now();
      this.scheduleRvfc();
      // eslint-disable-next-line no-console
      console.info('[track-pump] kind=rvfc');
    } else {
      this.pumpKind = 'setInterval';
      // eslint-disable-next-line no-console
      console.info('[track-pump] kind=setInterval (rVFC unavailable)');
    }

    // setInterval backup. Always running. The tick body is `tickBackup` which
    // skips itself when rVFC has been firing recently.
    this.intervalHandle = setInterval(() => this.tickBackup(), PUMP_INTERVAL_MS);
  }

  /** Rolling 30-sample average frame rate. Returns 0 before first sample pair. */
  getFps(): number {
    const n = this.frameTimestamps.length;
    if (n < 2) return 0;
    const elapsed = this.frameTimestamps[n - 1]! - this.frameTimestamps[0]!;
    if (elapsed <= 0) return 0;
    return ((n - 1) * 1000) / elapsed;
  }

  /** Snapshot of all internal counters + percentiles. */
  getDiagnostics(): TrackerDiagnostics {
    const ring = this.diag.latencyRing;
    let avg = 0;
    let p50 = 0;
    let p95 = 0;
    let p99 = 0;
    if (ring.length > 0) {
      avg = ring.reduce((a, b) => a + b, 0) / ring.length;
      const sorted = [...ring].sort((a, b) => a - b);
      const pick = (frac: number): number =>
        sorted[Math.min(sorted.length - 1, Math.floor(frac * sorted.length))]!;
      p50 = pick(0.5);
      p95 = pick(0.95);
      p99 = pick(0.99);
    }
    return {
      framesProcessed: this.diag.framesProcessed,
      framesEmpty: this.diag.framesEmpty,
      framesDropped: this.diag.framesDropped,
      recreates: {
        throw: this.diag.recreatesThrow,
        emptyWatchdog: this.diag.recreatesEmptyWatchdog,
        webglContextLost: this.diag.recreatesWebglContextLost,
      },
      tsClamps: this.diag.tsClamps,
      inferenceMs: { avg, p50, p95, p99 },
      delegate: this.activeDelegate,
      pumpKind: this.pumpKind,
      sessionStartMs: this.diag.sessionStartMs,
      lastRecreateAt: this.lastRecreateAt,
    };
  }

  /** Reset all diagnostics counters; useful for the "Reset" button in UI. */
  resetDiagnostics(): void {
    this.diag.framesProcessed = 0;
    this.diag.framesEmpty = 0;
    this.diag.framesDropped = 0;
    this.diag.recreatesThrow = 0;
    this.diag.recreatesEmptyWatchdog = 0;
    this.diag.recreatesWebglContextLost = 0;
    this.diag.tsClamps = 0;
    this.diag.latencyRing = [];
    this.diag.sessionStartMs = performance.now();
  }

  /** Tear down the canvas pump and close the underlying landmarker. */
  dispose(): void {
    this.stopped = true;
    if (this.intervalHandle !== null) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
    if (this.rvfcVisibilityHandle !== null) {
      clearInterval(this.rvfcVisibilityHandle);
      this.rvfcVisibilityHandle = null;
    }
    if (this.rvfcHandle !== null && this.video) {
      const v = this.video as HTMLVideoElement & {
        cancelVideoFrameCallback?: (h: number) => void;
      };
      try { v.cancelVideoFrameCallback?.(this.rvfcHandle); } catch { /* noop */ }
      this.rvfcHandle = null;
    }
    // BUG-04 telemetry: dump diagnostics at dispose so multi-session dogfood
    // logs include cumulative numbers.
    const d = this.getDiagnostics();
    // eslint-disable-next-line no-console
    console.info(
      `[track-diag] dispose framesProcessed=${d.framesProcessed} `
      + `framesEmpty=${d.framesEmpty} framesDropped=${d.framesDropped} `
      + `recreates=throw:${d.recreates.throw}/empty:${d.recreates.emptyWatchdog}/`
      + `gpu:${d.recreates.webglContextLost} tsClamps=${d.tsClamps} `
      + `p99=${d.inferenceMs.p99.toFixed(1)}ms`,
    );
    this.video = null;
    this.bufferCanvas = null;
    this.bufferCtx = null;
    if (this.landmarker) {
      try { this.landmarker.close(); } catch { /* noop */ }
      this.landmarker = null;
    }
    this.frameTimestamps = [];
    this.activeDelegate = null;
    this.pumpKind = 'unknown';
  }

  // -------------------------------------------------------------------------
  // Internal — pump
  // -------------------------------------------------------------------------

  /** Schedule the next rVFC tick. */
  private scheduleRvfc(): void {
    if (this.stopped) return;
    const v = this.video as (HTMLVideoElement & {
      requestVideoFrameCallback?: (
        cb: (now: number, metadata: { mediaTime?: number; expectedDisplayTime?: number }) => void,
      ) => number;
    }) | null;
    if (!v || typeof v.requestVideoFrameCallback !== 'function') return;
    this.rvfcHandle = v.requestVideoFrameCallback((now, metadata) => {
      this.lastRvfcAt = performance.now();
      // Use rVFC-supplied timestamp when available — it's monotonic and
      // matches the actual decoded frame presentation time. Fall back to
      // performance.now() (clamped via nextTs) otherwise.
      const fromMeta = typeof metadata.expectedDisplayTime === 'number'
        ? metadata.expectedDisplayTime
        : (typeof metadata.mediaTime === 'number' ? metadata.mediaTime * 1000 : now);
      this.runFrame(fromMeta);
      this.scheduleRvfc();
    });
  }

  /** setInterval backup tick. No-ops if rVFC fired recently; otherwise runs
   *  a frame. This is what keeps the pump alive when the BrowserWindow is
   *  minimized and Chromium pauses rVFC. */
  private tickBackup(): void {
    if (this.stopped) return;
    if (this.pumpKind === 'rvfc') {
      const since = performance.now() - this.lastRvfcAt;
      if (since < RVFC_VISIBILITY_TIMEOUT_MS) return;
      // rVFC is starved — fall through and run a backup tick.
    }
    this.runFrame(performance.now());
  }

  /** Common per-frame logic. Receives an externally-supplied raw timestamp
   *  (from rVFC metadata or performance.now); pipes it through `nextTs()`
   *  to enforce monotonicity, then runs the inference + book-keeping. */
  private runFrame(rawTs: number): void {
    if (this.stopped) return;
    if (this.inFlight) {
      this.diag.framesDropped++;
      const now = performance.now();
      if (now - this.lastReentryLogAt > DIAG_LOG_INTERVAL_MS) {
        this.lastReentryLogAt = now;
        // eslint-disable-next-line no-console
        console.warn(
          `[track-reentry] dropping tick — inFlight=true (total dropped=${this.diag.framesDropped})`,
        );
      }
      return;
    }
    const v = this.video;
    const c = this.bufferCanvas;
    const cx = this.bufferCtx;
    const lm = this.landmarker;
    if (!v || !c || !cx || !lm) return;
    if (v.readyState < 2) return;

    // BUG-04 canvas 0×0 fix: skip the frame entirely if videoWidth/Height
    // haven't populated yet. The previous code used `videoWidth || c.width`
    // as fallback, which on first frame set the canvas to the cached default
    // (640x480) but then the next branch `c.width !== vw` was true (640 !== 0)
    // and resized to 0×0, producing an empty buffer for MediaPipe.
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (vw <= 0 || vh <= 0) {
      // Diagnostic: log once per second if the video element keeps reporting
      // 0×0 dimensions — usually means the stream is "open but empty"
      // (camera blocked by another process / driver issue / privacy switch).
      const now = performance.now();
      if (now - this.lastTsClampLogAt > DIAG_LOG_INTERVAL_MS) {
        // Reuse the ts-clamp throttle as a conservative shared limiter.
        this.lastTsClampLogAt = now;
        // eslint-disable-next-line no-console
        console.warn(
          `[track-camera] videoWidth=${vw} videoHeight=${vh} readyState=${v.readyState} — `
          + `stream open but no frames (camera in use by another app?)`,
        );
      }
      return;
    }
    if (c.width !== vw || c.height !== vh) {
      c.width = vw;
      c.height = vh;
    }

    const ts = this.nextTs(rawTs);
    this.inFlight = true;
    const tInferStart = performance.now();
    try {
      cx.drawImage(v, 0, 0, c.width, c.height);
      const result = lm.detectForVideo(c, ts);
      const tInferEnd = performance.now();
      this.recordLatency(tInferEnd - tInferStart);
      this.recordFrame(ts);
      this.diag.framesProcessed++;
      // Empty-frame watchdog (Issue #5743 — silent wedge recovery).
      // Wedge-aware: only recreate if we've seen a recent wedge symptom
      // (ts-clamp or throw) within WEDGE_SYMPTOM_WINDOW_MS. Without symptoms,
      // an empty-frame burst is most likely motion-loss / hand-out-of-frame,
      // and recreate wouldn't help (just wastes ~80 ms in init latency).
      if (!result.landmarks || result.landmarks.length === 0) {
        this.diag.framesEmpty++;
        this.consecutiveEmptyFrames++;
        if (this.consecutiveEmptyFrames === EMPTY_WATCHDOG_THRESHOLD) {
          const sinceSymptom = performance.now() - this.lastWedgeSymptomAt;
          const looksLikeWedge = this.lastWedgeSymptomAt > 0
            && sinceSymptom < WEDGE_SYMPTOM_WINDOW_MS;
          if (looksLikeWedge) {
            // eslint-disable-next-line no-console
            console.warn(
              `[track-empty] consecutiveFrames=${EMPTY_WATCHDOG_THRESHOLD} `
              + `+ recent wedge symptom (${sinceSymptom | 0}ms ago) → recreate`,
            );
            this.inFlight = false;
            void this.scheduleRecreate('empty-watchdog');
            return;
          } else {
            // eslint-disable-next-line no-console
            console.info(
              `[track-empty] consecutiveFrames=${EMPTY_WATCHDOG_THRESHOLD} `
              + `but no wedge symptom — assuming motion-loss, NOT recreating`,
            );
            // Reset counter so we re-check after another threshold of empties.
            // This prevents looping into the warn-no-recreate every frame.
            this.consecutiveEmptyFrames = 0;
          }
        }
      } else {
        this.consecutiveEmptyFrames = 0;
      }
      this.onFrameCb?.(result, ts);
      // Free MediaPipe-allocated buffers when the API supports it (>= 0.10.x
      // exposes close on some result types; we guard the call).
      const r = result as HandLandmarkerResult & { close?: () => void };
      if (typeof r.close === 'function') {
        try { r.close(); } catch { /* noop */ }
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(
        `[track-throw] detectForVideo error: ${e instanceof Error ? e.message : String(e)}`,
      );
      this.lastWedgeSymptomAt = performance.now();
      this.inFlight = false;
      void this.scheduleRecreate('throw');
      return;
    } finally {
      this.inFlight = false;
    }
  }

  /** Strict-monotonic timestamp helper. MediaPipe (Issue #5743, #4699)
   *  wedges permanently when ts <= previous; we clamp with a 1µs bump
   *  and increment the diagnostic counter. */
  private nextTs(rawTs: number): number {
    let ts = rawTs;
    if (!Number.isFinite(ts)) ts = performance.now();
    if (ts <= this.lastTs) {
      const clamped = this.lastTs + 0.001;
      this.diag.tsClamps++;
      this.lastWedgeSymptomAt = performance.now();
      const now = performance.now();
      if (now - this.lastTsClampLogAt > DIAG_LOG_INTERVAL_MS) {
        this.lastTsClampLogAt = now;
        // eslint-disable-next-line no-console
        console.warn(
          `[track-ts-clamp] raw=${ts.toFixed(3)} lastTs=${this.lastTs.toFixed(3)} `
          + `→ ${clamped.toFixed(3)} (total=${this.diag.tsClamps})`,
        );
      }
      ts = clamped;
    }
    this.lastTs = ts;
    return ts;
  }

  /** Build a fresh HandLandmarker. Tries GPU first, falls back to CPU. */
  private async createLandmarker(): Promise<HandLandmarker> {
    const wasmDir = this.options.wasmDir ?? DEFAULT_WASM_DIR;
    const modelAssetPath = this.options.modelAssetPath ?? DEFAULT_MODEL_PATH;
    const fileset = await FilesetResolver.forVisionTasks(wasmDir);

    const baseOpts = {
      numHands: this.options.numHands ?? 2,
      runningMode: 'VIDEO' as const,
      // BUG-04 confidence revert: 0.5 (default Google) is correct for real-time
      // interactive control. We previously lowered to 0.3 trying to reduce
      // tracking gaps but Issue #5293 documents the score as non-monotonic —
      // lower thresholds can REDUCE detections. The real cause of gaps is
      // the timestamp wedge (Issue #5743) addressed by nextTs() + watchdog.
      minHandDetectionConfidence: this.options.minHandDetectionConfidence ?? 0.5,
      minTrackingConfidence: this.options.minTrackingConfidence ?? 0.5,
    };

    let lm: HandLandmarker;
    try {
      lm = await HandLandmarker.createFromOptions(fileset, {
        ...baseOpts,
        baseOptions: { modelAssetPath, delegate: 'GPU' },
      });
      this.activeDelegate = 'GPU';
      // eslint-disable-next-line no-console
      console.info('[track-init] OK delegate=GPU');
    } catch (gpuErr) {
      // eslint-disable-next-line no-console
      console.warn('[HandTracker] GPU delegate unavailable, falling back to CPU:', gpuErr);
      lm = await HandLandmarker.createFromOptions(fileset, {
        ...baseOpts,
        baseOptions: { modelAssetPath, delegate: 'CPU' },
      });
      this.activeDelegate = 'CPU';
      // eslint-disable-next-line no-console
      console.info('[track-init] OK delegate=CPU (fallback)');
    }
    return lm;
  }

  /** Tear down + recreate the HandLandmarker. Rate-limited to avoid
   *  rebuild-loops when the underlying problem is persistent (e.g. camera
   *  permanently unplugged). */
  private async scheduleRecreate(reason: 'throw' | 'empty-watchdog' | 'webgl-context-lost'): Promise<void> {
    if (this.stopped) return;
    const now = performance.now();
    // First recreate is always allowed (lastRecreateAt = 0). Subsequent ones
    // are rate-limited so a persistent failure doesn't loop the rebuild.
    if (this.lastRecreateAt > 0 && now - this.lastRecreateAt < RECREATE_RATE_LIMIT_MS) {
      // eslint-disable-next-line no-console
      console.warn(
        `[track-recreate] reason=${reason} skipped (rate-limited; `
        + `last=${((now - this.lastRecreateAt) | 0)}ms ago)`,
      );
      return;
    }
    this.lastRecreateAt = now;
    // Increment the per-reason counter.
    if (reason === 'throw') this.diag.recreatesThrow++;
    else if (reason === 'empty-watchdog') this.diag.recreatesEmptyWatchdog++;
    else if (reason === 'webgl-context-lost') this.diag.recreatesWebglContextLost++;

    // Lock pump out during recreate.
    this.inFlight = true;
    const tStart = performance.now();
    try {
      try { this.landmarker?.close(); } catch { /* noop */ }
      this.landmarker = null;
      this.landmarker = await this.createLandmarker();
      // Reset state — the new detector has no timestamp memory.
      this.lastTs = -1;
      this.consecutiveEmptyFrames = 0;
      const elapsed = performance.now() - tStart;
      // eslint-disable-next-line no-console
      console.warn(
        `[track-recreate] reason=${reason} OK latencyMs=${elapsed.toFixed(0)}`,
      );
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(
        `[track-recreate] reason=${reason} FAILED: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      this.inFlight = false;
    }
  }

  // -------------------------------------------------------------------------
  // Internal — book-keeping
  // -------------------------------------------------------------------------

  private recordFrame(t: number): void {
    this.frameTimestamps.push(t);
    if (this.frameTimestamps.length > FPS_WINDOW) {
      this.frameTimestamps.shift();
    }
  }

  private recordLatency(ms: number): void {
    this.diag.latencyRing.push(ms);
    if (this.diag.latencyRing.length > LATENCY_BUFFER_SIZE) {
      this.diag.latencyRing.shift();
    }
  }
}
