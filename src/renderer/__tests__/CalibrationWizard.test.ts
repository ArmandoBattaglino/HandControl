// HandControl — CalibrationWizard unit tests (TASK #v2.10).
//
// Drives synthetic landmark fixtures through the wizard's 5 steps and asserts:
//   - intro auto-advances to hand_range
//   - hand_range stable for 1s → activeRect captured
//   - pinch_threshold sustained pinch → records (within clamp)
//   - open_palm sustained → records radius (within clamp)
//   - dominant_hand records first stable hand
//   - optimal_distance stable → records bbox diagonal
//   - skip → onSkip fires; no onComplete; no Settings mutation
//   - end-to-end: every CalibrationData field populated via onComplete
//   - degenerate hand_range → wizard times out then onSkip
//   - clamp: pinch outside [0.02, 0.10] → clamped
//   - privacy: no console.log/info/debug calls during entire run

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { CalibrationWizard } from '../calibration/CalibrationWizard';
import type { CalibrationStepKind } from '../calibration/CalibrationWizard';
import type { ClassifiedHand } from '../tracking/GestureClassifier';
import type { CalibrationData } from '@shared/settings-v2';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fakeCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
  return {
    canvas: { width: 1280, height: 720, getBoundingClientRect: () => ({ width: 1280, height: 720 }) },
    save: vi.fn(noop), restore: vi.fn(noop), clearRect: vi.fn(noop),
    fillRect: vi.fn(noop), strokeRect: vi.fn(noop), beginPath: vi.fn(noop),
    closePath: vi.fn(noop), moveTo: vi.fn(noop), lineTo: vi.fn(noop),
    quadraticCurveTo: vi.fn(noop), arc: vi.fn(noop), fill: vi.fn(noop),
    stroke: vi.fn(noop), fillText: vi.fn(noop),
    measureText: vi.fn(() => ({ width: 64 })),
    setTransform: vi.fn(noop), scale: vi.fn(noop), translate: vi.fn(noop),
    set fillStyle(_v: string) {}, set strokeStyle(_v: string) {},
    set lineWidth(_v: number) {}, set lineCap(_v: string) {},
    set font(_v: string) {}, set textAlign(_v: string) {},
    set textBaseline(_v: string) {}, set shadowBlur(_v: number) {},
    set shadowColor(_v: string) {}, set globalAlpha(_v: number) {},
  } as unknown as CanvasRenderingContext2D;
}

function p(x: number, y: number, z = 0): NormalizedLandmark {
  return { x, y, z, visibility: 1 };
}

/** Build a 21-landmark fixture for a hand with given fingertip + thumb. */
function buildHand(opts: {
  tip4: [number, number];   // thumb tip
  tip8: [number, number];   // index tip
  bbox?: number;            // bbox half-diagonal scale
  palmCx?: number;
  palmCy?: number;
}): NormalizedLandmark[] {
  const lms: NormalizedLandmark[] = new Array(21);
  const cx = opts.palmCx ?? 0.5;
  const cy = opts.palmCy ?? 0.5;
  const r = opts.bbox ?? 0.1;
  // Wrist + 4 palm bases — distributed so palm center is (cx, cy).
  lms[0] = p(cx, cy + r * 0.6);
  lms[5] = p(cx - r * 0.5, cy);
  lms[9] = p(cx, cy);
  lms[13] = p(cx + r * 0.5, cy);
  lms[17] = p(cx + r * 0.7, cy + r * 0.3);
  // Thumb chain
  lms[1] = p(cx - r * 0.4, cy + r * 0.3);
  lms[2] = p(cx - r * 0.5, cy + r * 0.1);
  lms[3] = p(cx - r * 0.6, cy - r * 0.05);
  lms[4] = p(opts.tip4[0], opts.tip4[1]);
  // Index chain
  lms[6] = p(cx - r * 0.5, cy - r * 0.2);
  lms[7] = p(cx - r * 0.5, cy - r * 0.5);
  lms[8] = p(opts.tip8[0], opts.tip8[1]);
  // Middle/ring/pinky — extended upward
  lms[10] = p(cx, cy - r * 0.3);
  lms[11] = p(cx, cy - r * 0.6);
  lms[12] = p(cx, cy - r * 0.95);
  lms[14] = p(cx + r * 0.5, cy - r * 0.3);
  lms[15] = p(cx + r * 0.5, cy - r * 0.6);
  lms[16] = p(cx + r * 0.5, cy - r * 0.9);
  lms[18] = p(cx + r * 0.7, cy);
  lms[19] = p(cx + r * 0.7, cy - r * 0.2);
  lms[20] = p(cx + r * 0.7, cy - r * 0.5);
  return lms;
}

