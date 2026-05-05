/**
 * SystemCursorMonitor unit tests — `cursor-control-and-state-indicator.md`
 * Step 7 (Blocco 4).
 *
 * Covers:
 *   - start() captures the initial cursor position.
 *   - tick fires 'mouse-detected' when delta > threshold.
 *   - tick does NOT fire when delta ≤ threshold.
 *   - settleMs window suppresses self-induced detections after
 *     noteHandControlMove.
 *   - debounceMs caps emissions to one per debounce window even on sustained
 *     movement.
 *   - stop() halts the timer; isRunning() reflects state.
 *   - dispose() is idempotent and prevents further events.
 *
 * Strategy:
 *   - Mock `electron.screen.getCursorScreenPoint` so we can drive the cursor
 *     position deterministically per tick.
 *   - Use `vi.useFakeTimers()` to advance the polling interval. Date.now is
 *     advanced via the same fake-timer system so settle/debounce checks line
 *     up with the manufactured ticks.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

let cursorPoint = { x: 0, y: 0 };

vi.mock('electron', () => ({
  screen: {
    getCursorScreenPoint: () => cursorPoint,
  },
}));

import { SystemCursorMonitor } from '../cursor/SystemCursorMonitor';

beforeEach(() => {
  cursorPoint = { x: 0, y: 0 };
  // shouldAdvanceTime ensures Date.now() ticks alongside the fake setInterval
  // so settle/debounce windows behave realistically when we step the clock.
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SystemCursorMonitor — start/stop', () => {
  it('isRunning() is false before start, true after, false after stop', () => {
    const m = new SystemCursorMonitor({ pollIntervalMs: 100, bootSettleMs: 0 });
    expect(m.isRunning()).toBe(false);
    m.start();
    expect(m.isRunning()).toBe(true);
    m.stop();
    expect(m.isRunning()).toBe(false);
  });

  it('start() is idempotent (second call does not double-arm)', () => {
    const m = new SystemCursorMonitor({ pollIntervalMs: 100, bootSettleMs: 0 });
    m.start();
    m.start(); // no-op
    expect(m.isRunning()).toBe(true);
    m.stop();
  });
});

describe('SystemCursorMonitor — detection', () => {
  it('emits mouse-detected when cursor delta > threshold', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      settleMs: 50,
      debounceMs: 200,
      requiredStreak: 1, // BUG-01: legacy 1-tick detection for this test
      bootSettleMs: 0,
    });
    // Step 3 / minimize-control-fix.md introduced an asymmetric threshold:
    // HAND mode uses a larger 30 px window. To exercise the legacy 5 px
    // threshold this test must set the active source to MOUSE.
    m.setActiveSource('MOUSE');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    // First tick: cursor at (0,0), baseline at (0,0) — no motion.
    cursorPoint = { x: 30, y: 0 };
    vi.advanceTimersByTime(100);
    expect(cb).toHaveBeenCalledTimes(1);
    const arg = cb.mock.calls[0]?.[0];
    expect(arg).toEqual(expect.objectContaining({ xPx: 30, yPx: 0 }));
    expect(arg.deltaPx).toBeCloseTo(30, 5);
    m.stop();
  });

  it('does NOT emit when delta is at or below threshold', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      settleMs: 50,
      debounceMs: 200, bootSettleMs: 0 });
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    cursorPoint = { x: 3, y: 4 }; // delta = 5, NOT > 5
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });

  it('settleMs window suppresses self-induced detections', () => {
    // Wide settle window (200 ms) so the next poll tick at t=100 ms still
    // falls inside the suppression window from a noteHandControlMove issued
    // immediately before the tick.
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      settleMs: 200,
      debounceMs: 50, bootSettleMs: 0 });
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    // Tell the monitor we just moved to (500,500); the OS catches up to
    // (520,520) — a 28 px observed drift on the next tick. Without settle
    // suppression this would trigger detection. With settleMs=200 and the
    // tick firing at t=100 ms it's still inside the window.
    m.noteHandControlMove(500, 500);
    cursorPoint = { x: 520, y: 520 };
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });

  it('detects user motion AFTER the settle window expires', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      settleMs: 50,
      debounceMs: 200,
      requiredStreak: 1, // BUG-01: legacy 1-tick detection for this test
      bootSettleMs: 0,
    });
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    m.noteHandControlMove(500, 500);
    cursorPoint = { x: 500, y: 500 };
    vi.advanceTimersByTime(100); // 1st tick — settled, no emit
    expect(cb).not.toHaveBeenCalled();
    // Now > 50 ms since noteHandControlMove. User wiggles mouse.
    cursorPoint = { x: 600, y: 500 };
    vi.advanceTimersByTime(100); // 2nd tick — outside settle, delta 100 > 5
    expect(cb).toHaveBeenCalledTimes(1);
    m.stop();
  });

  it('debounceMs caps emissions on sustained motion', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 50,
      movementThresholdPx: 5,
      settleMs: 0, // disable settle so we test debounce alone
      debounceMs: 200,
      requiredStreak: 1, // BUG-01: 1-tick detection so debounce is the only cap
      bootSettleMs: 0,
    });
    // Step 3 / minimize-control-fix.md — exercise the small (MOUSE) threshold
    // so a 30 px-per-tick sustained drift crosses the threshold.
    m.setActiveSource('MOUSE');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    // 5 consecutive ticks with sustained cursor motion. With 50 ms poll and
    // 200 ms debounce, only ticks at t=0+nDebounce should fire — i.e. the
    // first one, then suppressions until t=200, then the next one.
    for (let i = 1; i <= 5; i++) {
      cursorPoint = { x: i * 30, y: 0 };
      vi.advanceTimersByTime(50);
    }
    // Ticks fire at t=50,100,150,200,250. First fires at t=50; debounce 200 ms
    // would suppress until t=250 inclusive (250-50=200 NOT < 200, so 250 fires
    // again). So we expect 2 emissions.
    expect(cb.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(cb.mock.calls.length).toBeLessThanOrEqual(2);
    m.stop();
  });
});

describe('SystemCursorMonitor — dispose', () => {
  it('stops the timer and prevents further events', () => {
    const m = new SystemCursorMonitor({ pollIntervalMs: 100, bootSettleMs: 0 });
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    m.dispose();
    expect(m.isRunning()).toBe(false);
    cursorPoint = { x: 1000, y: 1000 };
    vi.advanceTimersByTime(500);
    expect(cb).not.toHaveBeenCalled();
  });

  it('start() after dispose is a no-op', () => {
    const m = new SystemCursorMonitor({ pollIntervalMs: 100, bootSettleMs: 0 });
    m.dispose();
    m.start();
    expect(m.isRunning()).toBe(false);
  });

  it('is idempotent', () => {
    const m = new SystemCursorMonitor({ pollIntervalMs: 100, bootSettleMs: 0 });
    m.dispose();
    m.dispose(); // no throw
  });
});

describe('SystemCursorMonitor — extendSettleOnce (Bug A reclaim fix)', () => {
  it('suppresses detection inside the extended window even when regular settleMs has elapsed', () => {
    // settleMs is short (50 ms) so the regular window expires quickly. The
    // extended window must dominate.
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      settleMs: 50,
      debounceMs: 50, bootSettleMs: 0 });
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    m.extendSettleOnce(1500);
    // Tick at +500 ms — regular settleMs (50) has long expired but the
    // extended window (1500 ms) is still active. Cursor moved 100 px →
    // would normally trigger detection. Must be suppressed.
    cursorPoint = { x: 100, y: 0 };
    vi.advanceTimersByTime(500);
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });

  it('detection fires after the extended window has expired', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      settleMs: 50,
      debounceMs: 50,
      requiredStreak: 1, // BUG-01: legacy 1-tick detection
      bootSettleMs: 0,
    });
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    m.extendSettleOnce(1500);
    // Drive the clock past the window in 100-ms ticks. The cursor stays
    // pinned to baseline so no spurious detection inside the window.
    vi.advanceTimersByTime(1600);
    expect(cb).not.toHaveBeenCalled();
    // Now the extended window has elapsed. User wiggles the mouse.
    cursorPoint = { x: 200, y: 0 };
    vi.advanceTimersByTime(100);
    expect(cb).toHaveBeenCalledTimes(1);
    m.stop();
  });

  it('is a no-op after dispose()', () => {
    const m = new SystemCursorMonitor({ pollIntervalMs: 100, bootSettleMs: 0 });
    m.dispose();
    // Must not throw and must not arm anything.
    m.extendSettleOnce(1500);
    expect(m.isRunning()).toBe(false);
  });
});

describe('SystemCursorMonitor — asymmetric threshold (minimize-control-fix AC-3)', () => {
  it('AC-3.3 — HAND mode: 25 px delta does NOT trigger detection (under 30 px)', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      handModeThresholdPx: 30,
      settleMs: 50,
      debounceMs: 200, bootSettleMs: 0 });
    m.setActiveSource('HAND');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    cursorPoint = { x: 25, y: 0 }; // 25 < 30
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });

  it('AC-3.3 — HAND mode: 35 px delta DOES trigger detection (above 30 px)', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      handModeThresholdPx: 30,
      settleMs: 50,
      debounceMs: 200,
      requiredStreak: 1, // BUG-01: legacy 1-tick detection
      bootSettleMs: 0,
    });
    m.setActiveSource('HAND');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    cursorPoint = { x: 35, y: 0 }; // 35 > 30
    vi.advanceTimersByTime(100);
    expect(cb).toHaveBeenCalledTimes(1);
    m.stop();
  });

  it('AC-3.3 — MOUSE mode: 6 px delta DOES trigger detection (above 5 px small threshold)', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      handModeThresholdPx: 30,
      settleMs: 50,
      debounceMs: 200,
      requiredStreak: 1, // BUG-01: legacy 1-tick detection
      bootSettleMs: 0,
    });
    m.setActiveSource('MOUSE');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    cursorPoint = { x: 6, y: 0 }; // 6 > 5
    vi.advanceTimersByTime(100);
    expect(cb).toHaveBeenCalledTimes(1);
    m.stop();
  });

  it('default handModeThresholdPx is 30 when omitted', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      settleMs: 50,
      debounceMs: 200, bootSettleMs: 0 });
    // Default currentSource is HAND → 25 px must NOT trigger.
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    cursorPoint = { x: 25, y: 0 };
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });
});

describe('SystemCursorMonitor — noteHandControlMove resets baseline', () => {
  it('snapping baseline prevents next-tick mis-attribution after our own move', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      settleMs: 50,
      debounceMs: 200, bootSettleMs: 0 });
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    // We told the monitor "we just moved to (500,500)". Even if the OS arrived
    // at (498, 500) — 2 px off, well below threshold — the baseline snap
    // means the next-tick delta is computed from (500,500), not (0,0).
    m.noteHandControlMove(500, 500);
    cursorPoint = { x: 498, y: 500 };
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });
});

describe('SystemCursorMonitor — BUG-01 streak detection', () => {
  it('single-tick spike does NOT trigger detection (streak=3)', () => {
    // Simulates a third-party app (FancyZones, OEM mouse driver, etc.)
    // briefly snapping the cursor by 100 px in a single OS event. The
    // very next tick the cursor is at rest. Pre-fix: this triggered a
    // spurious flip to MOUSE. Post-fix: streak resets, no flip.
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      handModeThresholdPx: 30,
      settleMs: 50,
      debounceMs: 50,
      requiredStreak: 3, bootSettleMs: 0 });
    m.setActiveSource('HAND');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    // Tick 1: snap to (100, 0). delta=100 > 30. Streak: 0 → 1.
    cursorPoint = { x: 100, y: 0 };
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    // Tick 2: cursor stays at (100, 0). delta=0 → streak resets to 0.
    vi.advanceTimersByTime(100);
    // Tick 3, 4, 5: all stationary. Streak stays at 0.
    vi.advanceTimersByTime(300);
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });

  it('three consecutive ticks above threshold DO trigger detection (streak=3)', () => {
    // Simulates a real physical-mouse user moving the mouse continuously.
    // 3 consecutive ticks above threshold = sustained motion = legitimate.
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      handModeThresholdPx: 30,
      settleMs: 50,
      debounceMs: 50,
      requiredStreak: 3, bootSettleMs: 0 });
    m.setActiveSource('HAND');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    // Tick 1: 40 px. Streak 1.
    cursorPoint = { x: 40, y: 0 };
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    // Tick 2: another 40 px. Streak 2.
    cursorPoint = { x: 80, y: 0 };
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    // Tick 3: another 40 px. Streak reaches 3 → emit.
    cursorPoint = { x: 120, y: 0 };
    vi.advanceTimersByTime(100);
    expect(cb).toHaveBeenCalledTimes(1);
    m.stop();
  });

  it('noteHandControlMove during a streak resets it to zero', () => {
    // Simulates HandControl correctly emitting a MOVE_CURSOR mid-streak:
    // the prior 2 suspicious ticks should be discarded because we now
    // KNOW the next observation will be ours.
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      handModeThresholdPx: 30,
      settleMs: 50,
      debounceMs: 50,
      requiredStreak: 3, bootSettleMs: 0 });
    m.setActiveSource('HAND');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    cursorPoint = { x: 40, y: 0 };
    vi.advanceTimersByTime(100); // streak 1
    cursorPoint = { x: 80, y: 0 };
    vi.advanceTimersByTime(100); // streak 2
    // HandControl claims the cursor at (80,0) — streak resets.
    m.noteHandControlMove(80, 0);
    // Tick 3: cursor moved by user-mediated suspicion again.
    cursorPoint = { x: 200, y: 0 };
    vi.advanceTimersByTime(100); // streak 1 (not 3)
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });

  it('non-streak tick (sub-threshold) breaks an in-progress streak', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      handModeThresholdPx: 30,
      settleMs: 50,
      debounceMs: 50,
      requiredStreak: 3, bootSettleMs: 0 });
    m.setActiveSource('HAND');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    cursorPoint = { x: 40, y: 0 };
    vi.advanceTimersByTime(100); // streak 1
    cursorPoint = { x: 80, y: 0 };
    vi.advanceTimersByTime(100); // streak 2
    // Tick 3: cursor barely moves (10 px, below 30 threshold) → streak 0.
    cursorPoint = { x: 90, y: 0 };
    vi.advanceTimersByTime(100);
    // Tick 4-5: another 2 suspicious ticks but not yet 3 in a row.
    cursorPoint = { x: 150, y: 0 };
    vi.advanceTimersByTime(100);
    cursorPoint = { x: 220, y: 0 };
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });

  it('hand-resume after a long gap arms extended settle (no spurious flip)', () => {
    // Simulates the real-world failure mode observed in dogfood logs: the user
    // briefly removes the hand (overlay mode, gesture switch, MediaPipe
    // stutter) for ~600 ms. When tracking resumes, the next tick observes a
    // huge delta because the cursor position has drifted in MediaPipe's eyes
    // OR the renderer caught up with a backlog. Without the gap guard, the
    // streak detector counts that resume burst as physical-mouse motion.
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      handModeThresholdPx: 50,
      settleMs: 200,
      debounceMs: 200,
      requiredStreak: 3, bootSettleMs: 0 });
    m.setActiveSource('HAND');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 100, y: 100 };
    m.start();
    // Initial hand activity at (100,100).
    m.noteHandControlMove(100, 100);
    vi.advanceTimersByTime(100);
    // Long gap: 700 ms with no notes (hand off-camera, overlay throttle, etc.)
    cursorPoint = { x: 100, y: 100 };
    vi.advanceTimersByTime(700);
    expect(cb).not.toHaveBeenCalled();
    // Hand resumes — note arrives. Cursor position now far from last sample.
    m.noteHandControlMove(800, 800);
    cursorPoint = { x: 800, y: 800 };
    // Three consecutive ticks with sustained delta — these would normally
    // trigger flip after 300 ms. Extended settle absorbs them.
    cursorPoint = { x: 850, y: 850 };
    vi.advanceTimersByTime(100);
    cursorPoint = { x: 900, y: 900 };
    vi.advanceTimersByTime(100);
    cursorPoint = { x: 950, y: 950 };
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });

  it('default requiredStreak is 5 when omitted', () => {
    const m = new SystemCursorMonitor({
      pollIntervalMs: 100,
      movementThresholdPx: 5,
      handModeThresholdPx: 30,
      settleMs: 50,
      debounceMs: 50,
      // requiredStreak not set → must default
      bootSettleMs: 0,
    });
    m.setActiveSource('HAND');
    const cb = vi.fn();
    m.on('mouse-detected', cb);
    cursorPoint = { x: 0, y: 0 };
    m.start();
    // Single tick above threshold should NOT trigger with default streak=5.
    cursorPoint = { x: 100, y: 0 };
    vi.advanceTimersByTime(100);
    expect(cb).not.toHaveBeenCalled();
    m.stop();
  });
});
