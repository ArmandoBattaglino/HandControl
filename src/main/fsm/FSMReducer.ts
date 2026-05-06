/**
 * FSMReducer — PRD §11.9, the authoritative state machine.
 *
 * Implements `IntentHandler` from `IPCBridge.ts`. Every Intent that survives
 * IPC zod validation reaches here. The reducer:
 *   1. Notes activity on the watchdog (refreshes the panicReleaseAll backstop).
 *   2. Filters by current FSM state (e.g. PAUSED rejects everything except
 *      PAUSE_TOGGLE and PANIC_EXIT).
 *   3. Enforces per-Intent cooldowns from `COOLDOWNS_MS`.
 *   4. Enforces mode invariants (e.g. CLICK rejected during DRAGGING).
 *   5. Dispatches the side effect through the OSController / STT handle.
 *   6. Emits `fsm:state` on every authoritative transition.
 *
 * Cooldown clock: `performance.now()` — monotonic, sub-millisecond resolution,
 * unaffected by wall-clock changes. Persistence across process restarts is
 * irrelevant (cooldowns reset on every launch).
 *
 * Privacy: `DICTATE_AUDIO_CHUNK` carries a raw ArrayBuffer. We DO NOT inspect,
 * log, or echo the buffer beyond passing it to the STT handle. Per MUST-S-05
 * we never `console.log(intent)` or otherwise serialize this Intent type.
 *
 * STT integration: the STT handle is set after construction via `setSttHandle`
 * because STTService (AREA 6) is built later in the boot sequence. If the
 * handle is null when DICTATE_* arrives, we still drive the FSM transition
 * but skip the audio side-effects — useful for AREA 5 standalone testing.
 */

import type { Intent } from '@shared/intents';
import type { FsmState } from '@shared/fsm';
import { COOLDOWNS_MS } from '@shared/fsm';
import type { OSController } from '../os/OSController';
import type { Watchdog } from '../safety/Watchdog';
import type { PasswordFieldGuard } from '../safety/PasswordFieldGuard';
import type { IPCBridge } from '../ipc/IPCBridge';
import type { IntentHandler, IntentAck } from '../ipc/IPCBridge';
import type { ControlStateService } from '../control/ControlStateService';

/**
 * BUG-04 follow-up — soglia displacement per detection mouse fisico.
 * Prima di un MOVE_CURSOR, se il cursore OS differisce dalla posizione
 * dell'ultimo SetCursorPos di HandControl di >= questa quantità, l'utente
 * ha mosso il mouse fisico tra i due emit. Flip a MOUSE.
 *
 * Soglia 30 px (abbassata da 50 in dogfood): a 50 px movimenti lenti del
 * mouse fisico (5-30 px tra emit HandControl a 30 fps) NON facevano
 * scattare la detection — HandControl sovrascriveva con SetCursorPos prima
 * che il displacement si accumulasse. 30 px è sotto la soglia di un
 * movimento intenzionale tipico ma sopra il jitter OS / hand emit drift.
 */
const CURSOR_DISPLACEMENT_THRESHOLD_PX = 30;

/**
 * Handle exposed by STTService (AREA 6). FSMReducer drives audio capture
 * lifecycle through this opaque interface so we don't import STTService
 * directly (avoids smart-whisper loading during AREA 5 tests).
 */
export interface SttHandle {
  start(): void;
  stop(): void;
  pushChunk(pcm: ArrayBuffer): void;
}

/**
 * Minimal SystemCursorMonitor surface consumed by the reducer (Step 2 of
 * minimize-control-fix.md). Decoupled from the concrete class so tests don't
 * have to drag in the `electron.screen` mock just to verify the anchor call.
 */