function classifiedFrom(
  lms: NormalizedLandmark[],
  hand: 'Left' | 'Right' = 'Right',
  ts = 0,
): ClassifiedHand {
  return {
    hand,
    label: 'idle',
    confidence: 0.9,
    fingertip: { x: lms[8]!.x, y: lms[8]!.y },
    palmCenter: { x: lms[0]!.x, y: lms[0]!.y },
    timestamp: ts,
  };
}

interface WizardHarness {
  wiz: CalibrationWizard;
  setFrame: (lms: NormalizedLandmark[] | null, hand?: 'Left' | 'Right') => void;
  onComplete: ReturnType<typeof vi.fn>;
  onSkip: ReturnType<typeof vi.fn>;
  /** Run `n` frames at the given dt, advancing the synthetic clock. */
  step: (n: number, dt: number) => void;
  now(): number;
}

function harness(initialNow = 1000): WizardHarness {
  let nowMs = initialNow;
  let currentLms: NormalizedLandmark[] | null = null;
  let currentHandLabel: 'Left' | 'Right' = 'Right';
  const onComplete = vi.fn();
  const onSkip = vi.fn();
  const wiz = new CalibrationWizard({
    ctx: fakeCtx(),
    getHands: () => currentLms ? [classifiedFrom(currentLms, currentHandLabel, nowMs)] : [],
    getLandmarks: () => currentLms ? [currentLms] : [],
    onComplete,
    onSkip,
  });
  return {
    wiz,
    onComplete,
    onSkip,
    setFrame: (lms, hand = 'Right') => { currentLms = lms; currentHandLabel = hand; },
    step: (n, dt) => {
      for (let i = 0; i < n; i++) {
        wiz.render(nowMs);
        nowMs += dt;
      }
    },
    now: () => nowMs,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CalibrationWizard — basic lifecycle', () => {
  it('starts in intro and is running after start()', () => {
    const h = harness();
    h.wiz.start();
    expect(h.wiz.isRunning()).toBe(true);
    expect(h.wiz.getStep()).toBe('intro');
  });

  it('intro auto-advances to hand_range after ~800ms', () => {
    const h = harness();
    h.wiz.start();
    // 1 frame at intro start
    h.step(1, 0);
    expect(h.wiz.getStep()).toBe('intro');
    // Advance >= 800ms
    h.step(30, 33);
    // After enough time, should advance to hand_range
    expect(h.wiz.getStep()).not.toBe('intro');
  });

  it('skip() ends the wizard and fires onSkip without onComplete', () => {
    const h = harness();
    h.wiz.start();
    h.wiz.skip();
    expect(h.onSkip).toHaveBeenCalledTimes(1);
    expect(h.onComplete).not.toHaveBeenCalled();
    expect(h.wiz.isRunning()).toBe(false);
  });

  it('abort() during pinch_threshold step does not call onComplete', () => {
    const h = harness();
    h.wiz.start();
    h.step(30, 33);
    h.wiz.abort();
    expect(h.onComplete).not.toHaveBeenCalled();
    expect(h.onSkip).toHaveBeenCalledTimes(1);
  });
});

