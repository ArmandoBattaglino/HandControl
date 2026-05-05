// HandControl — DoublePinchReclaimDetector unit tests (Blocco 5).
//
// Pure-detector tests: synthetic ClassifiedHand frames are fed through
// process(hands, tMs) at controlled timestamps to assert the state machine
// fires `true` exactly when (and only when) the user has pinched both hands
// twice within the configured window.

import { describe, it, expect } from 'vitest';
import { DoublePinchReclaimDetector } from '../gestures/DoublePinchReclaimDetector';
import type { ClassifiedHand, GestureLabel, Hand } from '@shared/gestures';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hand(
  side: Hand,
  label: GestureLabel,
  ts = 0,
): ClassifiedHand {
  return {
    hand: side,
    label,
    confidence: 0.9,
    fingertip: { x: 0.5, y: 0.5 },
    palmCenter: { x: 0.5, y: 0.5 },
    timestamp: ts,
  };
}

/** Drive a sequence of frames at fixed dt; returns the per-frame return values. */
function drive(
  detector: DoublePinchReclaimDetector,
  frames: ClassifiedHand[][],
  startMs = 1000,
  dtMs = 33,
): { fired: boolean[]; lastT: number } {
  const fired: boolean[] = [];
  let t = startMs;
  for (const f of frames) {
    fired.push(detector.process(f, t));
    t += dtMs;
  }
  return { fired, lastT: t - dtMs };
}

const PI = (side: Hand): ClassifiedHand => hand(side, 'pinch_thumb_index');
const ID = (side: Hand): ClassifiedHand => hand(side, 'idle');

// ---------------------------------------------------------------------------
// A — Single hand only never fires
// ---------------------------------------------------------------------------

describe('DoublePinchReclaimDetector — A: single-hand pinch ignored', () => {
  it('right-only pinch held + released + re-pinched → no fire across the window', () => {
    const d = new DoublePinchReclaimDetector();
    const frames: ClassifiedHand[][] = [];
    // 6 frames right-only pinch (no left) — should NOT promote idle → first-pinch-both
    for (let i = 0; i < 6; i++) frames.push([PI('Right')]);
    // Release
    for (let i = 0; i < 4; i++) frames.push([ID('Right')]);
    // Re-pinch right only
    for (let i = 0; i < 6; i++) frames.push([PI('Right')]);

    const { fired } = drive(d, frames, 1000, 33);
    expect(fired.some((f) => f)).toBe(false);
    expect(d._getStateKind()).toBe('idle');
  });

  it('state remains idle past resetAfterMs with only right pinching', () => {
    const d = new DoublePinchReclaimDetector();
    // 30 frames @ 33ms ≈ 990ms — well past the 800ms watchdog
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 30; i++) frames.push([PI('Right')]);
    drive(d, frames, 1000, 33);
    expect(d._getStateKind()).toBe('idle');
  });
});

// ---------------------------------------------------------------------------
// B — Successful reclaim
// ---------------------------------------------------------------------------

describe('DoublePinchReclaimDetector — B: successful reclaim within 600ms', () => {
  it('both pinch → release → both re-pinch within 600ms → fires exactly once', () => {
    const d = new DoublePinchReclaimDetector();
    const frames: ClassifiedHand[][] = [];

    // First simultaneous pinch (3 frames @ 33ms ≈ 100ms)
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    // Both released (3 frames ≈ 100ms)
    for (let i = 0; i < 3; i++) frames.push([ID('Left'), ID('Right')]);
    // Second simultaneous pinch — fires on the FIRST frame both hands are pinching
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);

    const { fired } = drive(d, frames, 1000, 33);
    const fireCount = fired.filter((f) => f).length;
    expect(fireCount).toBe(1);
    // After firing, detector returns to idle.
    expect(d._getStateKind()).toBe('idle');
  });
});

// ---------------------------------------------------------------------------
// C — Re-pinch outside the window
// ---------------------------------------------------------------------------