export interface CursorMonitorHandle {
  noteHandControlMove(xPx: number, yPx: number): void;
  /** Displacement detection (BUG-04 follow-up): legge la posizione corrente
   *  del cursore OS. Il reducer la confronta con `os.getLastCursorPx()` PRIMA
   *  di emettere il prossimo MOVE_CURSOR; se il cursore è stato spostato dal
   *  mouse fisico (delta grande tra l'ultima posizione hand-driven e quella
   *  attuale), abbiamo confermato motion fisica e flippiamo a MOUSE.
   *  Optional per back-compat con test che mockano `CursorMonitorHandle`. */
  getOsCursorPos?(): { x: number; y: number } | null;
}

export class FSMReducer implements IntentHandler {
  private state: FsmState = 'IDLE';
  private lastIntentTime: Partial<Record<Intent['type'], number>> = {};
  private stt: SttHandle | null = null;
  /**
   * BUG-02 / Policy A — toast deduplication. Set true on the first Intent
   * that the MOUSE gate rejects in a given MOUSE session, reset to false
   * on every flip back to HAND. The user gets ONE toast per MOUSE-session
   * explaining how to reclaim, not one per blocked gesture (which would
   * spam the HUD given that the renderer keeps emitting at ~30 Hz).
   */
  private mouseGateToastShownInSession = false;
  private readonly debug = process.env['HANDCONTROL_LOG_LEVEL'] === 'debug';

  constructor(
    private readonly os: OSController,
    private readonly watchdog: Watchdog,
    private readonly bridge: IPCBridge,
    private readonly passwordGuard: PasswordFieldGuard,
    /**
     * Active control source. Per `cursor-control-and-state-indicator.md`
     * Step 12 (Blocco 4): when this reports MOUSE, the reducer rejects
     * MOVE_CURSOR / DRAG_START / DRAG_END with `reason: 'mouse_control_active'`
     * before any side effect. CLICK / SHORTCUT continue to fire — the user
     * may be driving the cursor with the mouse and using gestures for clicks.
     *
     * Optional in the constructor for backward-compat with existing tests
     * that build the reducer without a ControlStateService; production code
     * always passes one (see AppShell). When omitted, the gate is treated as
     * "always HAND" (no rejection).
     */
    private readonly controlState?: ControlStateService,
    /**
     * Optional anchor target for the SystemCursorMonitor. When supplied, every
     * successful MOVE_CURSOR Intent calls `cursorMonitor.noteHandControlMove`
     * with the resolved pixel coordinates from OSController. This replaces the
     * previous throttled `cursor-moved` event listener path: the FSM reducer
     * observes EVERY MOVE_CURSOR (not throttled), so the monitor's settle
     * window stays continuously refreshed and cannot starve while the user
     * makes slow, frame-by-frame hand motions (Step 2 / minimize-control-fix).
     */
    private readonly cursorMonitor?: CursorMonitorHandle,
  ) {
    // BUG-02: reset the per-session toast latch every time we ENTER MOUSE
    // mode so the user gets exactly one "mouse active" toast per session.
    if (controlState) {
      controlState.on('change', (payload) => {
        if (payload.source === 'MOUSE') {
          this.mouseGateToastShownInSession = false;
        }
      });
    }
  }

  /** Inject the STT handle. Called by AppShell after STTService is constructed. */
  setSttHandle(stt: SttHandle | null): void {
    this.stt = stt;
  }

  /** Read-only state inspection (used by tests and TrayController via AppShell). */
  getState(): FsmState {
    return this.state;
  }

  /**
   * BUG-02 round 2: force the FSM back to IDLE on a MOUSE→HAND reclaim.
   * Without this, if the user was in DICTATING when MOUSE took over, the
   * subsequent reclaim would leave the FSM stuck in DICTATING and every
   * MOVE_CURSOR would be rejected by `mode_invariant`. We don't go through
   * the dispatch path — this is an authoritative cleanup, not a user act.
   */
  forceIdle(reason: string): void {
    if (this.state !== 'IDLE') {
      // Best-effort: drop any held drag button before transitioning so we
      // never strand the OS in a held mouse-button state on reclaim.
      void this.os.panicReleaseAll();
      // Stop any in-flight STT recording so the worker doesn't transcribe
      // a half-buffer that the user can't see the result of.
      this.stt?.stop();
      this.transition('IDLE', reason);
    }
  }

