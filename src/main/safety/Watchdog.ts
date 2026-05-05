/**
 * Watchdog — PRD §11.13, MUST-S-08, Research C insight #4.
 *
 * Periodic safety check (default 200 ms interval per the AREA 5 spec; PRD
 * §11.13 nominally says 500 ms — we use the tighter spec from the agent
 * prompt for faster response). If a modifier has been held longer than
 * `WATCHDOG_HELD_THRESHOLD_MS` (2000 ms) without recorded activity, we force
 * a `panicReleaseAll()` and surface a toast warning.
 *
 * "Activity" is recorded by FSMReducer on every Intent (`noteActivity()`).
 * The watchdog therefore distinguishes:
 *   - Genuinely held drag with continuous MOVE_CURSOR Intents → activity is
 *     refreshed every frame, watchdog never fires. (Drags hold a mouse
 *     button, not a modifier; the heldModifiers check is what gates this.)
 *   - Stuck modifier from a prior crash or buggy code path → no activity,
 *     watchdog fires within 2.2 s.
 *
 * The watchdog also covers the corner case where `OSController.heldMouseButton`
 * is set but no Intent has arrived for >2 s (drag with frozen tracking).
 * Mouse-button release in that case is included in the panic path.
 *
 * The toast emitter is injected via `setToastEmitter` rather than via the
 * constructor because AppShell builds the bridge before the watchdog and
 * cannot wire a circular dep cleanly otherwise.
 */

import type { OSController } from '../os/OSController';
import { WATCHDOG_HELD_THRESHOLD_MS } from '@shared/fsm';

/** Default check interval — tighter than PRD §11.13's 500 ms for faster response. */
const WATCHDOG_INTERVAL_MS = 200;

/** Toast payload shape — matches IPCBridge.emitToast / shared/intents.ToastShowEventT. */
export interface ToastPayload {
  level: 'info' | 'warn' | 'error';
  message: string;
  durationMs?: number;
}

export type ToastEmitter = (toast: ToastPayload) => void;

export class Watchdog {
  private intervalHandle: ReturnType<typeof setInterval> | null = null;
  private lastActivity = 0; // performance.now() at last Intent
  private toastEmitter: ToastEmitter | null = null;
  private firing = false; // guards against re-entry while a panic is in flight

  constructor(private readonly os: OSController) {
    this.lastActivity = performance.now();
  }

  /**
   * Inject the toast emitter (typically `bridge.emitToast.bind(bridge)`).
   * Wiring is deferred so AppShell can construct the bridge before the
   * watchdog without a circular dependency.
   */
  setToastEmitter(emit: ToastEmitter): void {
    this.toastEmitter = emit;
  }

  /** Reset the activity clock — called by FSMReducer on every Intent. */
  noteActivity(): void {
    this.lastActivity = performance.now();
  }

  /** Begin periodic checks. Idempotent — calling start twice does NOT double the interval. */
  start(): void {
    if (this.intervalHandle !== null) return;
    this.intervalHandle = setInterval(() => {
      this.check();
    }, WATCHDOG_INTERVAL_MS);
  }

  /** Stop checks. Safe to call repeatedly. */
  stop(): void {
    if (this.intervalHandle === null) return;
    clearInterval(this.intervalHandle);
    this.intervalHandle = null;
  }

  /**
   * Single check pass. Public for tests; production calls go through `start()`.
   *
   * Fires panic release if EITHER:
   *   - any modifier is held AND idle > threshold, OR
   *   - any mouse button is held AND idle > threshold.
   *
   * Both conditions use the same idle threshold; "stuck mouse button" is
   * just as user-hostile as "stuck modifier" and the same fix applies.
   */
  check(): void {
    if (this.firing) return;
    const now = performance.now();
    const idle = now - this.lastActivity;
    if (idle <= WATCHDOG_HELD_THRESHOLD_MS) return;

    const heldMods = this.os.getHeldModifiers();
    const heldBtn = this.os.getHeldMouseButton();
    if (heldMods.length === 0 && heldBtn === null) return;

    // Fire-and-forget: never await inside the interval callback (would pile
    // up if releaseKey ever stalls). The os.panicReleaseAll catches its own
    // errors per-call.
    this.firing = true;
    void this.os
      .panicReleaseAll()
      .catch(() => {
        // panicReleaseAll already swallows; defensive noop here too.
      })
      .finally(() => {
        this.firing = false;
        // Also reset the activity clock so we don't loop-fire.
        this.lastActivity = performance.now();
      });

    if (this.toastEmitter !== null) {
      this.toastEmitter({
        level: 'warn',
        message: 'Watchdog: released stuck modifier(s)',
        durationMs: 3000,
      });
    }
  }
}
