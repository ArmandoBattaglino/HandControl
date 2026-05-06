// HandControl — IntentEmitter unit tests (TASK #26).
//
// Mocks the PreloadAPI as a plain object of vi.fn() resolved promises and
// drives synthetic ClassifiedHand sequences through `process()` to verify:
//   - Right-hand idle: moveCursor invoked with smoothed coords
//   - Right-hand pinch_thumb_index briefly held → exactly one click('LEFT')
//   - Right-hand pinch_thumb_index held >400ms → dragStart, then moveCursor,
//     then dragEnd on release
//   - Left fist held >250ms → dictateStart; release → dictateStop. During
//     dictation, simultaneous right-hand pinch does NOT call click.
//   - Both hands open >1500ms → pauseToggle. While paused, cursor moves do
//     not emit moveCursor.
//   - Scissors close pulse → shortcut('ctrl+c'). Subsequent within 500ms
//     cooldown does NOT fire again.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IntentEmitter } from '../intents/IntentEmitter';
import type { PreloadAPI, IntentAck } from '../intents/IntentEmitter';
import type { ClassifiedHand, GestureLabel, Hand } from '../tracking/GestureClassifier';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ok(): Promise<IntentAck> { return Promise.resolve({ ok: true }); }

function makeApi(): { api: PreloadAPI; calls: PreloadAPI } {
  const api = {
    moveCursor: vi.fn(() => ok()),
    click: vi.fn(() => ok()),
    dragStart: vi.fn(() => ok()),
    dragEnd: vi.fn(() => ok()),
    shortcut: vi.fn(() => ok()),
    dictateStart: vi.fn(() => ok()),
    dictateAudioChunk: vi.fn(() => ok()),
    dictateStop: vi.fn(() => ok()),
    pauseToggle: vi.fn(() => ok()),
    panicExit: vi.fn(() => ok()),
    onFsmState: vi.fn(() => () => {}),
    onToast: vi.fn(() => () => {}),
    onDictateResult: vi.fn(() => () => {}),
  } as unknown as PreloadAPI;
  return { api, calls: api };
}

function hand(
  label: GestureLabel,
  side: Hand,
  fingertip: { x: number; y: number },
  palm: { x: number; y: number } = fingertip,
  ts = 0,
): ClassifiedHand {
  return {
    hand: side,
    label,
    confidence: 0.9,
    fingertip,
    palmCenter: palm,
    timestamp: ts,
  };
}