  /**
   * The single entry point. Returns an `IntentAck` synchronously OR via a
   * promise; never throws. IPCBridge's last-resort firewall would catch any
   * throw and return `mode_invariant`, but the reducer's contract is to
   * return drop reasons explicitly.
   */
  async handleIntent(intent: Intent): Promise<IntentAck> {
    this.watchdog.noteActivity();

    // PAUSED is a hard wall — only PAUSE_TOGGLE and PANIC_EXIT pass.
    if (
      this.state === 'PAUSED' &&
      intent.type !== 'PAUSE_TOGGLE' &&
      intent.type !== 'PANIC_EXIT'
    ) {
      return { ok: false, reason: 'paused' };
    }

    // BUG-02 / Policy A (decision 2026-05-05, refined 2026-05-05 round 2):
    // hard gate in MOUSE mode. When the user is driving the cursor with a
    // physical pointer, hand gestures must not actuate the OS. Reclaim goes
    // through the SET_CONTROL_SOURCE RPC and NEVER reaches this reducer.
    //
    // EXCEPTIONS (intentionally allowed even in MOUSE):
    //   - PANIC_EXIT — global safety hatch; must always work.
    //   - DICTATE_STOP — cleanup intent that takes the FSM back to IDLE.
    //     Blocking it would strand the FSM in DICTATING if the flip-to-MOUSE
    //     happened mid-dictation, which would in turn block all subsequent
    //     MOVE_CURSOR by mode_invariant even after the user reclaims HAND.
    //   - DICTATE_AUDIO_CHUNK — pure buffer push; STTService.pushChunk
    //     internally drops chunks when not active. Blocking these spams the
    //     gate ~30 Hz and obscures the log without preventing any side effect.
    //
    // Everything else (MOVE_CURSOR, DRAG_*, CLICK, SHORTCUT, DICTATE_START,
    // PAUSE_TOGGLE) is rejected.
    const ALLOWED_IN_MOUSE: ReadonlySet<Intent['type']> = new Set([
      'PANIC_EXIT',
      'DICTATE_STOP',
      'DICTATE_AUDIO_CHUNK',
    ]);
    if (this.controlState && this.controlState.getSource() === 'MOUSE') {
      if (!ALLOWED_IN_MOUSE.has(intent.type)) {
        if (this.debug) {
          // eslint-disable-next-line no-console
          console.warn(
            `[bug02-fsm] gate kind=${intent.type} state=${this.state} → blocked`,
          );
        }
        // Emit toast ONCE per MOUSE session so the user understands why
        // their gestures are being ignored.
        if (!this.mouseGateToastShownInSession) {
          this.mouseGateToastShownInSession = true;
          if (this.debug) {
            // eslint-disable-next-line no-console
            console.warn('[bug02-toast] EMIT mouse-active toast');
          }
          this.bridge.emitToast({
            level: 'warn',
            message: 'Mouse attivo — fai doppio-pinch su entrambe le mani per riprendere',
            durationMs: 4000,
          });
        }
        return { ok: false, reason: 'mouse_control_active' };
      }
      // Allowed-in-MOUSE intents fall through to normal dispatch.
    }

    // Per-Intent cooldown. Only intents listed in COOLDOWNS_MS have one.
    // Absence of prior fire is treated as "infinitely long ago" so the very
    // first Intent always passes — performance.now() can be small (<1500 ms)
    // in a freshly-launched process and we'd otherwise spuriously cooldown.
    const cooldownMs = this.cooldownFor(intent.type);
    if (cooldownMs > 0) {
      const last = this.lastIntentTime[intent.type];
      if (last !== undefined) {
        const now = performance.now();
        if (now - last < cooldownMs) {
          return { ok: false, reason: 'cooldown' };
        }
      }
    }

    // Dispatch and (on success) record cooldown anchor.
    const result = await this.dispatch(intent);
    if (result.ok && cooldownMs > 0) {
      this.lastIntentTime[intent.type] = performance.now();
    }
    return result;
  }

