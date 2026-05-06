/**
 * SystemCursorMonitor — `cursor-control-and-state-indicator.md` Step 7 (Blocco 4).
 *
 * Polls the OS cursor position via `screen.getCursorScreenPoint()` at a low
 * cadence (default 100 ms = 10 Hz). When the cursor moves more than
 * `movementThresholdPx` between two consecutive polls AND HandControl has not
 * just emitted a `MOVE_CURSOR` (within `settleMs` ms), we emit a
 * `'mouse-detected'` event. The single consumer (AppShell) flips the
 * `ControlStateService` to MOUSE in response.
 *
 * Why two timers (settle + debounce) and one threshold:
 *
 *   - movementThresholdPx (default 5 px)
 *       Rounds away sub-pixel jitter from physical pointers (high-DPI mice,
 *       Surface trackpads, OS smoothing). Below this we treat the cursor as
 *       stationary.
 *
 *   - settleMs (default 50 ms)
 *       After HandControl moves the cursor itself, the OS may take a frame to
 *       settle to the requested pixel — Windows pointer ballistics, multi-
 *       monitor scaling, vsync. If we polled and saw "the cursor moved 7 px
 *       since last poll" and that 7 px came from OUR own moveCursor, we'd
 *       declare MOUSE-detected the moment the user starts using HandControl.
 *       The settle window is the post-self-move grace period: any delta
 *       observed within `settleMs` of a `noteHandControlMove(...)` call is
 *       attributed to HandControl, not the user.
 *
 *   - debounceMs (default 200 ms)
 *       Floors the rate of `'mouse-detected'` events. A single physical bump
 *       can ripple across two or three poll samples (e.g. cursor moves 30 px,
 *       takes 200 ms to come to rest); we want exactly one transition into
 *       MOUSE per logical "user wiggled the mouse", not a stream.
 *
 * NEVER emits any user-identifying data. Coordinates are screen pixels of the
 * primary display — the same data we already broadcast through the cursor-
 * feedback overlay (`OSEvent.kind === 'cursor-moved'`). No timing of when the
 * user uses the mouse is logged either; the monitor purely emits an event for
 * the in-process subscriber.
 *
 * Lifecycle:
 *   - Construct freely (no Electron deps wired until `start()`).
 *   - `start()` reads the initial cursor point and arms `setInterval`.
 *   - `stop()` clears the interval and resets the sampled position so the
 *     next `start()` is a fresh sample (no spurious detection on resume).
 *   - `dispose()` is `stop()` + idempotent. Future `start()` calls after
 *     dispose are NO-ops (similar pattern to OSController).
 */

import { screen } from 'electron';
import { EventEmitter } from 'node:events';

export interface SystemCursorMonitorOpts {
  /** Polling cadence. Default 100 ms = 10 Hz. */
  pollIntervalMs?: number;
  /** Pixel delta above which we consider the cursor to have actually moved. Default 5. */
  movementThresholdPx?: number;
  /** Window after a HandControl-emitted move during which detections are suppressed. Default 200 ms (BUG-01). */
  settleMs?: number;
  /** Minimum interval between consecutive `'mouse-detected'` emissions. Default 200 ms. */
  debounceMs?: number;
  /**
   * Asymmetric threshold used while ControlSource === 'HAND' (Step 3 of
   * minimize-control-fix.md). Larger than `movementThresholdPx` so small
   * stray OS-cursor jumps do not spuriously flip back to MOUSE. Default 50 (BUG-01).
   */
  handModeThresholdPx?: number;
  /**
   * BUG-01 (streak detection): how many CONSECUTIVE ticks must report
   * `delta > effectiveThreshold` (and outside settle/debounce) before we
   * actually emit `'mouse-detected'`. Single-tick spikes — caused by
   * third-party software (FancyZones, OEM mouse drivers, hover-magnet,
   * snap-to-button) that nudge the cursor by 30–100 px in a single OS event
   * — are filtered out because the next tick observes the cursor at rest
   * and the streak resets to 0.
   *
   * Default 3 → at 100 ms poll, a real physical-mouse motion needs ~300 ms
   * of sustained activity to flip to MOUSE. Trade-off: latency to enter
   * MOUSE goes from ~100 ms to ~300 ms, deemed acceptable. The reverse
   * direction (MOUSE→HAND via reclaim) is unaffected, it goes through the
   * SET_CONTROL_SOURCE RPC, not through this monitor.
   */
  requiredStreak?: number;
  /**
   * BUG-01 round 4: extended settle window armed automatically on `start()`
   * to give the user a few seconds to bring the hand into frame before
   * the monitor starts judging. Default 3000 ms. Tests typically pass 0
   * to disable it and assert detection on the very first tick.
   */
  bootSettleMs?: number;
  /**
   * BUG-04 follow-up: pixel-delta in un singolo tick che bypassa
   * settle/streak/debounce. Un movimento di mouse fisico molto deciso
   * (≥ 200 px in 100 ms = ~2000 px/s) non può essere prodotto da
   * HandControl (cursor coasting si ferma a 200 ms × velocity moderata) né
   * da hand-resume burst (calibrato in pixel piccoli). Default 200 px.
   *
   * Senza questo override, finché HandControl emette MOVE_CURSOR a 30 fps
   * il `lastHandMoveAt` si aggiorna ogni 33 ms, `inSettle=true` quasi
   * sempre, e il mouse fisico non viene mai rilevato. Sintomo riportato
   * dall'utente: "il movimento del mouse non viene più rilevato".
   */
  magnitudeOverridePx?: number;
}

