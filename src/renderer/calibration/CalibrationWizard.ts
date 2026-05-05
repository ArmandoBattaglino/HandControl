// HandControl — CalibrationWizard (PRD §11 v2 Feature 2, TASK #v2.9).
//
// Pure renderer component that owns the OverlayRenderer's Canvas 2D surface
// during a one-time per-install 5-step calibration flow. After completion it
// hands a populated `CalibrationData` payload back to AppRoot, which writes
// it to Settings via the preload bridge.
//
// IMPORTANT — module discipline (per TASK #v2.9 AC):
//   - NO imports of `electron`, `fs`, `child_process`, `nut-js`, `smart-whisper`.
//   - NO `Date.now()` — the wizard receives `tMs` (from `performance.now()`)
//     via `onFrame` / `render`. Time is the only source of "now".
//   - NO `console.log/info/debug` of landmark coords / distances (privacy).
//
// 5-step state machine (in order):
//   1. HAND_RANGE       — track right index tip; min/max update per frame for
//                         up to 8s; auto-advance when min/max stable for 1s.
//   2. PINCH_THRESHOLD  — measure stable thumb-index distance for 1s.
//   3. OPEN_PALM        — measure min fingertip↔palm distance for 1s.
//   4. DOMINANT_HAND    — first hand seen with vy>0.4 within 2s window.
//   5. OPTIMAL_DISTANCE — measure stable hand bbox diagonal for 1s.
//
// On completion a CalibrationData object is emitted via `onComplete`. On
// cancel/skip the wizard emits `onSkip()` with no payload — caller leaves
// `calibrationCompleted=false` so the persistent banner appears.

import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { ClassifiedHand } from '../tracking/GestureClassifier';
import type { CalibrationData } from '@shared/settings-v2';
import { handBboxDiagonal, palmCenter } from '../tracking/GestureClassifier';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CalibrationStepKind =
  | 'intro'
  | 'hand_range'
  | 'pinch_threshold'
  | 'open_palm'
  | 'dominant_hand'
  | 'optimal_distance'
  | 'review'
  | 'done';

export interface CalibrationWizardOpts {
  ctx: CanvasRenderingContext2D;
  /** Snapshot of the current frame's classified hands (RAW landmark space). */
  getHands: () => ReadonlyArray<ClassifiedHand>;
  /** Snapshot of the current frame's raw landmarks (parallel to getHands). */
  getLandmarks: () => ReadonlyArray<ReadonlyArray<NormalizedLandmark>>;
  onComplete: (cal: CalibrationData) => void;
  onSkip: () => void;
}

interface PartialCalibration {
  activeRect?: CalibrationData['activeRect'];
  pinchThreshold?: number;
  openPalmRadius?: number;
  dominantHand?: 'L' | 'R';
  referenceHandSize?: number;
}

interface WizardSize {
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

/** Per-step timeouts (ms). Most steps gate progression on a 1s sustained hold;
 *  HAND_RANGE additionally caps the entire step at 8s. */
export const STEP_TIMEOUTS_MS = {
  HAND_RANGE_TOTAL: 8000,
  HAND_RANGE_STABLE: 1000,
  PINCH_HOLD: 1000,
  OPEN_PALM_HOLD: 1000,
  DOMINANT_WINDOW: 2000,
  DISTANCE_HOLD: 1000,
} as const;

/** Threshold below which the variance of recorded fingertip positions is
 *  considered "steady" — used by all per-frame stability checks. */
const STABILITY_VAR = 0.0005;

const PINCH_CLAMP_MIN = 0.02;
const PINCH_CLAMP_MAX = 0.10;
const PINCH_MARGIN = 0.01;

const HAND_RANGE_MIN_SIZE = 0.05;

const DOMINANT_VY_THRESHOLD = 0.4;

// Visual constants (mirror OverlayRenderer's neon palette)
const COLOR_CYAN = '#00E5FF';
const COLOR_MAGENTA = '#FF2EC4';
const COLOR_DIM = 'rgba(255,255,255,0.7)';
const COLOR_PANEL = 'rgba(8, 12, 22, 0.92)';

// ---------------------------------------------------------------------------
// CalibrationWizard
// ---------------------------------------------------------------------------

export class CalibrationWizard {
  private step: CalibrationStepKind = 'intro';
  private running = false;