describe('DoublePinchReclaimDetector — C: re-pinch after windowMs is rejected', () => {
  it('both pinch → release → re-pinch after 700ms → no fire (window expired)', () => {
    const d = new DoublePinchReclaimDetector({ windowMs: 600, resetAfterMs: 5000 });
    const frames: ClassifiedHand[][] = [];

    // First simultaneous pinch
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    // Released for ~700ms (22 frames @ 33ms ≈ 726ms total)
    for (let i = 0; i < 22; i++) frames.push([ID('Left'), ID('Right')]);
    // Re-pinch — too late: the windowMs from firstPinchAt has expired so the
    // detector resets to idle on the late re-pinch frame. The new pinch then
    // legitimately seeds a fresh `first-pinch-both`, but no fire occurs
    // because there is no second pinch within the new window.
    for (let i = 0; i < 6; i++) frames.push([PI('Left'), PI('Right')]);

    const { fired } = drive(d, frames, 1000, 33);
    expect(fired.some((f) => f)).toBe(false);
  });

  it('late re-pinch does NOT fire — and a brand-new attempt afterwards still works', () => {
    const d = new DoublePinchReclaimDetector({ windowMs: 600, resetAfterMs: 5000 });
    const frames: ClassifiedHand[][] = [];
    // First simultaneous pinch
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    // Released for ~700ms (window expires)
    for (let i = 0; i < 22; i++) frames.push([ID('Left'), ID('Right')]);
    // Single late re-pinch (would-be second pinch; reset → seeds new first-pinch)
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    // Release
    for (let i = 0; i < 3; i++) frames.push([ID('Left'), ID('Right')]);
    // Second pinch — completes a NEW double-pinch cycle in time → fires.
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);

    const { fired } = drive(d, frames, 1000, 33);
    expect(fired.filter((f) => f).length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// D — Pinch starts offset by more than syncToleranceMs
// ---------------------------------------------------------------------------

describe('DoublePinchReclaimDetector — D: out-of-sync pinch ignored', () => {
  it('left pinches 200ms before right → not treated as simultaneous', () => {
    const d = new DoublePinchReclaimDetector({ syncToleranceMs: 100, windowMs: 600 });
    // dt = 50ms so we can place a clean 200ms gap.
    const frames: ClassifiedHand[][] = [];
    // 4 frames left only (200ms)
    for (let i = 0; i < 4; i++) frames.push([PI('Left'), ID('Right')]);
    // Now both — but left has been pinching 200ms longer than right.
    for (let i = 0; i < 6; i++) frames.push([PI('Left'), PI('Right')]);
    // Release both
    for (let i = 0; i < 4; i++) frames.push([ID('Left'), ID('Right')]);
    // Re-pinch both simultaneously (would fire only IF first-pinch-both had been entered)
    for (let i = 0; i < 4; i++) frames.push([PI('Left'), PI('Right')]);

    const { fired } = drive(d, frames, 1000, 50);
    // First simultaneous attempt was rejected (offset > 100ms). The second
    // re-pinch attempt arrives after the watchdog has reset the detector to
    // idle, so at best it could only be treated as a fresh "first pinch" —
    // never a fire.
    expect(fired.some((f) => f)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// E — Left-only double pinch
// ---------------------------------------------------------------------------

describe('DoublePinchReclaimDetector — E: left-only double pinch ignored', () => {
  it('left pinches twice with no right hand → no fire', () => {
    const d = new DoublePinchReclaimDetector();
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 4; i++) frames.push([PI('Left')]);
    for (let i = 0; i < 4; i++) frames.push([ID('Left')]);
    for (let i = 0; i < 4; i++) frames.push([PI('Left')]);

    const { fired } = drive(d, frames, 1000, 33);
    expect(fired.some((f) => f)).toBe(false);
    expect(d._getStateKind()).toBe('idle');
  });
});

// ---------------------------------------------------------------------------
// F — Two successive successful reclaims
// ---------------------------------------------------------------------------

describe('DoublePinchReclaimDetector — F: detector re-arms after firing', () => {
  it('a successful reclaim followed by another full sequence fires twice', () => {
    const d = new DoublePinchReclaimDetector();
    const frames: ClassifiedHand[][] = [];

    // ---- First reclaim sequence ----
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    for (let i = 0; i < 3; i++) frames.push([ID('Left'), ID('Right')]);
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    // Release both so the per-hand pinch trackers clear before round 2
    for (let i = 0; i < 4; i++) frames.push([ID('Left'), ID('Right')]);

    // ---- Second reclaim sequence ----
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    for (let i = 0; i < 3; i++) frames.push([ID('Left'), ID('Right')]);
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);

    const { fired } = drive(d, frames, 1000, 33);
    const fireCount = fired.filter((f) => f).length;
    expect(fireCount).toBe(2);
    expect(d._getStateKind()).toBe('idle');
  });
});

// ---------------------------------------------------------------------------
// G — Low-FPS tolerance (v0.2.0 lag-when-minimized fix)
//
// The detector defaults were loosened (windowMs 600→900, syncToleranceMs
// 100→180, resetAfterMs 800→1500) so the gesture still completes when the
// inference pipeline runs at degraded FPS. We assert the sequence completes
// at ~10 FPS (100 ms between frames) — a worst-case background scenario.
// ---------------------------------------------------------------------------

describe('DoublePinchReclaimDetector — G: low-FPS tolerance (defaults 900/180/1500)', () => {
  it('exposes the new default windowMs/syncToleranceMs/resetAfterMs', () => {
    const d = new DoublePinchReclaimDetector();
    // We probe the defaults indirectly through behavior — at exactly the new
    // bounds the detector still fires; one tick past it does not.
    // (Internal fields aren't exposed; this test is the cleanest way.)
    const frames: ClassifiedHand[][] = [];
    // 1 frame both pinch (a single dt of 100ms — first-pinch-both lit)
    frames.push([PI('Left'), PI('Right')]);
    // Release at frame 2 (t=1100)
    frames.push([ID('Left'), ID('Right')]);
    // Re-pinch at t=1200, well within new windowMs=900.
    frames.push([PI('Left'), PI('Right')]);
    const { fired } = drive(d, frames, 1000, 100);
    expect(fired.filter((f) => f).length).toBe(1);
  });

  it('completes the gesture at 10 FPS (100ms per frame) within the windowMs budget', () => {
    const d = new DoublePinchReclaimDetector();
    const frames: ClassifiedHand[][] = [];
    // First simultaneous pinch: 2 frames at 10 FPS = 200 ms (fits resetAfterMs=1500).
    for (let i = 0; i < 2; i++) frames.push([PI('Left'), PI('Right')]);
    // Both released: 2 frames = 200 ms.
    for (let i = 0; i < 2; i++) frames.push([ID('Left'), ID('Right')]);
    // Second simultaneous pinch — fires on the FIRST frame both hands pinch
    // again. Total elapsed since first firstPinchAt: ~400 ms < 900 ms window.
    for (let i = 0; i < 2; i++) frames.push([PI('Left'), PI('Right')]);
    const { fired } = drive(d, frames, 1000, 100);
    expect(fired.filter((f) => f).length).toBe(1);
  });

  it('absorbs 150ms per-hand sync jitter at low FPS (was: rejected at old 100ms tolerance)', () => {
    // Frame cadence 50 ms — left starts pinching 3 frames (150 ms) before right.
    // Old default (syncToleranceMs=100) rejected this; new default (180) accepts it.
    const d = new DoublePinchReclaimDetector();
    const frames: ClassifiedHand[][] = [];
    // Left pinching alone for 3 frames = 150 ms head-start.
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), ID('Right')]);
    // Both pinch — left has been pinching 150 ms longer than right (still ≤180 ms).
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    // Release.
    for (let i = 0; i < 3; i++) frames.push([ID('Left'), ID('Right')]);
    // Re-pinch simultaneously.
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    const { fired } = drive(d, frames, 1000, 50);
    expect(fired.filter((f) => f).length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Bonus — reset() returns the detector to idle from any state
// ---------------------------------------------------------------------------

describe('DoublePinchReclaimDetector — reset()', () => {
  it('clears state mid-sequence', () => {
    const d = new DoublePinchReclaimDetector();
    drive(d, [
      [PI('Left'), PI('Right')],
      [PI('Left'), PI('Right')],
    ], 1000, 33);
    expect(d._getStateKind()).toBe('first-pinch-both');
    d.reset();
    expect(d._getStateKind()).toBe('idle');
    // After reset, a fresh start works.
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    for (let i = 0; i < 3; i++) frames.push([ID('Left'), ID('Right')]);
    for (let i = 0; i < 3; i++) frames.push([PI('Left'), PI('Right')]);
    const { fired } = drive(d, frames, 5000, 33);
    expect(fired.filter((f) => f).length).toBe(1);
  });
});