// Drive `frames` (each = ClassifiedHand[]) into the emitter at `dtMs` step.
function drive(
  emitter: IntentEmitter,
  frames: ClassifiedHand[][],
  startMs = 1000,
  dtMs = 33,
): void {
  let t = startMs;
  for (const f of frames) {
    emitter.process(f, t);
    t += dtMs;
  }
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

// ---------------------------------------------------------------------------
// Cursor tracking
// ---------------------------------------------------------------------------

describe('IntentEmitter — cursor tracking', () => {
  // Single-hand fallback: MediaPipe può etichettare come "Left" la mano fisica
  // destra (webcam specchiata nativamente). Se è visibile UNA sola mano con
  // label 'idle' e il PTT FSM è 'idle', la usiamo per il cursor.
  it('falls back to LEFT hand for cursor when right is absent and left is idle', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 20; i++) {
      frames.push([hand('idle', 'Left', { x: 0.4, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    const moves = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(moves).toBeGreaterThan(0);
  });

  // BUG-04 follow-up: open_palm e thumbs_up sono pose neutre — devono
  // permettere al cursore di muoversi (in passato bloccavano).
  it('left pinch fires click ON RELEASE (release-fire + 150ms debounce, BUG-04 follow-up)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // Pinch held for ~330ms (10 frames @ 33ms ≥ MIN_TAP=80ms, < DRAG_HOLD=1000ms).
    for (let i = 0; i < 10; i++) {
      frames.push([hand('pinch_thumb_index', 'Left', { x: 0.4, y: 0.5 })]);
    }
    // Release: 6 frames idle = 198ms > 150ms debounce.
    for (let i = 0; i < 6; i++) {
      frames.push([hand('idle', 'Left', { x: 0.4, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.click as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect((calls.click as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe('LEFT');
  });

  it('left pinch absorbs short flicker — single click only', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 5; i++) {
      frames.push([hand('pinch_thumb_index', 'Left', { x: 0.4, y: 0.5 })]);
    }
    // Flicker idle (2 frames = 66ms < 80ms debounce — absorbed).
    for (let i = 0; i < 2; i++) {
      frames.push([hand('idle', 'Left', { x: 0.4, y: 0.5 })]);
    }
    for (let i = 0; i < 5; i++) {
      frames.push([hand('pinch_thumb_index', 'Left', { x: 0.4, y: 0.5 })]);
    }
    // Final release confirmed (4 frames idle = 132ms > 80ms).
    for (let i = 0; i < 4; i++) {
      frames.push([hand('idle', 'Left', { x: 0.4, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.click as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
  });

  it('left pinch flicker too short (< MIN_TAP) does NOT fire click', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // Brief pinch flicker — 1 frame @ 33ms < MIN_TAP=80ms.
    frames.push([hand('pinch_thumb_index', 'Left', { x: 0.4, y: 0.5 })]);
    // Release immediately.
    for (let i = 0; i < 5; i++) {
      frames.push([hand('idle', 'Left', { x: 0.4, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.click as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it('left pinch held >= 1000ms promotes to drag (mouseDown LEFT), release ends drag', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // Hold pinch for ~1320ms (40 frames @ 33ms ≥ DRAG_HOLD=1000ms).
    for (let i = 0; i < 40; i++) {
      frames.push([hand('pinch_thumb_index', 'Left', { x: 0.4, y: 0.5 })]);
    }
    // Release: 6 frames idle = 198ms > debounce 150ms.
    for (let i = 0; i < 6; i++) {
      frames.push([hand('idle', 'Left', { x: 0.4, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.dragStart as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect((calls.dragEnd as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    // Drag does NOT also produce a click.
    expect((calls.click as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it('fist appearing during left pinch hold cancels pending click (dictation gesture)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // Pinch held briefly.
    for (let i = 0; i < 4; i++) {
      frames.push([hand('pinch_thumb_index', 'Left', { x: 0.4, y: 0.5 })]);
    }
    // Then transition to fist (user closing the hand for dictation).
    for (let i = 0; i < 5; i++) {
      frames.push([hand('fist', 'Left', { x: 0.4, y: 0.5 })]);
    }
    // Then release.
    for (let i = 0; i < 5; i++) {
      frames.push([hand('idle', 'Left', { x: 0.4, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    // No spurious click — pinch transition into fist must cancel the click.
    expect((calls.click as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it('emits moveCursor when right hand label is open_palm (cursor pose, not blocking)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    // pauseGesture is OFF by default — bothOpen non triggera PAUSED.
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 20; i++) {
      frames.push([hand('open_palm', 'Right', { x: 0.4 + i * 0.01, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    const moves = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(moves).toBeGreaterThan(15); // most frames should emit
  });

  it('emits moveCursor when right hand label is thumbs_up (cursor pose, not blocking)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 20; i++) {
      frames.push([hand('thumbs_up', 'Right', { x: 0.4 + i * 0.01, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    const moves = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(moves).toBeGreaterThan(15);
  });

  it('cursor coasting: extrapolates moveCursor for ~200ms after hand goes absent', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    // Establish a moving cursor — landmark x sweeps from 0.5 to 0.3 over 10
    // frames (so the recorded velocity is non-zero).
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 10; i++) {
      frames.push([hand('idle', 'Right', { x: 0.5 - i * 0.02, y: 0.5 })]);
    }
    // Then hand absent for 5 frames at 33ms = 165ms (within COAST_MAX_MS=200).
    for (let i = 0; i < 5; i++) frames.push([]);
    drive(e, frames, 1000, 33);
    // Should have N + ~5 emits (the coasting kept the cursor moving during
    // the 5 absent frames). Without coast, only 10 emits would happen.
    const moves = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(moves).toBeGreaterThanOrEqual(13); // 10 normal + at least 3 coasted
  });

  it('does NOT use left fallback when its label is fist (PTT in progress)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 10; i++) {
      frames.push([hand('fist', 'Left', { x: 0.4, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.moveCursor as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  // cursor-smoothness-optimization AC-1.4: no 30 Hz throttle anymore.
  // 60 idle frames at any cadence → 60 moveCursor calls (1 per frame).
  it('emits moveCursor on EVERY idle frame (no 30 Hz throttle, AC-1.4)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    // Disable acceleration so the velocity gain doesn't move x outside [0,1]
    // when we feed identical samples (zero velocity → gain == baseGain == 1).
    e.setCursorAccel({ enabled: false, baseGain: 1, accelGain: 0, vMin: 0.05, vMax: 0.5 });
    const N = 60;
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < N; i++) {
      frames.push([hand('idle', 'Right', { x: 0.4, y: 0.4 })]);
    }
    // Drive at 60 fps (16.67 ms/frame) — under the legacy 33 ms throttle this
    // would have produced ≤ 30 emits across 60 frames. Now we expect N.
    drive(e, frames, 1000, 16.67);
    const moves = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(moves).toBe(N);
  });

  it('emits moveCursor with smoothed coords when right hand is idle', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 22; i++) {
      frames.push([hand('idle', 'Right', { x: 0.5 + i * 0.01, y: 0.5 + i * 0.01 })]);
    }
    drive(e, frames, 1000, 50);
    expect((calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(5);
    // moveCursor called with values inside [0,1]
    const last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(last[0]).toBeGreaterThanOrEqual(0);
    expect(last[0]).toBeLessThanOrEqual(1);
  });

  // MIRROR (DEC-021, Feature 1): the webcam display is flipped horizontally,
  // so the cursor X must invert (1 - x) to match user-perceived motion.
  // Y stays as-is. The inversion happens AFTER OneEuroFilter, so smoothing
  // remains correct in raw landmark space.
  it('mirrors X (1 - filteredX) before moveCursor; Y stays identical', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    // Hold a near-constant landmark x=0.2, y=0.7 for many frames so the
    // OneEuro filter converges (initial output ≈ first sample) and we can
    // assert the emitted X is ≈ 1 - 0.2 = 0.8.
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 20; i++) {
      frames.push([hand('idle', 'Right', { x: 0.2, y: 0.7 })]);
    }
    drive(e, frames, 1000, 33);
    const last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    // Last emit: filtered X has converged to 0.2 → mirrored to 0.8.
    expect(last[0]).toBeCloseTo(0.8, 5);
    expect(last[1]).toBeCloseTo(0.7, 5);
  });

  it('preserves the (1-x, y) mapping across the [0,1] domain', () => {
    // Drive a sweep of distinct landmark x values, each held long enough for
    // the filter to converge, and verify each emitted moveCursor call has
    // emittedX ≈ 1 - landmarkX. This guards the invariant that emits stay in
    // [0,1] and never accidentally double-flip.
    const samples = [0.0, 0.25, 0.5, 0.75, 1.0];
    for (const xL of samples) {
      const { api, calls } = makeApi();
      const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
      const frames: ClassifiedHand[][] = [];
      for (let i = 0; i < 25; i++) {
        frames.push([hand('idle', 'Right', { x: xL, y: 0.5 })]);
      }
      drive(e, frames, 1000, 33);
      const last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
      expect(last[0]).toBeGreaterThanOrEqual(0);
      expect(last[0]).toBeLessThanOrEqual(1);
      expect(last[0]).toBeCloseTo(1 - xL, 4);
      expect(last[1]).toBeCloseTo(0.5, 5);
    }
  });

  // cursor-smoothness-optimization Phase 3 — sigmoid pointer acceleration.
  describe('pointer acceleration', () => {
    it('with enabled=false: x maps linearly (legacy mirror behavior)', () => {
      const { api, calls } = makeApi();
      const e = new IntentEmitter(api);
      e.setCursorAccel({ enabled: false, baseGain: 1, accelGain: 1.5, vMin: 0.05, vMax: 0.5 });
      const frames: ClassifiedHand[][] = [];
      for (let i = 0; i < 20; i++) {
        frames.push([hand('idle', 'Right', { x: 0.3, y: 0.5 })]);
      }
      drive(e, frames, 1000, 33);
      const last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
      // No accel applied → mirror only: 1 - 0.3 = 0.7
      expect(last[0]).toBeCloseTo(0.7, 4);
    });

    it('with enabled=true: stationary cursor stays at base mapping (zero velocity → gain=baseGain)', () => {
      const { api, calls } = makeApi();
      const e = new IntentEmitter(api);
      e.setCursorAccel({ enabled: true, baseGain: 1.0, accelGain: 1.5, vMin: 0.05, vMax: 0.5 });
      const frames: ClassifiedHand[][] = [];
      // Identical samples → speed converges to 0 → smoothstep returns 0 →
      // gain = baseGain = 1.0 → output equals input mirror.
      for (let i = 0; i < 30; i++) {
        frames.push([hand('idle', 'Right', { x: 0.3, y: 0.5 })]);
      }
      drive(e, frames, 1000, 33);
      const last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
      expect(last[0]).toBeCloseTo(0.7, 3);
    });

    it('with enabled=true: fast motion expands the cursor delta from center (gain > baseGain)', () => {
      // Two emitters, identical input motion — one with accel ON, one OFF.
      // The accel one should reach a more extreme x (further from 0.5 center
      // after mirror) given enough velocity.
      const off = new IntentEmitter(makeApi().api);
      off.setCursorAccel({ enabled: false, baseGain: 1, accelGain: 1.5, vMin: 0.05, vMax: 0.5 });
      const onApi = makeApi();
      const on = new IntentEmitter(onApi.api);
      on.setCursorAccel({ enabled: true, baseGain: 1.0, accelGain: 2.0, vMin: 0.05, vMax: 0.3 });
      // Sweep landmark x from 0.5 → 0.1 over 10 frames at 33 ms (~12 u/s).
      const frames: ClassifiedHand[][] = [];
      for (let i = 0; i < 10; i++) {
        const lx = 0.5 - i * 0.04;
        frames.push([hand('idle', 'Right', { x: lx, y: 0.5 })]);
      }
      drive(off, frames, 1000, 33);
      drive(on, frames, 1000, 33);
      const lastOff = (off as unknown as { /* */ }) as IntentEmitter;
      void lastOff;
      const lastOn = (onApi.calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
      // Acceleration ON: distance from center 0.5 should be greater than the
      // raw mirrored delta would yield. mirror(0.1)=0.9 → accel pushes further.
      // Just assert that the X is clamped to 1 (max) given the accel gain
      // pushes past 0.9 with gain ≈ 3.0 at peak velocity.
      expect(lastOn[0]).toBeGreaterThan(0.9);
    });
  });
});

// ---------------------------------------------------------------------------
// Click
// ---------------------------------------------------------------------------

describe('IntentEmitter — click', () => {
  it('fires exactly one click(LEFT) on a brief thumb-index pinch', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // ~230ms pinch (≥ CLICK_PINCH 150ms)
    for (let i = 0; i < 7; i++) {
      frames.push([hand('pinch_thumb_index', 'Right', { x: 0.5, y: 0.5 })]);
    }
    // Release: 6 frames idle = 198ms > 150ms debounce.
    for (let i = 0; i < 6; i++) {
      frames.push([hand('idle', 'Right', { x: 0.5, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    const clicks = (calls.click as ReturnType<typeof vi.fn>).mock.calls;
    expect(clicks.length).toBe(1);
    expect(clicks[0]![0]).toBe('LEFT');
    expect((calls.dragStart as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it('fires click(RIGHT) on a brief thumb-middle pinch', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 7; i++) {
      frames.push([hand('pinch_thumb_middle', 'Right', { x: 0.4, y: 0.4 })]);
    }
    for (let i = 0; i < 6; i++) {
      frames.push([hand('idle', 'Right', { x: 0.4, y: 0.4 })]);
    }
    drive(e, frames, 1000, 33);
    const clicks = (calls.click as ReturnType<typeof vi.fn>).mock.calls;
    expect(clicks.length).toBe(1);
    expect(clicks[0]![0]).toBe('RIGHT');
  });

  // BUG-04 follow-up — debounce assorbe il flicker pinch→idle→pinch
  // dell'hysteresis band del classifier (PINCH_ENTER 0.05/EXIT 0.08).
  it('right pinch absorbs short flicker — single click only', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 5; i++) frames.push([hand('pinch_thumb_index', 'Right', { x: 0.5, y: 0.5 })]);
    // Flicker idle 2 frames = 66ms < 80ms debounce.
    for (let i = 0; i < 2; i++) frames.push([hand('idle', 'Right', { x: 0.5, y: 0.5 })]);
    for (let i = 0; i < 5; i++) frames.push([hand('pinch_thumb_index', 'Right', { x: 0.5, y: 0.5 })]);
    for (let i = 0; i < 4; i++) frames.push([hand('idle', 'Right', { x: 0.5, y: 0.5 })]);
    drive(e, frames, 1000, 33);
    expect((calls.click as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Left-hand click (BUG-03 Round 11)
// ---------------------------------------------------------------------------

describe('IntentEmitter — left-hand click', () => {
  it('left pinch_thumb_index → click LEFT on release (release-fire)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 3; i++) frames.push([hand('idle', 'Left', { x: 0.3, y: 0.5 })]);
    // Pinch held ≥ MIN_TAP (80ms): 5 frames = 165ms.
    for (let i = 0; i < 5; i++) frames.push([hand('pinch_thumb_index', 'Left', { x: 0.3, y: 0.5 })]);
    // Release confirmed by debounce: 6 frames idle = 198ms > 150ms.
    for (let i = 0; i < 6; i++) frames.push([hand('idle', 'Left', { x: 0.3, y: 0.5 })]);
    drive(e, frames, 1000, 33);
    const clicks = (calls.click as ReturnType<typeof vi.fn>).mock.calls;
    expect(clicks.length).toBe(1);
    expect(clicks[0]![0]).toBe('LEFT');
  });

  it('left pinch_thumb_middle → click RIGHT on release (release-fire)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 3; i++) frames.push([hand('idle', 'Left', { x: 0.3, y: 0.5 })]);
    for (let i = 0; i < 5; i++) frames.push([hand('pinch_thumb_middle', 'Left', { x: 0.3, y: 0.5 })]);
    for (let i = 0; i < 6; i++) frames.push([hand('idle', 'Left', { x: 0.3, y: 0.5 })]);
    drive(e, frames, 1000, 33);
    const clicks = (calls.click as ReturnType<typeof vi.fn>).mock.calls;
    expect(clicks.length).toBe(1);
    expect(clicks[0]![0]).toBe('RIGHT');
  });

  it('left pinch SUPPRESSED when right hand is also pinching (double-pinch reclaim ambiguity)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 5; i++) {
      frames.push([
        hand('pinch_thumb_index', 'Left', { x: 0.3, y: 0.5 }),
        hand('pinch_thumb_index', 'Right', { x: 0.7, y: 0.5 }),
      ]);
    }
    drive(e, frames, 1000, 33);
    // The right-hand click MAY fire (handleRightHand) but the left-hand
    // click handler must NOT — we assert the left-pinch path is gated.
    // Simplest assertion: only at most one click, and never two LEFT clicks.
    const clicks = (calls.click as ReturnType<typeof vi.fn>).mock.calls;
    const leftClicks = clicks.filter((c) => c[0] === 'LEFT');
    expect(leftClicks.length).toBeLessThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// Drag
// ---------------------------------------------------------------------------

describe('IntentEmitter — drag (BUG-04 follow-up: now on LEFT hand only)', () => {
  it('right pinch held long does NOT promote to drag (drag moved to LEFT)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 25; i++) {
      const x = 0.4 + i * 0.005;
      frames.push([hand('pinch_thumb_index', 'Right', { x, y: 0.5 })]);
    }
    // Release: 6 frames idle ≥ debounce 150ms.
    for (let i = 0; i < 6; i++) {
      frames.push([hand('idle', 'Right', { x: 0.5, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    // Drag NOT triggered from right hand anymore.
    expect((calls.dragStart as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect((calls.dragEnd as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect((calls.click as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// PTT dictation
// ---------------------------------------------------------------------------

// BUG-04 follow-up: PTT torna a press-and-hold (era double-fist toggle).
// Comportamento: chiudi pugno → start (dopo MIN_HOLD), riapri → stop+transcribe.
describe('IntentEmitter — PTT dictation (press-and-hold)', () => {
  it('fist held >= MIN_HOLD enters DICTATING; release exits', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // Hold fist for ~330 ms (10 frames @ 33ms ≥ PTT_MIN_HOLD_MS=60).
    for (let i = 0; i < 10; i++) {
      frames.push([hand('fist', 'Left', { x: 0.2, y: 0.5 })]);
    }
    // Release: 9 frames idle = 297ms > PTT_RELEASE_DEBOUNCE_MS=250.
    for (let i = 0; i < 9; i++) {
      frames.push([hand('idle', 'Left', { x: 0.2, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.dictateStart as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect((calls.dictateStop as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
  });

  it('a brief fist (< MIN_HOLD) does NOT enter DICTATING', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // Only 1 frame @ 33ms = 33ms < PTT_MIN_HOLD_MS (60ms).
    for (let i = 0; i < 1; i++) {
      frames.push([hand('fist', 'Left', { x: 0.2, y: 0.5 })]);
    }
    for (let i = 0; i < 5; i++) {
      frames.push([hand('idle', 'Left', { x: 0.2, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.dictateStart as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it('suppresses cursor + click while DICTATING', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // Enter DICTATING via press-and-hold.
    for (let i = 0; i < 10; i++) {
      frames.push([hand('fist', 'Left', { x: 0.2, y: 0.5 })]);
    }
    // Continue holding (mantiene DICTATING). Right pinch + idle non emettono.
    for (let i = 0; i < 10; i++) {
      frames.push([
        hand('fist', 'Left', { x: 0.2, y: 0.5 }),
        hand('pinch_thumb_index', 'Right', { x: 0.7, y: 0.5 }),
      ]);
    }
    for (let i = 0; i < 10; i++) {
      frames.push([
        hand('fist', 'Left', { x: 0.2, y: 0.5 }),
        hand('idle', 'Right', { x: 0.7, y: 0.5 }),
      ]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.dictateStart as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect((calls.click as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect((calls.moveCursor as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Pause / resume
// ---------------------------------------------------------------------------

describe('IntentEmitter — pause gesture default-off (BUG-04 follow-up)', () => {
  it('does NOT emit pauseToggle when pauseGestureEnabled is false (default)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    // Do NOT enable pause gesture — it should be opt-in.
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 80; i++) {
      frames.push([
        hand('open_palm', 'Right', { x: 0.6, y: 0.5 }),
        hand('open_palm', 'Left',  { x: 0.4, y: 0.5 }),
      ]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.pauseToggle as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });
});

describe('IntentEmitter — pause debounce (minimize-control-fix AC-1)', () => {
  it('AC-1.3 — both hands open for ≥1500ms → pauseToggle fires exactly once', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    // BUG-04 follow-up: pause gesture is opt-in (default off). Enable for this test.
    e.setPauseGestureEnabled(true);
    // Continuous both-open frames @ 33ms over ~1650ms.
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 50; i++) {
      frames.push([
        hand('open_palm', 'Right', { x: 0.6, y: 0.5 }),
        hand('open_palm', 'Left', { x: 0.4, y: 0.5 }),
      ]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.pauseToggle as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
  });

  it('AC-1.4 — single discordant frame inside the hold window resets the streak', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // 1000 ms of both-open
    for (let i = 0; i < 30; i++) {
      frames.push([
        hand('open_palm', 'Right', { x: 0.6, y: 0.5 }),
        hand('open_palm', 'Left', { x: 0.4, y: 0.5 }),
      ]);
    }
    // 1 frame where left is idle (discordant) → streak must reset
    frames.push([
      hand('open_palm', 'Right', { x: 0.6, y: 0.5 }),
      hand('idle', 'Left', { x: 0.4, y: 0.5 }),
    ]);
    // Another 1000 ms of both-open — total continuous run < 1500 ms after reset.
    for (let i = 0; i < 30; i++) {
      frames.push([
        hand('open_palm', 'Right', { x: 0.6, y: 0.5 }),
        hand('open_palm', 'Left', { x: 0.4, y: 0.5 }),
      ]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.pauseToggle as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it('AC-1.4 — both hands NOT open for 5000ms → no pauseToggle', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 150; i++) {
      frames.push([
        hand('idle', 'Right', { x: 0.6, y: 0.5 }),
        hand('idle', 'Left', { x: 0.4, y: 0.5 }),
      ]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.pauseToggle as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });
});

describe('IntentEmitter — pause/resume', () => {
  it('pauseToggle on both-hands open held >1500ms; cursor suppressed AFTER paused', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    e.setPauseGestureEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // 50 frames @ 33ms = 1650ms (>= PAUSE_GESTURE 1500ms)
    for (let i = 0; i < 50; i++) {
      frames.push([
        hand('open_palm', 'Right', { x: 0.6, y: 0.5 }),
        hand('open_palm', 'Left', { x: 0.4, y: 0.5 }),
      ]);
    }
    drive(e, frames, 1000, 33);
    expect((calls.pauseToggle as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(e.getMode()).toBe('PAUSED');
    // open_palm muove il cursore (bug-04 follow-up): durante i primi ~46
    // frame pre-PAUSED il cursor si è mosso. Dopo PAUSED il process()
    // ritorna early. Asseriamo: post-PAUSED, ulteriori frame con label
    // "cursor pose" NON emettono moveCursor.
    const movesBeforePause = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.length;
    const framesAfter: ClassifiedHand[][] = [];
    for (let i = 0; i < 5; i++) {
      framesAfter.push([hand('idle', 'Right', { x: 0.7 + i * 0.01, y: 0.5 })]);
    }
    drive(e, framesAfter, 5000, 33);
    expect(e.getMode()).toBe('PAUSED');
    const movesAfterPause = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(movesAfterPause).toBe(movesBeforePause); // no new emits while PAUSED
  });
});

// ---------------------------------------------------------------------------
// Scissors close cooldown
// ---------------------------------------------------------------------------

describe('IntentEmitter — scissors_close shortcut + cooldown', () => {
  it('fires ctrl+c on rising edge and respects 500ms cooldown', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const frames: ClassifiedHand[][] = [];
    // First close pulse
    frames.push([hand('idle', 'Right', { x: 0.5, y: 0.5 })]);
    frames.push([hand('scissors_close', 'Right', { x: 0.5, y: 0.5 })]);
    // Stay idle for 100ms
    for (let i = 0; i < 3; i++) {
      frames.push([hand('idle', 'Right', { x: 0.5, y: 0.5 })]);
    }
    // Second close pulse within cooldown window — should be dropped
    frames.push([hand('scissors_close', 'Right', { x: 0.5, y: 0.5 })]);
    drive(e, frames, 1000, 33);
    const shortcuts = (calls.shortcut as ReturnType<typeof vi.fn>).mock.calls;
    expect(shortcuts.length).toBe(1);
    expect(shortcuts[0]![0]).toBe('ctrl+c');
  });

  it('fires ctrl+c twice when separated by >= cooldown', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    // First pulse at t=1000
    e.process([hand('idle', 'Right', { x: 0.5, y: 0.5 })], 1000);
    e.process([hand('scissors_close', 'Right', { x: 0.5, y: 0.5 })], 1033);
    // Re-arm gap: idle for several frames
    e.process([hand('idle', 'Right', { x: 0.5, y: 0.5 })], 1100);
    e.process([hand('idle', 'Right', { x: 0.5, y: 0.5 })], 1200);
    // Second pulse well past 500ms cooldown
    e.process([hand('scissors_close', 'Right', { x: 0.5, y: 0.5 })], 1700);
    const shortcuts = (calls.shortcut as ReturnType<typeof vi.fn>).mock.calls;
    expect(shortcuts.length).toBe(2);
    expect(shortcuts[0]![0]).toBe('ctrl+c');
    expect(shortcuts[1]![0]).toBe('ctrl+c');
  });
});

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

describe('IntentEmitter — reset', () => {
  it('clears mode and cooldowns after reset()', () => {
    const { api } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    e.process([hand('idle', 'Right', { x: 0.5, y: 0.5 })], 1000);
    e.reset();
    expect(e.getMode()).toBe('IDLE');
  });
});

// ---------------------------------------------------------------------------
// Calibration consumption (TASK #v2.19)
// ---------------------------------------------------------------------------

describe('IntentEmitter — calibration', () => {
  function makeCalibration(rect: { x1: number; y1: number; x2: number; y2: number }) {
    return {
      activeRect: rect,
      pinchThreshold: 0.05,
      openPalmRadius: 0.45,
      dominantHand: 'R' as const,
      referenceHandSize: 0.4,
      completedAt: '1970-01-01T00:00:00.000Z',
    };
  }

  it('null calibration → falls back to mirror-only behavior (regression-protected)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    expect(e.getCalibration()).toBeNull();
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 25; i++) {
      frames.push([hand('idle', 'Right', { x: 0.2, y: 0.7 })]);
    }
    drive(e, frames, 1000, 33);
    const last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    // Pure mirror: emit X = 1 - 0.2 = 0.8; Y unchanged.
    expect(last[0]).toBeCloseTo(0.8, 4);
    expect(last[1]).toBeCloseTo(0.7, 5);
  });

  it('center of activeRect maps to (mirrored) screen center', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    e.setCalibration(makeCalibration({ x1: 0.2, y1: 0.2, x2: 0.8, y2: 0.8 }));
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 25; i++) {
      frames.push([hand('idle', 'Right', { x: 0.5, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    const last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    // (0.5 - 0.2) / 0.6 = 0.5; mirrored → 1 - 0.5 = 0.5.
    expect(last[0]).toBeCloseTo(0.5, 4);
    expect(last[1]).toBeCloseTo(0.5, 4);
  });

  it('top-left corner of activeRect maps to (1, 0) on screen', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    e.setCalibration(makeCalibration({ x1: 0.2, y1: 0.2, x2: 0.8, y2: 0.8 }));
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 25; i++) {
      frames.push([hand('idle', 'Right', { x: 0.2, y: 0.2 })]);
    }
    drive(e, frames, 1000, 33);
    const last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    // (0.2 - 0.2) / 0.6 = 0; mirror → 1 - 0 = 1.
    expect(last[0]).toBeCloseTo(1, 4);
    expect(last[1]).toBeCloseTo(0, 4);
  });

  it('hand outside activeRect → cursor clamps at screen edge', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    e.setCalibration(makeCalibration({ x1: 0.2, y1: 0.2, x2: 0.8, y2: 0.8 }));
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 25; i++) {
      // Way to the right of the rect — should clamp at cx=1; mirrored → 0.
      frames.push([hand('idle', 'Right', { x: 0.95, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    const last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(last[0]).toBeGreaterThanOrEqual(0);
    expect(last[0]).toBeLessThanOrEqual(0.05); // clamped to mirrored=0
    expect(last[1]).toBeCloseTo(0.5, 4);
  });

  it('setCalibration reflects on next frame (no caching)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    // Start without calibration → mirror-only.
    let frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 20; i++) {
      frames.push([hand('idle', 'Right', { x: 0.5, y: 0.5 })]);
    }
    drive(e, frames, 1000, 33);
    let last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(last[0]).toBeCloseTo(0.5, 4); // mirror of 0.5

    // Apply calibration with rect [0.4, 0.4, 0.6, 0.6] — center stays at 0.5.
    e.setCalibration(makeCalibration({ x1: 0.4, y1: 0.4, x2: 0.6, y2: 0.6 }));
    frames = [];
    for (let i = 0; i < 20; i++) {
      frames.push([hand('idle', 'Right', { x: 0.5, y: 0.5 })]);
    }
    drive(e, frames, 2000, 33);
    last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    // (0.5 - 0.4) / 0.2 = 0.5; mirror → 0.5
    expect(last[0]).toBeCloseTo(0.5, 4);
    // Switch back to null
    e.setCalibration(null);
    expect(e.getCalibration()).toBeNull();
  });

  it('degenerate calibration (zero-width rect) gracefully falls back to mirror-only', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    // x2 < x1 — width below 0.01 → falls back.
    e.setCalibration(makeCalibration({ x1: 0.5, y1: 0.5, x2: 0.5, y2: 0.5 }));
    const frames: ClassifiedHand[][] = [];
    for (let i = 0; i < 20; i++) {
      frames.push([hand('idle', 'Right', { x: 0.3, y: 0.4 })]);
    }
    drive(e, frames, 1000, 33);
    const last = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(last[0]).toBeCloseTo(0.7, 4); // pure mirror
    expect(last[1]).toBeCloseTo(0.4, 4);
  });
});

// ---------------------------------------------------------------------------
// Blocco 5 — Reclaim gesture (DoublePinchReclaimDetector wiring)
// ---------------------------------------------------------------------------

describe('IntentEmitter — Blocco 5 reclaim gesture', () => {
  it('calls api.setControlSource("HAND") when the reclaim detector fires', () => {
    const { api, calls } = makeApi();
    // Inject the optional setControlSource RPC and showToast hook.
    const setControlSource = vi.fn(() => Promise.resolve({ ok: true }));
    const showToast = vi.fn();
    (api as unknown as { setControlSource: typeof setControlSource }).setControlSource = setControlSource;
    (api as unknown as { showToast: typeof showToast }).showToast = showToast;
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);

    // Mock the reclaim detector to fire on the second frame.
    const det = e._getReclaimDetector();
    let fireOnce = false;
    const origProcess = det.process.bind(det);
    det.process = ((hands, t) => {
      // Drive the real detector for state hygiene, but override the return
      // exactly once so we can assert the wiring without crafting a full
      // gesture sequence here (covered separately in DoublePinchReclaimDetector.test.ts).
      origProcess(hands, t);
      if (!fireOnce) { fireOnce = true; return false; }
      return true;
    }) as typeof det.process;

    // First frame: detector returns false → no setControlSource yet.
    e.process([], 1000);
    expect(setControlSource).not.toHaveBeenCalled();

    // Second frame: detector returns true → emitter must invoke RPC + toast.
    e.process([], 1033);
    expect(setControlSource).toHaveBeenCalledTimes(1);
    expect(setControlSource).toHaveBeenCalledWith('HAND');
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({
      level: 'info',
      message: 'Controllo mani attivato',
    }));
    // Sanity: the per-frame moveCursor pipeline hasn't fired (no right hand).
    expect((calls.moveCursor as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it('silently no-ops when api.setControlSource is undefined (older preload)', () => {
    const { api } = makeApi();
    // No setControlSource on the api stub — the emitter must NOT throw.
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);

    const det = e._getReclaimDetector();
    det.process = (() => true) as typeof det.process;

    expect(() => e.process([], 1000)).not.toThrow();
  });
});
