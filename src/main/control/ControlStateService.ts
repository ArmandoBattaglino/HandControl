/**
 * ControlStateService — `cursor-control-and-state-indicator.md` Step 11 (Blocco 4).
 *
 * Authoritative holder of the active `ControlSource` (HAND or MOUSE) for the
 * whole main process. Conceptually orthogonal to `FsmState`: a (state, source)
 * tuple is the full input-mode identity (see `computeIndicatorState` in
 * `@shared/fsm`).
 *
 * Why an EventEmitter instead of a plain field on AppShell:
 *   - Multiple subscribers (FSMReducer gate, IPC bridge, tray, indicator
 *     window, ghost overlay) need to react in lockstep when the source flips.
 *   - The flip can originate from FOUR distinct sources:
 *       1. SystemCursorMonitor's `'mouse-detected'` (HAND → MOUSE)
 *       2. The renderer's reclaim gesture via the SET_CONTROL_SOURCE RPC
 *       3. Internal main-process flows (e.g. user toggles a setting)
 *       4. Tests (direct setSource on a wired instance)
 *     Centralising the writer in one tiny service keeps the read fan-out
 *     trivial: every subscriber reacts to a single 'change' event, never
 *     reaches into AppShell internals.
 *
 * Idempotency: setSource('HAND', _) when already HAND returns false and emits
 * NOTHING. The renderer's reclaim handler is allowed to fire spuriously (e.g.
 * the user accidentally double-pinches twice in fast succession) and we want
 * that to be a no-op rather than spam the indicator surfaces with redundant
 * updates.
 */

import { EventEmitter } from 'node:events';
import type { ControlSource } from '@shared/fsm';

/**
 * Payload emitted on every actual source change. Includes the prior value so
 * subscribers (e.g. ActivityLog, telemetry-style breadcrumbs) can render
 * "MOUSE → HAND (reason: rpc)" without holding their own copy.
 */
export interface ControlStateChange {
  source: ControlSource;
  previous: ControlSource;
  reason: string;
}

/**
 * ControlStateService — single source of truth for `ControlSource` in main.
 *
 * Use `.getSource()` for synchronous reads; subscribe via `.on('change', cb)`
 * for transitions. The 'change' event fires AFTER the internal state has been
 * updated, so listeners reading `getSource()` from inside their handler see
 * the new value (as expected for event-emitter conventions).
 */
export class ControlStateService extends EventEmitter {
  // Default HAND — HandControl boots in hand-control mode regardless of
  // whether the user happens to wiggle the mouse during the first 100 ms.
  // The mouse monitor's first tick will flip us if appropriate.
  private source: ControlSource = 'HAND';
  private disposed = false;

  /** Synchronous read. Always returns the current `ControlSource`. */
  getSource(): ControlSource {
    return this.source;
  }

  /**
   * Set the active source. Returns true iff the value changed (and an event
   * was emitted). Calling with the same source is a NO-OP — no event, no log.
   *
   * `reason` is an opaque short string used for diagnostic breadcrumbs only.
   * Suggested values (kept stable for log scraping): `'auto-detect'` (mouse
   * monitor), `'rpc'` (renderer reclaim), `'boot'` (initial set), `'test'`
   * (vitest harness).
   */
  setSource(source: ControlSource, reason: string): boolean {
    if (this.disposed) return false;
    if (this.source === source) return false;
    const previous = this.source;
    this.source = source;
    const payload: ControlStateChange = { source, previous, reason };
    this.emit('change', payload);
    return true;
  }

  /**
   * Tear down — drops every subscriber and marks disposed. Subsequent
   * setSource calls return false. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.removeAllListeners();
  }
}
