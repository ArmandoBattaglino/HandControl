/**
 * ShortcutGuard — PRD §11.14, MUST-S-08.
 *
 * Registers Electron's `globalShortcut.register('Escape', ...)` to provide
 * the panic-exit safety net. When the user presses physical Escape:
 *   1. `OSController.panicReleaseAll()` runs first — clears any stuck modifier
 *      or mouse button BEFORE the app starts tearing down.
 *   2. A toast (`level:'warn'`) is emitted so the renderer (if still alive)
 *      shows a brief "Panic exit triggered" indicator.
 *   3. The injected `onPanic` callback fires (typically `app.quit()`).
 *
 * The panic release MUST run before the quit because Electron's `app.quit()`
 * tears down the Node-side panicReleaseAll path within milliseconds; if the
 * user's keyboard state has a stuck modifier at that moment, it remains
 * stuck on the host OS after the app is gone.
 *
 * Per Research C insight #3, AppShell additionally runs `panicReleaseAll()`
 * at startup (sweep). ShortcutGuard does NOT do that here — startup sweep
 * is AppShell's responsibility. This class only handles the in-flight
 * Escape hotkey.
 *
 * The toast emitter is injected via the constructor (not optional) — without
 * it the user has no visual feedback that panic exit was triggered.
 */

import { globalShortcut } from 'electron';
import type { OSController } from '../os/OSController';
import type { ToastEmitter } from './Watchdog';

const PANIC_HOTKEY = 'Escape';

export class ShortcutGuard {
  private registered = false;

  constructor(
    private readonly os: OSController,
    private readonly onPanic: () => void,
    private readonly emitToast: ToastEmitter,
  ) {}

  /**
   * Register the Escape accelerator. Safe to call once Electron's
   * `app.whenReady()` has resolved — earlier calls will reject with
   * "globalShortcut not available before app is ready".
   *
   * Returns whether registration succeeded. A false return is non-fatal —
   * the rest of the app still works, but the user has no panic key. AppShell
   * should log a warning if this returns false.
   */
  register(): boolean {
    if (this.registered) return true;
    const ok = globalShortcut.register(PANIC_HOTKEY, () => {
      this.handlePanic();
    });
    this.registered = ok;
    return ok;
  }

  /** Unregister — called from AppShell's `before-quit` and from tests. Idempotent. */
  unregister(): void {
    if (!this.registered) return;
    try {
      globalShortcut.unregister(PANIC_HOTKEY);
    } catch {
      // Best-effort; if Electron is already shutting down this can throw.
    }
    this.registered = false;
  }

  /**
   * Internal handler. Order is load-bearing:
   *   1. Panic release FIRST so modifiers come up before anything else.
   *   2. Toast SECOND so the renderer (if alive) can flash the warning.
   *   3. Quit callback LAST so the app gets to shut down cleanly.
   *
   * Public so tests can simulate the Escape press without a real Electron
   * `globalShortcut` callback.
   */
  handlePanic(): void {
    // Fire-and-forget the panic release; we do not block the quit path on it.
    // panicReleaseAll itself swallows individual failures.
    void this.os.panicReleaseAll().catch(() => {
      /* swallowed inside panicReleaseAll */
    });
    try {
      this.emitToast({
        level: 'warn',
        message: 'Panic exit triggered',
        durationMs: 2000,
      });
    } catch {
      // If the bridge / window is already torn down, emitToast may throw —
      // we still want to quit, so swallow.
    }
    try {
      this.onPanic();
    } catch {
      // If the quit callback itself throws, the user has bigger problems.
      // Swallow rather than crash inside the global accelerator callback.
    }
  }
}