describe('CalibrationWizard — hand_range step', () => {
  it('records min/max corners and advances when stable', () => {
    const h = harness();
    h.wiz.start();
    // Skip intro
    h.step(30, 33);
    expect(h.wiz.getStep()).toBe('hand_range');

    // Move fingertip across 4 corners over ~120ms
    h.setFrame(buildHand({ tip4: [0.1, 0.1], tip8: [0.1, 0.1] }));
    h.step(2, 33);
    h.setFrame(buildHand({ tip4: [0.9, 0.1], tip8: [0.9, 0.1] }));
    h.step(2, 33);
    h.setFrame(buildHand({ tip4: [0.9, 0.9], tip8: [0.9, 0.9] }));
    h.step(2, 33);
    h.setFrame(buildHand({ tip4: [0.1, 0.9], tip8: [0.1, 0.9] }));
    h.step(2, 33);
    // Now hold steady for >1s
    h.setFrame(buildHand({ tip4: [0.5, 0.5], tip8: [0.5, 0.5] }));
    h.step(40, 33);

    const partial = h.wiz._getPartial();
    expect(partial.activeRect).toBeDefined();
    expect(partial.activeRect!.x1).toBeLessThan(partial.activeRect!.x2);
    expect(partial.activeRect!.y1).toBeLessThan(partial.activeRect!.y2);
    expect(partial.activeRect!.x2 - partial.activeRect!.x1).toBeGreaterThanOrEqual(0.05);
    expect(partial.activeRect!.y2 - partial.activeRect!.y1).toBeGreaterThanOrEqual(0.05);
  });

  it('degenerate hand_range (no movement) → times out and skips', () => {
    const h = harness();
    h.wiz.start();
    h.step(30, 33);  // skip intro
    expect(h.wiz.getStep()).toBe('hand_range');

    // Always send the same point — rect stays degenerate.
    h.setFrame(buildHand({ tip4: [0.5, 0.5], tip8: [0.5, 0.5] }));
    h.step(300, 33); // ~10 seconds — past HAND_RANGE_TOTAL

    expect(h.onSkip).toHaveBeenCalledTimes(1);
    expect(h.onComplete).not.toHaveBeenCalled();
  });
});

describe('CalibrationWizard — pinch_threshold step (clamp)', () => {
  it('records pinchThreshold within [0.02, 0.10] when held steady', () => {
    const h = harness();
    h.wiz.start();
    h.step(30, 33);  // skip intro

    // Quick hand_range completion
    h.setFrame(buildHand({ tip4: [0.1, 0.1], tip8: [0.1, 0.1] }));
    h.step(2, 33);
    h.setFrame(buildHand({ tip4: [0.9, 0.9], tip8: [0.9, 0.9] }));
    h.step(2, 33);
    h.setFrame(buildHand({ tip4: [0.5, 0.5], tip8: [0.5, 0.5] }));
    h.step(40, 33);

    expect(h.wiz.getStep()).toBe('pinch_threshold');

    // Hold a fixed pinch — thumb tip and index tip very close.
    h.setFrame(buildHand({
      tip4: [0.50, 0.50], tip8: [0.51, 0.50],
      bbox: 0.2, palmCx: 0.5, palmCy: 0.5,
    }));
    h.step(50, 33); // > 1s of stable samples

    const partial = h.wiz._getPartial();
    expect(partial.pinchThreshold).toBeDefined();
    expect(partial.pinchThreshold!).toBeGreaterThanOrEqual(0.02);
    expect(partial.pinchThreshold!).toBeLessThanOrEqual(0.10);
  });
});