/** Active control source — drives the asymmetric threshold selection in `tick`. */
export type ActiveSource = 'HAND' | 'MOUSE';

/** Payload carried on the `'mouse-detected'` event. */
export interface MouseDetectedPayload {
  /** X pixel of the OS cursor at the moment of detection. */
  xPx: number;
  /** Y pixel of the OS cursor at the moment of detection. */
  yPx: number;
  /** Pixel delta from the previous sample that triggered the detection. */
  deltaPx: number;
}

/**
 * SystemCursorMonitor — polled detector for physical mouse activity.
 *
 * Emits `'mouse-detected'` with `MouseDetectedPayload`. Use `.on('mouse-detected', cb)`.
 */
export class SystemCursorMonitor extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private lastSampledPos: { x: number; y: number } | null = null;
  private lastHandMoveAt = 0;
  private lastEmitAt = 0;
  private disposed = false;
  /**
   * One-shot extended settle window — used by AppShell on a MOUSE→HAND
   * reclaim transition. The default `settleMs` (50 ms) is too short to
   * cover the gap between the reclaim RPC firing and the user actually
   * moving their hand to produce a real `cursor-moved` event from
   * OSController. Without this, the very next `tick()` would compare the
   * stale `lastSampledPos` against the current OS cursor and re-flip back
   * to MOUSE within 200 ms — making the reclaim invisible (Bug A).
   *
   * Set via `extendSettleOnce(extraMs)`. Treated as an absolute timestamp
   * (Date.now()-based deadline). When `Date.now() < oneShotExtendedSettleUntil`
   * the tick suppresses detection regardless of the regular `settleMs`
   * window. Reset to 0 once the window has elapsed.
   */
  private oneShotExtendedSettleUntil = 0;

  /**
   * BUG-01 streak detector. Counts CONSECUTIVE ticks observed above the
   * effective threshold. Reset to 0 in every other tick branch (delta
   * below threshold, in-settle, in-debounce, post-emit, on noteHandControlMove).
   * Emits `'mouse-detected'` only once it reaches `requiredStreak`.
   */
  private suspicionStreak = 0;

  private readonly poll: number;
  private readonly thresh: number;
  private readonly settle: number;
  private readonly debounce: number;
  private readonly handThreshold: number;
  private readonly requiredStreak: number;
  private readonly bootSettleMs: number;
  private readonly magnitudeOverride: number;
  private readonly debug: boolean;

  /**
   * Active control source — when 'HAND' the asymmetric `handThreshold` applies
   * (Step 3 / minimize-control-fix.md). Defaults to 'HAND' so the monitor's
   * very first tick after start() is conservative. AppShell pushes the real
   * value via `setActiveSource` on every ControlStateService change.
   */
  private currentSource: ActiveSource = 'HAND';

  constructor(opts: SystemCursorMonitorOpts = {}) {
    super();
    this.poll = opts.pollIntervalMs ?? 100;
    this.thresh = opts.movementThresholdPx ?? 5;
    // BUG-01: defaults bumped 50→200 ms (settle) and 30→50 px (handThreshold)
    // and added requiredStreak=3 to filter single-tick spikes.
    this.settle = opts.settleMs ?? 200;
    this.debounce = opts.debounceMs ?? 200;
    this.handThreshold = opts.handModeThresholdPx ?? 80;
    // BUG-01 round 4 (2026-05-05 dogfood): default streak bumped 3 → 5.
    // 3 ticks (300ms) was still flipping spuriously when the user paused
    // mid-gesture or the hand briefly went out of frame and came back —
    // any 300ms catch-up burst would trip it. 5 ticks (500ms) needs sustained
    // motion that a real physical-mouse user always produces but a tracking
    // resume burst rarely sustains.
    this.requiredStreak = Math.max(1, opts.requiredStreak ?? 8);
    this.bootSettleMs = Math.max(0, opts.bootSettleMs ?? 3000);
    // BUG-04 follow-up: override per movimenti grandi. Default 200 px in
    // un singolo tick → flip immediato a MOUSE.
    this.magnitudeOverride = Math.max(50, opts.magnitudeOverridePx ?? 200);
    this.debug = process.env['HANDCONTROL_LOG_LEVEL'] === 'debug';
  }

  /**
   * BUG-04 follow-up — leggi la posizione corrente del cursore OS.
   * Usato dal FSMReducer per il displacement check pre-MOVE_CURSOR.
   * Returns null se Electron's screen module non è disponibile (raro,
   * solo in teardown / test mock).
   */
  getOsCursorPos(): { x: number; y: number } | null {
    if (this.disposed) return null;
    try {
      const p = screen.getCursorScreenPoint();
      return { x: p.x, y: p.y };
    } catch {
      return null;
    }
  }

  /**
   * Update the active control source so subsequent ticks pick the right
   * threshold (Step 3 / minimize-control-fix.md). Idempotent.
   */
  setActiveSource(source: ActiveSource): void {
    if (this.disposed) return;
    this.currentSource = source;
  }

  /**
   * Note that HandControl just emitted a MOVE_CURSOR (or similar self-move).
   * Two effects:
   *   1. Updates `lastHandMoveAt` so subsequent ticks within `settleMs`
   *      attribute any observed delta to us, not the user.
   *   2. Snaps `lastSampledPos` to the requested pixel so the very next tick
   *      doesn't see a stale baseline and over-attribute the gap.
   *
   * Coordinates are screen pixels of the primary display (matching what
   * `OSController.moveCursor` resolves them to before calling nut-js).
   */
  noteHandControlMove(xPx: number, yPx: number): void {
    if (this.disposed) return;
    const now = Date.now();
    const ageSinceLast = this.lastHandMoveAt ? now - this.lastHandMoveAt : -1;
    // BUG-01 hand-resume guard: if more than `settle` ms have elapsed since the
    // last note, the user just RESUMED hand tracking after a gap — typical
    // causes: hand briefly off-camera, MediaPipe inference stutter, app
    // minimized to overlay (renderer rAF throttled), brief gesture in a
    // non-CURSOR mode (DICTATING / PAUSED). After such a gap the very next
    // tick observes a HUGE delta between the stale `lastSampledPos` and the
    // new cursor position. Without this guard the streak detector then
    // counts that resume burst as physical-mouse motion and flips spuriously.
    //
    // Fix: after a gap, arm a one-shot extended settle window (max(settle*4, 1000)ms)
    // so the next 1-2 ticks are absorbed regardless of delta. Subsequent
    // notes within `settle` ms keep the regular path (no extension needed).
    const isGap = ageSinceLast > this.settle;
    if (isGap) {
      // BUG-01 round 4: settle is now PROPORTIONAL to the gap. A 1 s gap
      // gets 1 s of grace; a 30 s gap gets 5 s (cap). The previous fixed
      // 1 s window was too tight for long gaps where the catch-up
      // trajectory lasts multiple seconds (observed in dogfood: 27 s gap
      // followed by sustained delta for ~2 s before stabilising → flip).
      const extra = Math.min(Math.max(ageSinceLast, 1000), 5000);
      this.oneShotExtendedSettleUntil = now + extra;
      if (this.debug) {
        // eslint-disable-next-line no-console
        console.warn(
          `[bug01-monitor] gap=${ageSinceLast}ms detected — arming extended settle ${extra}ms`,
        );
      }
    }
    this.lastHandMoveAt = now;
    this.lastSampledPos = { x: xPx, y: yPx };
    // BUG-01: any HandControl-emitted move resets streak — we KNOW this
    // observation is ours, no suspicion of physical mouse activity.
    this.suspicionStreak = 0;
  }

  /**
   * Extend the settle window for the next `extraMs` milliseconds. Used by
   * AppShell on a MOUSE→HAND reclaim transition (Bug A) to give the user
   * time to actually move their hand and produce a real cursor-moved event
   * before the monitor's normal threshold-based detection arms again.
   *
   * Idempotent and one-shot: each call sets an absolute deadline at
   * `Date.now() + extraMs`; subsequent calls overwrite the deadline.
   * The window expires automatically once the deadline passes — there is
   * no need to call a "clear" companion.
   */
  extendSettleOnce(extraMs: number): void {
    if (this.disposed) return;
    this.oneShotExtendedSettleUntil = Date.now() + extraMs;
  }

  /** Begin polling. Idempotent: a second call while running is a no-op. */
  start(): void {
    if (this.disposed) return;
    if (this.timer !== null) return;
    // Read the initial position so the first tick has a baseline. If we
    // skipped this and the user moved the mouse before the second tick, we'd
    // mis-attribute the entire trip as a single detection. With the baseline
    // captured at start(), the first tick measures motion since start().
    try {
      const p = screen.getCursorScreenPoint();
      this.lastSampledPos = { x: p.x, y: p.y };
    } catch {
      // `screen.getCursorScreenPoint` requires app.whenReady. If start() is
      // called too early (shouldn't happen in normal flow — AppShell awaits
      // app.whenReady) we leave lastSampledPos null and let the first tick
      // initialize it.
      this.lastSampledPos = null;
    }
    // BUG-01: seed lastHandMoveAt to "now" and arm an extended settle so
    // the very first ticks after start() do not flip to MOUSE before the
    // user has had a chance to bring the hand into frame. Without this, on
    // some boots the monitor's first tick observes whatever cursor motion
    // is happening (mouse near top-left from when the user clicked the app)
    // and the streak detector accumulates instantly.
    const now = Date.now();
    this.lastHandMoveAt = now;
    this.suspicionStreak = 0;
    if (this.bootSettleMs > 0) {
      this.oneShotExtendedSettleUntil = now + this.bootSettleMs;
    }
    this.timer = setInterval(() => this.tick(), this.poll);
    // Don't keep the event loop alive on this timer alone. The Electron main
    // process has the BrowserWindow + tray references that own the lifetime.
    // Without unref, an orphaned monitor (e.g. test that forgets to stop)
    // would prevent process exit.
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  /** Stop polling. Safe to call when not running. */
  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    // Reset so a subsequent start() doesn't compare against a stale sample.
    this.lastSampledPos = null;
  }

  /** Whether the polling loop is currently armed. */
  isRunning(): boolean {
    return this.timer !== null;
  }

  /**
   * Tear down — stops the timer, removes all listeners, marks disposed.
   * After dispose, `start()` is a no-op. Safe to call multiple times.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.removeAllListeners();
  }

  // ---- Internal ----------------------------------------------------------

  /**
   * One poll tick. Runs at `pollIntervalMs` cadence while started. Read the
   * current cursor; if no baseline exists, just store. Else compute pixel
   * delta vs baseline; if above threshold AND outside settle window AND
   * outside debounce window, emit. Always update baseline at the end so the
   * next tick measures from THIS sample (not from the stale start point).
   */
  private tick(): void {
    if (this.disposed) return;
    let cur: { x: number; y: number };
    try {
      const p = screen.getCursorScreenPoint();
      cur = { x: p.x, y: p.y };
    } catch {
      // Defensive: if Electron's screen module isn't available for any reason
      // (process tearing down, mocked in tests), skip this tick rather than
      // surfacing the throw to the timer.
      return;
    }
    const prev = this.lastSampledPos;
    if (prev === null) {
      this.lastSampledPos = cur;
      return;
    }
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    // Cheap floored Euclidean (sqrt is fine — runs at most every 100 ms).
    const delta = Math.sqrt(dx * dx + dy * dy);
    // Asymmetric threshold (Step 3 / minimize-control-fix.md). Larger window
    // when the user is currently in HAND control: tolerate stray OS-cursor
    // jumps from notifications, hover, OS smoothing. The MOUSE threshold
    // remains tight so the user can return to fine-grained mouse use without
    // delay once they've decided to take over.
    const effectiveThreshold = this.currentSource === 'HAND'
      ? this.handThreshold
      : this.thresh;
    const now = Date.now();
    const inRegularSettle = now - this.lastHandMoveAt < this.settle;
    const inExtendedSettle = now < this.oneShotExtendedSettleUntil;
    const inSettle = inRegularSettle || inExtendedSettle;
    // Once the extended window has elapsed, clear it so future ticks fall
    // back to the normal settle path with no extra cost.
    if (!inExtendedSettle && this.oneShotExtendedSettleUntil !== 0) {
      this.oneShotExtendedSettleUntil = 0;
    }
    const inDebounce = now - this.lastEmitAt < this.debounce;
    const aboveThreshold = delta > effectiveThreshold;

    // BUG-01 logging policy: log only ticks that are "interesting" — a tick
    // that's both above threshold AND outside settle/debounce, OR a tick
    // that holds an in-flight streak. We deliberately do NOT log every
    // sub-threshold tick or every in-settle tick: at 10 Hz across a long
    // session that's noise, and synchronous stdout writes under
    // `concurrently` were observed to backpressure the renderer.
    if (this.debug && ((aboveThreshold && !inSettle && !inDebounce) || this.suspicionStreak > 0)) {
      // eslint-disable-next-line no-console
      console.info(
        `[bug01-monitor] delta=${delta.toFixed(1)} thr=${effectiveThreshold} ` +
        `src=${this.currentSource} streak=${this.suspicionStreak} ` +
        `inSettle=${inSettle} inDebounce=${inDebounce} ` +
        `sinceMove=${Math.floor(now - this.lastHandMoveAt)}ms`,
      );
    }

    // BUG-04 follow-up: magnitude override. Un movimento di mouse fisico
    // molto deciso (delta >= magnitudeOverride in un tick) bypassa
    // settle/streak/debounce e flippa subito a MOUSE. Necessario perché
    // con il fix open_palm/thumbs_up emit cursor + cursor coasting,
    // HandControl può tenere `lastHandMoveAt` recente quasi sempre,
    // facendo `inSettle=true` perpetuo e impedendo il flip al mouse.
    if (delta >= this.magnitudeOverride && !inDebounce) {
      this.lastEmitAt = now;
      this.suspicionStreak = 0;
      if (this.debug) {
        // eslint-disable-next-line no-console
        console.warn(
          `[bug01-monitor] EMIT mouse-detected (magnitude override) `
          + `delta=${delta.toFixed(1)} >= ${this.magnitudeOverride} `
          + `prev=(${prev.x},${prev.y}) cur=(${cur.x},${cur.y})`,
        );
      }
      const payload: MouseDetectedPayload = {
        xPx: cur.x,
        yPx: cur.y,
        deltaPx: delta,
      };
      this.emit('mouse-detected', payload);
      this.lastSampledPos = cur;
      return;
    }

    // BUG-01 streak detection: only suspicious ticks (above threshold AND
    // outside settle/debounce) count toward the streak. Everything else
    // resets it. A real physical-mouse motion produces sustained ticks
    // above threshold (≥ requiredStreak); a single stray OS-cursor jump
    // (FancyZones, OEM, hover-magnet) produces ONE tick then the cursor
    // is at rest → streak resets to 0.
    if (aboveThreshold && !inSettle && !inDebounce) {
      this.suspicionStreak++;
      if (this.suspicionStreak >= this.requiredStreak) {
        this.lastEmitAt = now;
        this.suspicionStreak = 0;
        if (this.debug) {
          // eslint-disable-next-line no-console
          console.warn(
            `[bug01-monitor] EMIT mouse-detected delta=${delta.toFixed(1)} ` +
            `prev=(${prev.x},${prev.y}) cur=(${cur.x},${cur.y})`,
          );
        }
        const payload: MouseDetectedPayload = {
          xPx: cur.x,
          yPx: cur.y,
          deltaPx: delta,
        };
        this.emit('mouse-detected', payload);
      }
    } else {
      // Any non-suspicious tick (sub-threshold delta, in-settle, in-debounce)
      // breaks the streak. This is the load-bearing line for BUG-01: a single
      // stray cursor jump from a third-party app produces ONE suspicious tick
      // followed by sub-threshold ticks → streak collapses → no emit.
      this.suspicionStreak = 0;
    }
    // Always update baseline — even when we suppressed (settle/debounce) so
    // the NEXT tick's delta is measured from where the cursor really is now.
    this.lastSampledPos = cur;
  }
}
