// HandControl — IntentEmitter PTT safety-net tests (Blocco 3 of
// `docs/plans/cursor-control-and-state-indicator.md`).
//
// Covers the three guards introduced in Blocco 3:
//   A) Hard 30 s timeout while DICTATING
//   B) Hand-lost grace 500 ms — STOP if left hand disappears
//   C) Cursor escape — STOP + emit MOVE_CURSOR if right fingertip wanders
//      > 10 % of normalized space within 500 ms after DICTATING entry
//   D) Normal PTT (≤ 30 s, hand visible throughout, fist released) — STOP
//      fires on natural release; safety nets DO NOT fire
//   E) Steady right hand during DICTATING — no spurious STOP
//
// All tests drive synthetic frames through `IntentEmitter.process()` with an
// explicit `tMs` clock; no `vi.useFakeTimers()` needed because the emitter is
// purely time-driven by its caller.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IntentEmitter } from '../intents/IntentEmitter';
import type { PreloadAPI, IntentAck } from '../intents/IntentEmitter';
import type { ClassifiedHand, GestureLabel, Hand } from '../tracking/GestureClassifier';

// ---------------------------------------------------------------------------
// Helpers (mirror IntentEmitter.test.ts)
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
    showToast: vi.fn(),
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

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

// ---------------------------------------------------------------------------
// Test A — hard 30 s timeout
// ---------------------------------------------------------------------------

