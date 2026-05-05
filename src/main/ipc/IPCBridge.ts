// HandControl — IPCBridge (PRD §11.8, MUST-S-04).
//
// Sole owner of the main-side IPC surface. For every Intent channel registered
// in `IPC_INTENT_CHANNELS`, IPCBridge:
//   1. Validates the incoming payload with the discriminated-union zod schema
//      `IntentSchema` from `@shared/intents`. On failure: returns
//      `{ ok: false, reason: 'invalid_payload' }` and logs ONLY the failing
//      field paths — never the payload itself (could contain audio PCM).
//   2. Dispatches the validated Intent to the injected `IntentHandler`
//      (the FSMReducer in production; a stub in tests / boot).
//   3. Catches any handler exception and returns
//      `{ ok: false, reason: 'mode_invariant' }`. Handlers MUST NOT throw in
//      practice — this is a last-resort firewall so a renderer can't crash
//      the main process by hitting an unexpected code path.
//
// Reverse-channel emitters (`emitFsmState`, `emitToast`, `emitDictateResult`,
// `emitSettingsUpdated`) push events to the attached BrowserWindow's
// webContents. These are the ONLY surfaces the main may use to send data to
// the renderer; FSMReducer / STTService / SettingsStore call through here.
//
// Privacy invariant (DEC-016 / MUST-S-04 / MUST-S-05):
//   - `emitDictateResult` accepts `{ success, error? }` only — the payload
//     shape is enforced by TypeScript at the call site. NEVER include
//     transcript text. The caller (STTService) is responsible for not
//     constructing a result object with a transcript field.

import { ipcMain, BrowserWindow } from 'electron';
import { IntentSchema, type Intent } from '@shared/intents';
import { IPC_INTENT_CHANNELS, IPC_EVENT_CHANNELS } from '@shared/ipc-channels';

/**
 * Standard ack returned by every Intent handler. Matches `IntentAck` in
 * `src/shared/intents.ts`. Keep this union identical to the zod schema there.
 */
export type IntentAck =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'invalid_payload'
        | 'cooldown'
        | 'mode_invariant'
        | 'paused'
        // Mouse Control auto-detect (Blocco 4): MOVE_CURSOR / DRAG_* drop
        // when ControlStateService reports MOUSE.
        | 'mouse_control_active';
    };

/**
 * Contract that the FSMReducer (AREA 5) implements. The reducer is responsible
 * for cooldowns, mode invariants, and dispatching to OSController. It MUST NOT
 * throw — return `{ ok: false, reason: ... }` for any drop case.
 */
export interface IntentHandler {
  handleIntent(intent: Intent): Promise<IntentAck> | IntentAck;
}

export class IPCBridge {
  private window: BrowserWindow | null = null;

  constructor(private readonly handler: IntentHandler) {}

  /** Bind the BrowserWindow that reverse-channel emitters target. */
  attachWindow(window: BrowserWindow): void {
    this.window = window;
  }

  /**
   * Register `ipcMain.handle` for every Intent channel. Idempotent only if you
   * call `dispose()` first — Electron throws on duplicate registration.
   */
  registerIntentHandlers(): void {
    const channels = Object.values(IPC_INTENT_CHANNELS);
    for (const channel of channels) {
      ipcMain.handle(channel, async (_event, payload): Promise<IntentAck> => {
        const parsed = IntentSchema.safeParse(payload);
        if (!parsed.success) {
          // Log ONLY the failing field paths — payload may contain PCM audio
          // or other sensitive data and MUST NOT appear in logs.
          const fields = parsed.error.issues
            .map((issue) => issue.path.join('.') || '<root>')
            .join(', ');
          console.warn(`[IPCBridge] invalid_payload on channel ${channel}: ${fields}`);
          return { ok: false, reason: 'invalid_payload' };
        }
        try {
          const result = await Promise.resolve(this.handler.handleIntent(parsed.data));
          return result;
        } catch (err) {
          // Last-resort firewall. Handlers should not throw; if they do, do
          // not leak internal error details to the renderer.
          const message = err instanceof Error ? err.message : 'unknown';
          console.error(`[IPCBridge] handler error on ${channel}: ${message}`);
          return { ok: false, reason: 'mode_invariant' };
        }
      });
    }
  }

  // ---- Reverse-channel emitters (main -> renderer) -----------------------

  /** Emit `fsm:state` after every authoritative FSM transition. */
  emitFsmState(state: string, previous: string, reason: string): void {
    this.window?.webContents.send(IPC_EVENT_CHANNELS.FSM_STATE, { state, previous, reason });
  }

  /** Emit a user-facing toast notification. */
  emitToast(toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }): void {
    this.window?.webContents.send(IPC_EVENT_CHANNELS.TOAST_SHOW, toast);
  }

  /**
   * Emit `dictate:result`. INVARIANT (DEC-016 / MUST-S-04 / MUST-S-05): the
   * `result` shape is `{ success, error? }` only. The caller (STTService) is
   * responsible for never constructing a result with a transcript field —
   * TypeScript prevents accidental additions, and the privacy unit test in
   * `IPCBridge.test.ts` confirms the wire payload contains zero transcript-like keys.
   */
  emitDictateResult(result: { success: boolean; error?: string }): void {
    this.window?.webContents.send(IPC_EVENT_CHANNELS.DICTATE_RESULT, result);
  }

  /** Emit `settings:updated` after SettingsStore persists a change. */
  emitSettingsUpdated(settings: unknown): void {
    this.window?.webContents.send(IPC_EVENT_CHANNELS.SETTINGS_UPDATED, { settings });
  }

  /** Tear down all `ipcMain.handle` registrations. Used in tests + on quit. */
  dispose(): void {
    const channels = Object.values(IPC_INTENT_CHANNELS);
    for (const channel of channels) {
      ipcMain.removeHandler(channel);
    }
  }
}