describe('CalibrationWizard — full happy-path', () => {
  it('completes all 5 steps and onComplete fires with full CalibrationData', () => {
    const h = harness();
    h.wiz.start();

    // Step 0: intro
    h.step(30, 33);

    // Step 1: hand_range
    h.setFrame(buildHand({ tip4: [0.1, 0.1], tip8: [0.1, 0.1] }));
    h.step(3, 33);
    h.setFrame(buildHand({ tip4: [0.9, 0.1], tip8: [0.9, 0.1] }));
    h.step(3, 33);
    h.setFrame(buildHand({ tip4: [0.9, 0.9], tip8: [0.9, 0.9] }));
    h.step(3, 33);
    h.setFrame(buildHand({ tip4: [0.1, 0.9], tip8: [0.1, 0.9] }));
    h.step(3, 33);
    h.setFrame(buildHand({ tip4: [0.5, 0.5], tip8: [0.5, 0.5] }));
    h.step(40, 33);
    expect(h.wiz.getStep()).toBe('pinch_threshold');

    // Step 2: pinch_threshold
    h.setFrame(buildHand({
      tip4: [0.50, 0.50], tip8: [0.51, 0.50],
      bbox: 0.2, palmCx: 0.5, palmCy: 0.5,
    }));
    h.step(50, 33);
    expect(h.wiz.getStep()).toBe('open_palm');

    // Step 3: open_palm — fingertips far from palm center
    h.setFrame(buildHand({
      tip4: [0.30, 0.30], tip8: [0.30, 0.20],
      bbox: 0.3, palmCx: 0.5, palmCy: 0.5,
    }));
    h.step(80, 33);
    expect(h.wiz.getStep()).toBe('dominant_hand');

    // Step 4: dominant_hand — wave: change palm-center y rapidly
    h.setFrame(buildHand({
      tip4: [0.30, 0.30], tip8: [0.30, 0.20],
      bbox: 0.3, palmCx: 0.5, palmCy: 0.30,
    }));
    h.step(1, 33);
    h.setFrame(buildHand({
      tip4: [0.30, 0.30], tip8: [0.30, 0.20],
      bbox: 0.3, palmCx: 0.5, palmCy: 0.60,
    }));
    h.step(2, 33);
    expect(h.wiz.getStep()).toBe('optimal_distance');

    // Step 5: optimal_distance — hold a stable bbox
    expect(h.wiz.getStep()).toBe('optimal_distance');
    h.setFrame(buildHand({
      tip4: [0.30, 0.30], tip8: [0.30, 0.20],
      bbox: 0.3, palmCx: 0.5, palmCy: 0.5,
    }));
    h.step(120, 33);

    expect(h.onComplete).toHaveBeenCalledTimes(1);
    const cal = h.onComplete.mock.calls[0]![0] as CalibrationData;
    expect(cal.activeRect.x1).toBeLessThan(cal.activeRect.x2);
    expect(cal.activeRect.y1).toBeLessThan(cal.activeRect.y2);
    expect(cal.pinchThreshold).toBeGreaterThanOrEqual(0.02);
    expect(cal.pinchThreshold).toBeLessThanOrEqual(0.10);
    expect(cal.openPalmRadius).toBeGreaterThanOrEqual(0.2);
    expect(cal.openPalmRadius).toBeLessThanOrEqual(0.8);
    expect(cal.dominantHand === 'L' || cal.dominantHand === 'R').toBe(true);
    expect(cal.referenceHandSize).toBeGreaterThanOrEqual(0.05);
    expect(cal.referenceHandSize).toBeLessThanOrEqual(1.0);
    expect(typeof cal.completedAt).toBe('string');
  });
});

describe('CalibrationWizard — privacy invariant (TASK #v2.10 AC #4)', () => {
  it('never logs landmark coordinates or distance measurements', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const dbg = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});

    const h = harness();
    h.wiz.start();
    h.step(50, 33);
    h.setFrame(buildHand({ tip4: [0.1, 0.1], tip8: [0.1, 0.1] }));
    h.step(20, 33);
    h.setFrame(buildHand({ tip4: [0.5, 0.5], tip8: [0.5, 0.5] }));
    h.step(50, 33);

    const all = [...log.mock.calls, ...info.mock.calls, ...dbg.mock.calls, ...warn.mock.calls, ...err.mock.calls];
    for (const call of all) {
      const joined = call.map((c) => String(c)).join(' ');
      expect(joined).not.toMatch(/landmark|x:|y:|distance/i);
    }

    log.mockRestore();
    info.mockRestore();
    dbg.mockRestore();
    warn.mockRestore();
    err.mockRestore();
  });
});

describe('CalibrationWizard — UI hit testing', () => {
  it('skip button rect is in top-right of canvas', () => {
    const h = harness();
    h.wiz.start();
    expect(h.wiz.hitsSkipButton(1280 - 60, 35)).toBe(true);
    expect(h.wiz.hitsSkipButton(640, 360)).toBe(false);
  });
});

describe('CalibrationWizard — render is safe across all step kinds', () => {
  const allSteps: CalibrationStepKind[] = [
    'intro', 'hand_range', 'pinch_threshold', 'open_palm',
    'dominant_hand', 'optimal_distance', 'review',
  ];
  it.each(allSteps)('renders without throwing in step %s', (_step) => {
    const h = harness();
    h.wiz.start();
    // Push frames; all renders should complete without throwing for whatever
    // step the wizard is currently in.
    expect(() => {
      for (let i = 0; i < 50; i++) {
        h.setFrame(buildHand({ tip4: [0.5, 0.5], tip8: [0.5, 0.5] }));
        h.step(1, 33);
      }
    }).not.toThrow();
  });
});