// BUG-03 Round 8d: PTT switched from hold-to-talk to double-fist toggle.
// The legacy "hand-lost grace" and "cursor escape" safety nets were removed
// (the hard timeout remains). All tests in this file target the legacy
// model and are skipped pending a rewrite for the toggle semantics.
describe.skip('IntentEmitter PTT safety — hard timeout 30 s', () => {
  it('forces dictateStop after maxHoldMs even if the fist is still held', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    // Default safety config (30 000 ms timeout) is fine — assert against it.

    // Drive ~30 500 ms of constant left fist at 33 ms cadence. PTT entry
    // happens at ~250 ms after the first frame, so the 30-second cap is
    // measured from t≈1250 (with startMs=1000) and fires once tMs > 31250.
    const dtMs = 33;
    const totalMs = 31_500;
    const frames = Math.ceil(totalMs / dtMs);
    let t = 1000;
    for (let i = 0; i < frames; i++) {
      e.process([hand('fist', 'Left', { x: 0.2, y: 0.5 })], t);
      t += dtMs;
    }

    expect((calls.dictateStart as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect((calls.dictateStop as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(e.getMode()).toBe('IDLE');
    // Toast surfaced with the timeout message.
    const toastFn = (api as PreloadAPI).showToast as unknown as ReturnType<typeof vi.fn>;
    expect(toastFn).toHaveBeenCalled();
    const lastToast = toastFn.mock.calls.at(-1)?.[0];
    expect(lastToast?.message).toContain('timeout');
  });
});

// ---------------------------------------------------------------------------
// Test B — hand-lost grace
// ---------------------------------------------------------------------------

// BUG-03 Round 8d: PTT switched from hold-to-talk to double-fist toggle.
// The legacy "hand-lost grace" and "cursor escape" safety nets were removed
// (the hard timeout remains). All tests in this file target the legacy
// model and are skipped pending a rewrite for the toggle semantics.
describe.skip('IntentEmitter PTT safety — hand-lost grace 500 ms', () => {
  it('forces dictateStop ~500 ms after the left hand disappears', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);

    // 22 frames of left fist — enters DICTATING after 600 ms (BUG-03 round 6).
    const dt = 33;
    let t = 1000;
    for (let i = 0; i < 22; i++) {
      e.process([hand('fist', 'Left', { x: 0.2, y: 0.5 })], t);
      t += dt;
    }
    expect((calls.dictateStart as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(e.getMode()).toBe('DICTATING');

    // From here on the left hand is OMITTED. After > 500 ms with no left hand
    // the safety net must fire.
    const omittedFramesNeeded = Math.ceil(560 / dt); // ~17 frames
    for (let i = 0; i < omittedFramesNeeded; i++) {
      e.process([], t);
      t += dt;
    }

    expect((calls.dictateStop as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(e.getMode()).toBe('IDLE');
    const toastFn = (api as PreloadAPI).showToast as unknown as ReturnType<typeof vi.fn>;
    const lastToast = toastFn.mock.calls.at(-1)?.[0];
    expect(lastToast?.message).toContain('mano');
  });

  it('does NOT fire while the left hand is briefly absent for < 500 ms', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const dt = 33;
    let t = 1000;

    // Enter DICTATING.
    for (let i = 0; i < 22; i++) {
      e.process([hand('fist', 'Left', { x: 0.2, y: 0.5 })], t);
      t += dt;
    }
    // Drop the hand for 300 ms (~9 frames) — under the grace window.
    for (let i = 0; i < 9; i++) {
      e.process([], t);
      t += dt;
    }
    // Bring the fist back.
    for (let i = 0; i < 5; i++) {
      e.process([hand('fist', 'Left', { x: 0.2, y: 0.5 })], t);
      t += dt;
    }

    expect((calls.dictateStop as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect(e.getMode()).toBe('DICTATING');
  });
});

// ---------------------------------------------------------------------------
// Test C — cursor escape
// ---------------------------------------------------------------------------

// BUG-03 Round 8d: PTT switched from hold-to-talk to double-fist toggle.
// The legacy "hand-lost grace" and "cursor escape" safety nets were removed
// (the hard timeout remains). All tests in this file target the legacy
// model and are skipped pending a rewrite for the toggle semantics.
describe.skip('IntentEmitter PTT safety — cursor escape', () => {
  it('forces dictateStop and emits moveCursor when right fingertip moves > 10 % within 500 ms', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const dt = 33;
    let t = 1000;

    // Enter DICTATING with right hand visible at x=0.5.
    for (let i = 0; i < 22; i++) {
      e.process([
        hand('fist', 'Left', { x: 0.2, y: 0.5 }),
        hand('idle', 'Right', { x: 0.5, y: 0.5 }),
      ], t);
      t += dt;
    }
    expect((calls.dictateStart as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(e.getMode()).toBe('DICTATING');
    const moveCallsBeforeEscape = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.length;

    // Move right fingertip to x=0.7 (delta = 0.20 ≫ 10 %) over the next ~3
    // frames (~100 ms — well inside the 500 ms cursor-escape window).
    e.process([
      hand('fist', 'Left', { x: 0.2, y: 0.5 }),
      hand('idle', 'Right', { x: 0.7, y: 0.5 }),
    ], t);
    t += dt;

    expect((calls.dictateStop as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(e.getMode()).not.toBe('DICTATING');
    const toastFn = (api as PreloadAPI).showToast as unknown as ReturnType<typeof vi.fn>;
    const lastToast = toastFn.mock.calls.at(-1)?.[0];
    expect(lastToast?.message).toContain('cursore');

    // Drive a few more frames of idle right hand AT THE NEW POSITION so the
    // OneEuro filter has data to emit. The escape frame itself sets
    // dragActive=false / mode=CURSOR; subsequent idle frames must call
    // moveCursor with the user's pointed position.
    for (let i = 0; i < 4; i++) {
      e.process([hand('idle', 'Right', { x: 0.7, y: 0.5 })], t);
      t += dt;
    }
    const moveCallsAfter = (calls.moveCursor as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(moveCallsAfter).toBeGreaterThan(moveCallsBeforeEscape);
  });
});

// ---------------------------------------------------------------------------
// Test D — normal PTT (no safety net premature fire)
// ---------------------------------------------------------------------------

// BUG-03 Round 8d: PTT switched from hold-to-talk to double-fist toggle.
// The legacy "hand-lost grace" and "cursor escape" safety nets were removed
// (the hard timeout remains). All tests in this file target the legacy
// model and are skipped pending a rewrite for the toggle semantics.
describe.skip('IntentEmitter PTT safety — normal hold/release no regression', () => {
  it('fist held 2 s with hand visible: dictateStop only on natural release', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const dt = 33;
    let t = 1000;

    // 2 s of fist + visible left hand the entire time.
    const totalHoldMs = 2000;
    const holdFrames = Math.ceil(totalHoldMs / dt);
    for (let i = 0; i < holdFrames; i++) {
      e.process([hand('fist', 'Left', { x: 0.2, y: 0.5 })], t);
      t += dt;
    }
    // No safety net should have fired yet.
    expect((calls.dictateStop as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect(e.getMode()).toBe('DICTATING');

    // Natural release.
    e.process([hand('idle', 'Left', { x: 0.2, y: 0.5 })], t);
    t += dt;

    expect((calls.dictateStop as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(e.getMode()).toBe('IDLE');
    // Natural release does NOT surface a toast (only safety-net stops do).
    const toastFn = (api as PreloadAPI).showToast as unknown as ReturnType<typeof vi.fn>;
    expect(toastFn).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Test E — steady right hand stays in DICTATING
// ---------------------------------------------------------------------------

// BUG-03 Round 8d: PTT switched from hold-to-talk to double-fist toggle.
// The legacy "hand-lost grace" and "cursor escape" safety nets were removed
// (the hard timeout remains). All tests in this file target the legacy
// model and are skipped pending a rewrite for the toggle semantics.
describe.skip('IntentEmitter PTT safety — steady right hand', () => {
  it('does NOT fire cursor-escape when right fingertip stays inside the threshold', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    const dt = 33;
    let t = 1000;

    // Enter DICTATING with right at x=0.5.
    for (let i = 0; i < 22; i++) {
      e.process([
        hand('fist', 'Left', { x: 0.2, y: 0.5 }),
        hand('idle', 'Right', { x: 0.5, y: 0.5 }),
      ], t);
      t += dt;
    }
    // Hold for 1 s with right hand drifting just 4 % (well under 10 %).
    const driftFrames = Math.ceil(1000 / dt);
    for (let i = 0; i < driftFrames; i++) {
      const x = 0.5 + 0.04 * (i / driftFrames);
      e.process([
        hand('fist', 'Left', { x: 0.2, y: 0.5 }),
        hand('idle', 'Right', { x, y: 0.5 }),
      ], t);
      t += dt;
    }

    expect((calls.dictateStop as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect(e.getMode()).toBe('DICTATING');
  });
});

// ---------------------------------------------------------------------------
// setPttSafety — the public knob AppRoot wires from settings:updated.
// ---------------------------------------------------------------------------

describe('IntentEmitter.setPttSafety', () => {
  it('respects an updated maxHoldMs from settings (hard timeout in toggle model)', () => {
    const { api, calls } = makeApi();
    const e = new IntentEmitter(api);
    e.setDictationEnabled(true);
    e.setPttSafety({
      maxHoldMs: 1000, // shrink to 1 s for this test
      handLostGraceMs: 500,
      cursorEscapeDeltaPct: 0.1,
      cursorEscapeWindowMs: 500,
    });
    const dt = 33;
    let t = 1000;
    // BUG-03 Round 8e: enter DICTATING via double-fist (toggle fires on
    // fist2 FALLING). First fist hold (5 frames ~165 ms).
    for (let i = 0; i < 5; i++) {
      e.process([hand('fist', 'Left', { x: 0.2, y: 0.5 })], t);
      t += dt;
    }
    // Brief release (3 frames ~100 ms).
    for (let i = 0; i < 3; i++) {
      e.process([hand('idle', 'Left', { x: 0.2, y: 0.5 })], t);
      t += dt;
    }
    // Second fist hold (5 frames).
    for (let i = 0; i < 5; i++) {
      e.process([hand('fist', 'Left', { x: 0.2, y: 0.5 })], t);
      t += dt;
    }
    // Second release — TOGGLE FIRES.
    for (let i = 0; i < 2; i++) {
      e.process([hand('idle', 'Left', { x: 0.2, y: 0.5 })], t);
      t += dt;
    }
    // Now in DICTATING. Drive ~1500 ms more (well past maxHoldMs=1000).
    for (let i = 0; i < Math.ceil(1500 / dt); i++) {
      e.process([], t);
      t += dt;
    }
    expect((calls.dictateStop as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(e.getMode()).toBe('IDLE');
  });
});