  // -------------------------------------------------------------------

  private cooldownFor(type: Intent['type']): number {
    switch (type) {
      case 'CLICK':
        return COOLDOWNS_MS.CLICK;
      case 'SHORTCUT':
        return COOLDOWNS_MS.SHORTCUT;
      case 'DICTATE_START':
        return COOLDOWNS_MS.DICTATE;
      case 'PAUSE_TOGGLE':
        return COOLDOWNS_MS.PAUSE;
      default:
        return 0;
    }
  }

  private async dispatch(intent: Intent): Promise<IntentAck> {
    switch (intent.type) {
      case 'MOVE_CURSOR': {
        // Cursor must be frozen during DICTATING (PRD §7 mode invariant) and
        // during PAUSED (already filtered above). DRAGGING is OK — drag = move
        // with button held.
        if (this.state === 'DICTATING') {
          return { ok: false, reason: 'mode_invariant' };
        }

        // BUG-04 follow-up — DISPLACEMENT DETECTION.
        // Prima del SetCursorPos verifichiamo se il cursore OS è ancora dove
        // l'avevamo messo all'ultimo MOVE_CURSOR. Se differisce di molto (>
        // CURSOR_DISPLACEMENT_THRESHOLD_PX), l'utente ha mosso il mouse
        // fisico tra il nostro emit precedente e questo. SystemCursorMonitor
        // da solo non può rilevarlo perché HandControl sovrascrive
        // continuamente con SetCursorPos a 30 fps. Solo qui, prima di
        // sovrascrivere, possiamo "vedere" la motion fisica.
        if (this.cursorMonitor && this.controlState
            && this.controlState.getSource() === 'HAND'
            && typeof this.cursorMonitor.getOsCursorPos === 'function') {
          const osCur = this.cursorMonitor.getOsCursorPos();
          const lastSet = this.os.getLastCursorPx();
          if (osCur && lastSet) {
            const dx = osCur.x - lastSet.x;
            const dy = osCur.y - lastSet.y;
            const displacement = Math.sqrt(dx * dx + dy * dy);
            if (displacement >= CURSOR_DISPLACEMENT_THRESHOLD_PX) {
              if (this.debug) {
                // eslint-disable-next-line no-console
                console.warn(
                  `[bug04-displacement] cursor displaced ${displacement | 0}px `
                  + `(os=${osCur.x},${osCur.y} lastSet=${lastSet.x},${lastSet.y}) `
                  + `→ flip to MOUSE`,
                );
              }
              this.controlState.setSource('MOUSE', 'displacement');
              return { ok: false, reason: 'mouse_control_active' };
            }
          }
        }

        await this.os.moveCursor(intent.x, intent.y);
        // Step 2 of minimize-control-fix.md: anchor the cursor monitor on
        // EVERY successful MOVE_CURSOR (not throttled) so the settle window
        // can never starve during slow hand motion. The OSController caches
        // the resolved pixel position after each move; we read it back and
        // forward to the monitor.
        if (this.cursorMonitor) {
          const px = this.os.getLastCursorPx();
          if (px) {
            this.cursorMonitor.noteHandControlMove(px.x, px.y);
          }
        }
        // First MOVE_CURSOR while IDLE promotes us to CURSOR.
        if (this.state === 'IDLE') {
          this.transition('CURSOR', 'cursor_move');
        }
        return { ok: true };
      }

      case 'CLICK': {
        if (this.state === 'DICTATING' || this.state === 'DRAGGING') {
          return { ok: false, reason: 'mode_invariant' };
        }
        await this.os.click(intent.button);
        // CLICK does not leave a state — it's atomic. Pulse CURSOR if we
        // came in via IDLE (rare but possible if an Intent racing).
        if (this.state === 'IDLE') {
          this.transition('CURSOR', 'click_promote');
        }
        return { ok: true };
      }

      case 'DRAG_START': {
        // Drag can start from CURSOR (normal) or IDLE (race with first MOVE).
        if (this.state !== 'CURSOR' && this.state !== 'IDLE') {
          return { ok: false, reason: 'mode_invariant' };
        }
        await this.os.dragStart(intent.x, intent.y);
        this.transition('DRAGGING', 'drag_start');
        return { ok: true };
      }

      case 'DRAG_END': {
        if (this.state !== 'DRAGGING') {
          return { ok: false, reason: 'mode_invariant' };
        }
        await this.os.dragEnd(intent.x, intent.y);
        this.transition('CURSOR', 'drag_end');
        return { ok: true };
      }

      case 'SHORTCUT': {
        if (this.state === 'DICTATING' || this.state === 'DRAGGING') {
          return { ok: false, reason: 'mode_invariant' };
        }
        await this.os.sendShortcut(intent.kind);
        return { ok: true };
      }

      case 'DICTATE_START': {
        if (this.state === 'DRAGGING') {
          return { ok: false, reason: 'mode_invariant' };
        }
        // Best-effort password-field guard. If a password field is focused,
        // refuse to start dictation — matches the PRD §11.12 / FR-V-07 spirit
        // of "never paste a transcript into a password field" extended to
        // "don't even capture audio if we'd refuse to paste it."
        if (this.passwordGuard.isPasswordFieldLikelyFocused()) {
          this.bridge.emitToast({
            level: 'warn',
            message: 'Dictation blocked: password field detected',
            durationMs: 3000,
          });
          return { ok: false, reason: 'mode_invariant' };
        }
        this.transition('DICTATING', 'ptt_start');
        this.stt?.start();
        return { ok: true };
      }

      case 'DICTATE_AUDIO_CHUNK': {
        if (this.state !== 'DICTATING') {
          return { ok: false, reason: 'mode_invariant' };
        }
        // Privacy: pass through to STT, no logging.
        this.stt?.pushChunk(intent.pcm);
        return { ok: true };
      }

      case 'DICTATE_STOP': {
        if (this.state !== 'DICTATING') {
          return { ok: false, reason: 'mode_invariant' };
        }
        // STT will emit `dictate:result` asynchronously through its own
        // bridge handle; we just close the recording window here.
        this.stt?.stop();
        this.transition('IDLE', 'ptt_stop');
        return { ok: true };
      }

      case 'PAUSE_TOGGLE': {
        // PAUSE temporarily disabled by user request (2026-05-05). All
        // sources of PAUSE_TOGGLE (both-palms gesture, minimize handler,
        // tray menu, `pause_toggle` action binding) converge here, so
        // turning this into a no-op switches the whole feature off in one
        // place without having to scrub each trigger. If we somehow find
        // ourselves already in PAUSED (legacy persisted state, race), we
        // exit it and release any held modifier so the user is never stuck.
        if (this.state === 'PAUSED') {
          await this.os.panicReleaseAll();
          this.transition('IDLE', 'unpause-disabled');
        }
        return { ok: true };
      }

      case 'PANIC_EXIT': {
        await this.os.panicReleaseAll();
        this.bridge.emitToast({
          level: 'warn',
          message: 'Panic exit',
          durationMs: 2000,
        });
        // We do NOT call app.quit() here — that's AppShell's job (it owns
        // the lifecycle). AppShell wires PANIC_EXIT separately via
        // ShortcutGuard's onPanic callback if the user hits Escape.
        return { ok: true };
      }
    }
  }

  private transition(next: FsmState, reason: string): void {
    const previous = this.state;
    if (previous === next) return;
    this.state = next;
    this.bridge.emitFsmState(next, previous, reason);
  }
}