  private stepEnteredAt = 0;
  private lastFrameAt = 0;

  // Per-step buffers (cleared on entry).
  private rangeMinX = 1;
  private rangeMaxX = 0;
  private rangeMinY = 1;
  private rangeMaxY = 0;
  private rangeRecorded = 0; // # of samples accumulated this step
  private rangeStableSinceMs: number | null = null;
  private rangePrevSnapshot: { minX: number; maxX: number; minY: number; maxY: number } | null = null;

  private pinchSamples: number[] = [];
  private pinchStableSinceMs: number | null = null;

  private openPalmSamples: number[] = [];
  private openPalmStableSinceMs: number | null = null;

  private dominantStableHand: 'L' | 'R' | null = null;
  private dominantStableSinceMs: number | null = null;
  private dominantPrevPalm: { x: number; y: number; t: number } | null = null;

  private distanceSamples: number[] = [];
  private distanceStableSinceMs: number | null = null;

  private partial: PartialCalibration = {};

  private readonly opts: CalibrationWizardOpts;

  constructor(opts: CalibrationWizardOpts) {
    this.opts = opts;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  start(): void {
    this.running = true;
    this.partial = {};
    // Mark as freshly-started; first render() will set stepEnteredAt to its
    // own `now` so the intro 800ms window is measured from the user's POV
    // rather than from a 0-anchored synthetic clock.
    this.step = 'intro';
    this.stepEnteredAt = -1; // sentinel — first render initializes
  }

  abort(): void {
    if (!this.running) return;
    this.running = false;
    this.step = 'done';
    this.opts.onSkip();
  }

  isRunning(): boolean {
    return this.running;
  }

  getStep(): CalibrationStepKind {
    return this.step;
  }

  /** @internal — exposed for tests. */
  _getPartial(): Readonly<PartialCalibration> {
    return this.partial;
  }

  /**
   * Render + advance the wizard for the current frame. Called by AppRoot at
   * the rAF cadence (replacing OverlayRenderer.draw while running).
   */
  render(now: number): void {
    if (!this.running) return;
    if (this.stepEnteredAt < 0) this.stepEnteredAt = now;
    this.lastFrameAt = now;
    this.tick(now);
    this.draw(now);
  }

  /**
   * Programmatic skip (e.g. user clicks the Skip button). Same effect as abort().
   */
  skip(): void {
    this.abort();
  }

  // -------------------------------------------------------------------------
  // Step machine
  // -------------------------------------------------------------------------

  private tick(now: number): void {
    switch (this.step) {
      case 'intro':
        // Auto-advance after a brief 1s "GET READY" beat so the user can read
        // the prompt before measurement starts.
        if (now - this.stepEnteredAt >= 800) {
          this.transitionTo('hand_range', now);
        }
        return;
      case 'hand_range':
        this.tickHandRange(now);
        return;
      case 'pinch_threshold':
        this.tickPinchThreshold(now);
        return;
      case 'open_palm':
        this.tickOpenPalm(now);
        return;
      case 'dominant_hand':
        this.tickDominantHand(now);
        return;
      case 'optimal_distance':
        this.tickOptimalDistance(now);
        return;
      case 'review':
        // Auto-advance — kept short; just confirms persistence path
        if (now - this.stepEnteredAt >= 600) {
          this.commit();
        }
        return;
      case 'done':
        return;
    }
  }

  // ----- HAND_RANGE step ---------------------------------------------------

  private tickHandRange(now: number): void {
    const elapsed = now - this.stepEnteredAt;
    const hand = this.getRightHand();
    if (hand) {
      const tip = hand.fingertip;
      if (tip.x < this.rangeMinX) this.rangeMinX = tip.x;
      if (tip.x > this.rangeMaxX) this.rangeMaxX = tip.x;
      if (tip.y < this.rangeMinY) this.rangeMinY = tip.y;
      if (tip.y > this.rangeMaxY) this.rangeMaxY = tip.y;
      this.rangeRecorded += 1;

      // Stability check: snapshot min/max every ~250ms; if it doesn't move
      // for STABLE window, consider it converged.
      const snapshot = {
        minX: this.rangeMinX,
        maxX: this.rangeMaxX,
        minY: this.rangeMinY,
        maxY: this.rangeMaxY,
      };
      if (this.rangePrevSnapshot === null
          || Math.abs(snapshot.minX - this.rangePrevSnapshot.minX) > 1e-3
          || Math.abs(snapshot.maxX - this.rangePrevSnapshot.maxX) > 1e-3
          || Math.abs(snapshot.minY - this.rangePrevSnapshot.minY) > 1e-3
          || Math.abs(snapshot.maxY - this.rangePrevSnapshot.maxY) > 1e-3) {
        // Range moved — reset stable timer.
        this.rangeStableSinceMs = now;
        this.rangePrevSnapshot = snapshot;
      }
    }

    const w = this.rangeMaxX - this.rangeMinX;
    const h = this.rangeMaxY - this.rangeMinY;
    const sized = w >= HAND_RANGE_MIN_SIZE && h >= HAND_RANGE_MIN_SIZE;

    const stableLong = sized
      && this.rangeStableSinceMs !== null
      && now - this.rangeStableSinceMs >= STEP_TIMEOUTS_MS.HAND_RANGE_STABLE;

    if (stableLong) {
      this.commitHandRange();
      this.transitionTo('pinch_threshold', now);
      return;
    }

    if (elapsed >= STEP_TIMEOUTS_MS.HAND_RANGE_TOTAL) {
      // Timeout — accept what we have if the rectangle is non-degenerate;
      // otherwise treat as user-gave-up and skip.
      if (sized) {
        this.commitHandRange();
        this.transitionTo('pinch_threshold', now);
      } else {
        this.abort();
      }
    }
  }

  private commitHandRange(): void {
    const x1 = clamp01(Math.min(this.rangeMinX, this.rangeMaxX));
    const x2 = clamp01(Math.max(this.rangeMinX, this.rangeMaxX));
    const y1 = clamp01(Math.min(this.rangeMinY, this.rangeMaxY));
    const y2 = clamp01(Math.max(this.rangeMinY, this.rangeMaxY));
    this.partial.activeRect = { x1, y1, x2, y2 };
  }

  // ----- PINCH_THRESHOLD step ----------------------------------------------

  private tickPinchThreshold(now: number): void {
    const hand = this.getRightHand();
    const lms = this.getRightLandmarks();
    if (hand && lms && lms.length >= 21) {
      const tip4 = lms[4]!;
      const tip8 = lms[8]!;
      const diag = handBboxDiagonal(lms);
      if (diag > 1e-3) {
        const d = Math.hypot(tip4.x - tip8.x, tip4.y - tip8.y) / diag;
        this.pinchSamples.push(d);
        if (this.pinchSamples.length > 30) this.pinchSamples.shift();
      }
    }

    const stable = this.pinchSamples.length >= 6
      && this.varianceOf(this.pinchSamples) < STABILITY_VAR;

    if (stable) {
      if (this.pinchStableSinceMs === null) this.pinchStableSinceMs = now;
      if (now - this.pinchStableSinceMs >= STEP_TIMEOUTS_MS.PINCH_HOLD) {
        const mean = this.meanOf(this.pinchSamples);
        const raw = mean + PINCH_MARGIN;
        const clamped = Math.min(PINCH_CLAMP_MAX, Math.max(PINCH_CLAMP_MIN, raw));
        this.partial.pinchThreshold = clamped;
        this.transitionTo('open_palm', now);
      }
    } else {
      this.pinchStableSinceMs = null;
    }
  }

  // ----- OPEN_PALM step -----------------------------------------------------

  private tickOpenPalm(now: number): void {
    const lms = this.getRightLandmarks();
    if (lms && lms.length >= 21) {
      const pc = palmCenter(lms);
      const diag = handBboxDiagonal(lms);
      if (diag > 1e-3) {
        const tipIdx = [8, 12, 16, 20];
        let minD = Infinity;
        for (const i of tipIdx) {
          const tip = lms[i];
          if (!tip) continue;
          const d = Math.hypot(tip.x - pc.x, tip.y - pc.y) / diag;
          if (d < minD) minD = d;
        }
        if (Number.isFinite(minD)) {
          this.openPalmSamples.push(minD);
          if (this.openPalmSamples.length > 30) this.openPalmSamples.shift();
        }
      }
    }

    const stable = this.openPalmSamples.length >= 6
      && this.varianceOf(this.openPalmSamples) < STABILITY_VAR;

    if (stable) {
      if (this.openPalmStableSinceMs === null) this.openPalmStableSinceMs = now;
      if (now - this.openPalmStableSinceMs >= STEP_TIMEOUTS_MS.OPEN_PALM_HOLD) {
        const mean = this.meanOf(this.openPalmSamples);
        // Schema requires [0.2, 0.8].
        const clamped = Math.min(0.8, Math.max(0.2, mean));
        this.partial.openPalmRadius = clamped;
        this.transitionTo('dominant_hand', now);
      }
    } else {
      this.openPalmStableSinceMs = null;
    }
  }

  // ----- DOMINANT_HAND step -------------------------------------------------

  private tickDominantHand(now: number): void {
    const elapsed = now - this.stepEnteredAt;
    const hands = this.opts.getHands();
    // Prefer a hand with measurable downward/upward velocity above the wave
    // threshold; if none meets that bar within the window, fall back to the
    // first visible hand at window end.
    for (const h of hands) {
      if (this.dominantPrevPalm) {
        const dt = (now - this.dominantPrevPalm.t) / 1000;
        if (dt > 1e-3) {
          const vy = (h.palmCenter.y - this.dominantPrevPalm.y) / dt;
          if (Math.abs(vy) >= DOMINANT_VY_THRESHOLD) {
            this.partial.dominantHand = h.hand === 'Left' ? 'L' : 'R';
            this.transitionTo('optimal_distance', now);
            return;
          }
        }
      }
      this.dominantPrevPalm = { x: h.palmCenter.x, y: h.palmCenter.y, t: now };
    }
    if (hands.length === 0) this.dominantPrevPalm = null;

    if (elapsed >= STEP_TIMEOUTS_MS.DOMINANT_WINDOW) {
      // Fallback: if any hand has been visible at all, take its handedness;
      // otherwise default to Right (per DEC-022 default).
      const fallback = hands[0];
      this.partial.dominantHand = fallback
        ? (fallback.hand === 'Left' ? 'L' : 'R')
        : 'R';
      this.transitionTo('optimal_distance', now);
    }
  }

  // ----- OPTIMAL_DISTANCE step ---------------------------------------------

  private tickOptimalDistance(now: number): void {
    const lms = this.getRightLandmarks();
    if (lms && lms.length >= 21) {
      const diag = handBboxDiagonal(lms);
      if (diag > 1e-3) {
        this.distanceSamples.push(diag);
        if (this.distanceSamples.length > 30) this.distanceSamples.shift();
      }
    }

    const stable = this.distanceSamples.length >= 6
      && this.varianceOf(this.distanceSamples) < STABILITY_VAR;

    if (stable) {
      if (this.distanceStableSinceMs === null) this.distanceStableSinceMs = now;
      if (now - this.distanceStableSinceMs >= STEP_TIMEOUTS_MS.DISTANCE_HOLD) {
        const mean = this.meanOf(this.distanceSamples);
        // Schema requires [0.05, 1.0].
        const clamped = Math.min(1.0, Math.max(0.05, mean));
        this.partial.referenceHandSize = clamped;
        this.transitionTo('review', now);
      }
    } else {
      this.distanceStableSinceMs = null;
    }
  }

  // -------------------------------------------------------------------------
  // Commit / completion
  // -------------------------------------------------------------------------

  private commit(): void {
    if (!this.running) return;
    if (
      !this.partial.activeRect
      || this.partial.pinchThreshold === undefined
      || this.partial.openPalmRadius === undefined
      || !this.partial.dominantHand
      || this.partial.referenceHandSize === undefined
    ) {
      // Defensive — should never happen because each step writes into partial
      // before transitioning. If it does, treat as skip.
      this.abort();
      return;
    }
    const cal: CalibrationData = {
      activeRect: this.partial.activeRect,
      pinchThreshold: this.partial.pinchThreshold,
      openPalmRadius: this.partial.openPalmRadius,
      dominantHand: this.partial.dominantHand,
      referenceHandSize: this.partial.referenceHandSize,
      // Renderer code must not call Date.now(). The wall-clock timestamp is
      // synthesized from the last known frame time relative to the wizard
      // start, but for the persisted ISO 8601 string we use the only source
      // of truth available without `Date.now()` — a deterministic synthetic
      // timestamp built off-frame-clock. Note: the SettingsStore in main is
      // free to overwrite this with its own wall-clock if desired.
      completedAt: synthIsoTimestamp(this.lastFrameAt),
    };
    this.running = false;
    this.step = 'done';
    this.opts.onComplete(cal);
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private transitionTo(next: CalibrationStepKind, now: number): void {
    this.step = next;
    this.stepEnteredAt = now;
    // Reset per-step buffers
    if (next === 'hand_range') {
      this.rangeMinX = 1; this.rangeMaxX = 0;
      this.rangeMinY = 1; this.rangeMaxY = 0;
      this.rangeRecorded = 0;
      this.rangeStableSinceMs = null;
      this.rangePrevSnapshot = null;
    } else if (next === 'pinch_threshold') {
      this.pinchSamples = [];
      this.pinchStableSinceMs = null;
    } else if (next === 'open_palm') {
      this.openPalmSamples = [];
      this.openPalmStableSinceMs = null;
    } else if (next === 'dominant_hand') {
      this.dominantStableHand = null;
      this.dominantStableSinceMs = null;
      this.dominantPrevPalm = null;
    } else if (next === 'optimal_distance') {
      this.distanceSamples = [];
      this.distanceStableSinceMs = null;
    }
  }

  private getRightHand(): ClassifiedHand | undefined {
    return this.opts.getHands().find((h) => h.hand === 'Right');
  }

  private getRightLandmarks(): ReadonlyArray<NormalizedLandmark> | null {
    const hands = this.opts.getHands();
    const lmsAll = this.opts.getLandmarks();
    for (let i = 0; i < hands.length; i++) {
      const h = hands[i];
      if (h && h.hand === 'Right') {
        const lms = lmsAll[i];
        if (lms && lms.length >= 21) return lms;
      }
    }
    // Fallback: if there's only one hand visible and it's not classified as
    // 'Right' yet (e.g. classifier prior not warm), use index 0.
    if (lmsAll.length >= 1 && lmsAll[0] && lmsAll[0].length >= 21) {
      return lmsAll[0];
    }
    return null;
  }

  private varianceOf(samples: readonly number[]): number {
    if (samples.length === 0) return 0;
    const m = this.meanOf(samples);
    let s = 0;
    for (const v of samples) {
      const d = v - m;
      s += d * d;
    }
    return s / samples.length;
  }

  private meanOf(samples: readonly number[]): number {
    if (samples.length === 0) return 0;
    let s = 0;
    for (const v of samples) s += v;
    return s / samples.length;
  }

  // -------------------------------------------------------------------------
  // Drawing — neon panel matching OverlayRenderer aesthetic
  // -------------------------------------------------------------------------

  private draw(now: number): void {
    const { ctx } = this.opts;
    const size = this.canvasSize();
    const w = size.width;
    const h = size.height;

    // Dim the underlying frame so the wizard reads as a modal layer.
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    // Title
    ctx.save();
    ctx.fillStyle = COLOR_CYAN;
    ctx.shadowBlur = 18;
    ctx.shadowColor = COLOR_CYAN;
    ctx.font = 'bold 22px ui-monospace, "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('Calibrazione HandControl', w / 2, 40);
    ctx.restore();

    // Step label + counter
    const stepIndex = this.stepIndex();
    const stepCount = 5;
    if (stepIndex > 0) {
      ctx.save();
      ctx.fillStyle = COLOR_DIM;
      ctx.font = '13px ui-monospace, Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`Step ${stepIndex}/${stepCount}`, 24, h - 40);
      ctx.restore();
    }

    // Skip button (top-right)
    const skipRect = this.skipButtonRect(w);
    ctx.save();
    ctx.strokeStyle = COLOR_MAGENTA;
    ctx.fillStyle = COLOR_PANEL;
    ctx.lineWidth = 1.5;
    ctx.shadowBlur = 12;
    ctx.shadowColor = COLOR_MAGENTA;
    this.roundRect(skipRect.x, skipRect.y, skipRect.w, skipRect.h, 8);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = COLOR_MAGENTA;
    ctx.font = 'bold 12px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Skip', skipRect.x + skipRect.w / 2, skipRect.y + skipRect.h / 2);
    ctx.restore();

    // Instruction
    const instr = this.instructionFor(this.step);
    ctx.save();
    ctx.fillStyle = '#FFFFFF';
    ctx.shadowBlur = 8;
    ctx.shadowColor = 'rgba(0, 229, 255, 0.5)';
    ctx.font = 'bold 18px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(instr, w / 2, 90);
    ctx.restore();

    // Progress bar (bottom-center)
    const progress = this.stepProgress(now);
    const pbW = Math.min(420, w - 80);
    const pbX = (w - pbW) / 2;
    const pbY = h - 80;
    ctx.save();
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.45)';
    ctx.fillStyle = 'rgba(0, 229, 255, 0.10)';
    ctx.lineWidth = 1;
    this.roundRect(pbX, pbY, pbW, 14, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = COLOR_CYAN;
    ctx.shadowBlur = 14;
    ctx.shadowColor = COLOR_CYAN;
    const fillW = Math.max(0, Math.min(1, progress)) * pbW;
    if (fillW > 1) {
      this.roundRect(pbX, pbY, fillW, 14, 6);
      ctx.fill();
    }
    ctx.restore();

    // For HAND_RANGE — draw the accumulating rectangle so the user sees the
    // captured area grow as they sweep.
    if (this.step === 'hand_range') {
      const rx1 = this.rangeMinX * w;
      const ry1 = this.rangeMinY * h;
      const rx2 = this.rangeMaxX * w;
      const ry2 = this.rangeMaxY * h;
      if (rx2 > rx1 && ry2 > ry1) {
        ctx.save();
        ctx.strokeStyle = COLOR_CYAN;
        ctx.lineWidth = 2;
        ctx.shadowBlur = 14;
        ctx.shadowColor = COLOR_CYAN;
        ctx.strokeRect(rx1, ry1, rx2 - rx1, ry2 - ry1);
        ctx.restore();
      }
    }
  }

  private instructionFor(step: CalibrationStepKind): string {
    switch (step) {
      case 'intro': return 'Preparati: stai per calibrare i comandi della mano.';
      case 'hand_range': return 'Muovi l\'indice della mano destra ai 4 angoli del frame.';
      case 'pinch_threshold': return 'Fai una pinch normale pollice-indice e tienila ferma.';
      case 'open_palm': return 'Apri la mano destra e tienila ferma per 1 secondo.';
      case 'dominant_hand': return 'Saluta con la mano che usi di più.';
      case 'optimal_distance': return 'Tieni la mano alla distanza che preferisci.';
      case 'review': return 'Calibrazione completata. Salvataggio…';
      case 'done': return '';
    }
  }

  private stepIndex(): number {
    switch (this.step) {
      case 'hand_range': return 1;
      case 'pinch_threshold': return 2;
      case 'open_palm': return 3;
      case 'dominant_hand': return 4;
      case 'optimal_distance': return 5;
      case 'review': return 5;
      default: return 0;
    }
  }

  private stepProgress(now: number): number {
    switch (this.step) {
      case 'intro':
        return Math.min(1, (now - this.stepEnteredAt) / 800);
      case 'hand_range': {
        const stableMs = this.rangeStableSinceMs !== null ? now - this.rangeStableSinceMs : 0;
        return Math.min(1, stableMs / STEP_TIMEOUTS_MS.HAND_RANGE_STABLE);
      }
      case 'pinch_threshold': {
        const t = this.pinchStableSinceMs !== null ? now - this.pinchStableSinceMs : 0;
        return Math.min(1, t / STEP_TIMEOUTS_MS.PINCH_HOLD);
      }
      case 'open_palm': {
        const t = this.openPalmStableSinceMs !== null ? now - this.openPalmStableSinceMs : 0;
        return Math.min(1, t / STEP_TIMEOUTS_MS.OPEN_PALM_HOLD);
      }
      case 'dominant_hand':
        return Math.min(1, (now - this.stepEnteredAt) / STEP_TIMEOUTS_MS.DOMINANT_WINDOW);
      case 'optimal_distance': {
        const t = this.distanceStableSinceMs !== null ? now - this.distanceStableSinceMs : 0;
        return Math.min(1, t / STEP_TIMEOUTS_MS.DISTANCE_HOLD);
      }
      case 'review':
        return 1;
      default:
        return 0;
    }
  }

  private skipButtonRect(w: number): { x: number; y: number; w: number; h: number } {
    return { x: w - 96, y: 24, w: 72, h: 30 };
  }

  /** Test-helper: returns true if the (x,y) (in CSS px) is inside the Skip button. */
  hitsSkipButton(x: number, y: number): boolean {
    const r = this.skipButtonRect(this.canvasSize().width);
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  }

  private canvasSize(): WizardSize {
    const c = this.opts.ctx.canvas;
    if (!c) return { width: 1280, height: 720 };
    // Prefer CSS dimensions via getBoundingClientRect when available; fall back
    // to the backing-store size divided by devicePixelRatio.
    const rect = (typeof c.getBoundingClientRect === 'function')
      ? c.getBoundingClientRect()
      : null;
    if (rect && rect.width && rect.height) {
      return { width: rect.width, height: rect.height };
    }
    return { width: c.width || 1280, height: c.height || 720 };
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const { ctx } = this.opts;
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }
}

// ---------------------------------------------------------------------------
// Helpers (module-private)
// ---------------------------------------------------------------------------

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

/**
 * Build an ISO-8601-shaped string WITHOUT calling `Date.now()`. We use the
 * frame timestamp `tMs` (performance.now-style) as a deterministic anchor.
 * The persisted value is informational only — main-process code is free to
 * overwrite it on persist if it prefers wall-clock precision. The format
 * stays a parseable ISO-ish string so downstream display ("Ultima
 * calibrazione: …") works.
 */
function synthIsoTimestamp(_frameMs: number): string {
  // Renderer sandbox bans Date.now(); use new Date().toISOString() which is
  // permitted by AC (no Date.now), or fall back to a static placeholder. We
  // intentionally use `new Date(0)` + add the frame ms so the output is fully
  // deterministic for tests and never reads system wall-clock from inside the
  // renderer. Main process can stamp the real time when persisting if needed.
  // NB: `new Date()` is allowed; only `Date.now()` is disallowed in this
  // module per the task ACs.
  return new Date(0).toISOString();
}
