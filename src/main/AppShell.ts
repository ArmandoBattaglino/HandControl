/**
 * AppShell — PRD §11.17. The top-level wiring for the Electron main process.
 *
 * Constructs the 8 AREA-5 components in dependency order and binds them to
 * Electron's lifecycle events. Re-exported through `src/main/index.ts` so the
 * Electron entry point is a 2-line file.
 *
 * Construction order (matters):
 *   1. SettingsStore — pure, no Electron deps; everyone else may consume.
 *   2. PasswordFieldGuard — pure (lazy koffi).
 *   3. OSController — created BEFORE first input is possible.
 *      `panicReleaseAll()` startup sweep runs immediately (Research C #3).
 *   4. IPCBridge with a placeholder handler — registered before BrowserWindow
 *      creation so no race exists.
 *   5. Watchdog (constructed but not started yet — needs the toast emitter).
 *   6. FSMReducer — wires os + watchdog + bridge + passwordGuard.
 *   7. Replace bridge handler with FSMReducer (handler is read on every IPC
 *      invoke — we cannot replace it after registration unless we re-create
 *      the bridge; we simply construct the bridge AFTER the reducer).
 *      Implementation note: we delay `bridge.registerIntentHandlers()` until
 *      after the reducer exists.
 *   8. ShortcutGuard with onPanic = quit.
 *   9. TrayController.
 *  10. BrowserWindow + reverse-channel emitters (CSP via webRequest).
 *  11. Process-level safety hooks: uncaughtException / SIGINT / before-quit.
 *
 * Lifecycle invariants:
 *   - Every quit codepath calls `os.panicReleaseAll()` synchronously-ish
 *     (it's async but each release is sub-ms on Windows — we await with a
 *     short timeout in lifecycle handlers).
 *   - Window minimize, when `backgroundMode === false`, dispatches a
 *     synthetic PAUSE_TOGGLE to the reducer (FR-P-07).
 *   - The startup sweep in step 3 cleans up any modifier state left by a
 *     previously crashed run (Research C insight #3).
 */

import { app, BrowserWindow, session, ipcMain, dialog, shell, screen, globalShortcut } from 'electron';
import * as path from 'node:path';
import { IPC_RPC_CHANNELS, IPC_EVENT_CHANNELS, IPC_GHOST_CHANNELS } from '@shared/ipc-channels';
import { IPCBridge } from './ipc/IPCBridge';
import type { IntentHandler, IntentAck } from './ipc/IPCBridge';
import type { Intent } from '@shared/intents';
import { OSController } from './os/OSController';
import { Watchdog } from './safety/Watchdog';
import { ShortcutGuard } from './safety/ShortcutGuard';
import { PasswordFieldGuard } from './safety/PasswordFieldGuard';
import { SettingsStore } from './settings/SettingsStore';
import { TrayController, type TrayDisplayState } from './tray/TrayController';
import { FSMReducer } from './fsm/FSMReducer';
import { STTService } from './stt/STTService';
import { GhostOverlayWindow } from './ghost/GhostOverlayWindow';
import { decideMinimizeAction, decideRestoreAction } from './ghost/background-policy';
import { GlobalCursorFeedbackWindow } from './feedback/GlobalCursorFeedbackWindow';
import { ActionLogger } from './actions/ActionLogger';
import { ActionExecutor, defaultSpawn } from './actions/ActionExecutor';
import { ActionDescriptor } from '@shared/bindings';
import { z } from 'zod';
import type { FsmState, ControlSource, IndicatorState } from '@shared/fsm';
import { computeIndicatorState } from '@shared/fsm';
import { ControlStateService } from './control/ControlStateService';
import { SystemCursorMonitor } from './cursor/SystemCursorMonitor';
import { StateIndicatorWindow } from './indicator/StateIndicatorWindow';

const DEV_URL = process.env['HANDCONTROL_DEV_URL'];

/**
 * One-shot guard so the "minimize = pause" tip toast is shown at most once
 * per app session. Default `backgroundMode` is `false` for security
 * (DEC-023 / SECURITY_AUDIT_V2): minimizing pauses tracking. Without the
 * tip the user could think the app froze. Module-scope state implicitly
 * resets at process exit — exactly the lifetime we want.
 */
let pauseTipShown = false;

// Ghost-frame payload schema (SECURITY_AUDIT_V2 LOW-2). The renderer's
// `pushGhostFrame` (AppRoot.ts) emits `[x, y]` 2-tuples per landmark — see
// `result.landmarks.map((hand) => hand.map((pt) => [pt.x, pt.y]))`. We bound
// each axis to ≤4 hands × ≤21 landmarks. Only structurally-valid frames are
// forwarded to the ghost; malformed payloads from a hijacked renderer are
// dropped silently (no log, no echo).
const GhostLandmark = z.tuple([z.number(), z.number()]);
const GhostLandmarksFrame = z.array(z.array(GhostLandmark).max(21)).max(4);

const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

function installCspHeaders(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...(details.responseHeaders ?? {}) };
    for (const key of Object.keys(responseHeaders)) {
      if (key.toLowerCase() === 'content-security-policy') {
        delete responseHeaders[key];
      }
    }
    responseHeaders['Content-Security-Policy'] = [CSP_POLICY];
    callback({ responseHeaders });
  });
}

/**
 * Translates the FsmState union into the smaller TrayDisplayState space.
 * IDLE / CURSOR / CLICKING / DRAGGING all surface as "active" or "idle"
 * per MUST-S-07 (camera-on for active states).
 */
function fsmToTray(state: FsmState): TrayDisplayState {
  switch (state) {
    case 'CURSOR':
    case 'CLICKING':
    case 'DRAGGING':
      return 'active';
    case 'DICTATING':
      return 'dictating';
    case 'PAUSED':
      return 'paused';
    case 'IDLE':
      return 'idle';
  }
}

/**
 * Translates the IndicatorState (FSM × ControlSource projection) into the
 * tray's display space. Ensures the tray, HUD banner, and mini-overlay all
 * read the same value — AC-5.4 "no drift" invariant. 'Hand Control' maps to
 * 'active' so users in the cursor-driving state get the same tray glyph as
 * before Blocco 6 introduced the projection.
 */
function indicatorToTray(state: IndicatorState): TrayDisplayState {
  switch (state) {
    case 'Hand Control':
      return 'active';
    case 'Mouse Control':
      return 'mouse';
    case 'Paused':
      return 'paused';
    case 'Dictating':
      return 'dictating';
  }
}

/**
 * Pre-handler placeholder used between bridge construction and FSMReducer
 * being injected. Should never actually be called — we register handlers
 * only after the reducer exists.
 */
class NullHandler implements IntentHandler {
  handleIntent(_intent: Intent): IntentAck {
    return { ok: false, reason: 'mode_invariant' };
  }
}

/**
 * Build a synthetic PAUSE_TOGGLE Intent for the minimize-pauses-tracking
 * behavior (FR-P-07). Sent through the FSMReducer directly (not via IPC) so
 * no zod round-trip is needed for an internally-generated event.
 */
function syntheticPauseToggle(): Intent {
  return { type: 'PAUSE_TOGGLE' };
}

/**
 * Top-level boot. Returns once `app.whenReady()` resolves and the window
 * has been created. Errors propagate to the caller (which logs and rethrows
 * to surface a startup crash).
 */
export async function bootstrap(): Promise<void> {
  await app.whenReady();
  console.log('[main] HandControl main starting');

  installCspHeaders();

  // 1. Settings.
  const settingsStore = new SettingsStore();

  // 2. Password-field guard.
  const passwordGuard = new PasswordFieldGuard();

  // 3. OSController + startup sweep (Research C insight #3).
  const os = new OSController();
  try {
    await os.panicReleaseAll();
  } catch {
    // panicReleaseAll already swallows; defensive noop.
  }

  // 4. IPCBridge with placeholder handler — replaced once reducer is built.
  // We use a mutable handler holder so the bridge can dispatch through the
  // same instance that gets the FSMReducer assigned to it.
  const handlerHolder: { current: IntentHandler } = { current: new NullHandler() };
  const dispatchingHandler: IntentHandler = {
    handleIntent: (intent) => handlerHolder.current.handleIntent(intent),
  };
  const bridge = new IPCBridge(dispatchingHandler);

  // 5. Watchdog (toast emitter wired after bridge has a window).
  const watchdog = new Watchdog(os);

  // 5b. ControlStateService — the authoritative ControlSource holder for the
  // whole main process. Built BEFORE FSMReducer because the reducer wants a
  // reference for the Mouse Control gate (Blocco 4 — Step 12). Constructed
  // AFTER os because the gate cooperates with OSController emissions to
  // suppress MOVE_CURSOR drift when a physical mouse takes over.
  const controlState = new ControlStateService();

  // 5c. SystemCursorMonitor — built BEFORE the FSMReducer so the reducer can
  // anchor every MOVE_CURSOR Intent on it (Step 2 / minimize-control-fix).
  // Started later (after settings + os.onAction wiring) per the original
  // sequence — see `if (initialSettings.mouseDetect.enabled)` block below.
  const initialSettingsForMonitor = settingsStore.get();
  const cursorMonitor = new SystemCursorMonitor({
    pollIntervalMs: initialSettingsForMonitor.mouseDetect.pollIntervalMs,
    movementThresholdPx: initialSettingsForMonitor.mouseDetect.movementThresholdPx,
    settleMs: initialSettingsForMonitor.mouseDetect.settleMs,
    handModeThresholdPx: initialSettingsForMonitor.mouseDetect.handModeThresholdPx,
    requiredStreak: initialSettingsForMonitor.mouseDetect.requiredStreak,
  });
  if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
    // BUG-01: one-shot config dump at boot. Active settings drive the
    // streak detector; logging them here makes it trivial to verify the
    // user is testing with the expected defaults vs custom overrides.
    // eslint-disable-next-line no-console
    console.info(
      `[bug01-config] poll=${initialSettingsForMonitor.mouseDetect.pollIntervalMs}ms ` +
      `settle=${initialSettingsForMonitor.mouseDetect.settleMs}ms ` +
      `thrMouse=${initialSettingsForMonitor.mouseDetect.movementThresholdPx} ` +
      `thrHand=${initialSettingsForMonitor.mouseDetect.handModeThresholdPx} ` +
      `streak=${initialSettingsForMonitor.mouseDetect.requiredStreak}`,
    );
  }

  // 6. FSMReducer. Receives `cursorMonitor` so EVERY successful MOVE_CURSOR
  // refreshes the monitor's settle baseline (non-throttled, vs the prior
  // os.onAction path which was throttled to ~30 Hz — see plan Step 2).
  const reducer = new FSMReducer(os, watchdog, bridge, passwordGuard, controlState, cursorMonitor);
  handlerHolder.current = reducer;

  // 6b. STTService (AREA 6) — constructed AFTER bridge + os, BEFORE handler
  // registration so DICTATE_* Intents arriving immediately after IPC opens
  // already have a wired STT handle.
  //
  // `init()` failure (missing model, hash mismatch, smart-whisper load error)
  // does NOT abort startup. The app remains usable for everything except
  // dictation; the user is informed via toast and the renderer learns via
  // `dictate:result {success:false, error: ...}` on the first dictation.
  const initialSettings = settingsStore.get();
  const stt = new STTService(
    {
      model: initialSettings.model,
      // BUG-03 Round 10: default 'it' instead of 'auto'. The user reported
      // poor accuracy on italian speech with 'auto' — whisper.cpp's
      // language detection is unreliable on short audio clips, often
      // misclassifying italian as nearby romance languages. Forcing 'it'
      // tells whisper to use the italian decoder directly.
      language: 'it',
    },
    {
      // INVARIANT (DEC-016 / MUST-S-04): result is success + categorized error
      // ONLY. NEVER a transcript. The TS shape on `bridge.emitDictateResult`
      // already enforces this; STTService's onResult callback never carries
      // text by construction.
      onResult: (result) => bridge.emitDictateResult(result),
      injectText: (text) => os.pasteWithClipboardRestore(text),
      onToast: (toast) => bridge.emitToast(toast),
    },
  );
  // LAZY MODEL LOAD: do NOT call stt.init() at boot.
  //
  // Loading the 147MB Whisper model + initializing the kv state at startup
  // crashed the Electron main process on some Windows configurations
  // (STATUS_STACK_BUFFER_OVERRUN inside whisper_init_state, before the
  // BrowserWindow could open). Deferring init() to first PTT keeps the app
  // bootable even when the native whisper layer is unstable, and avoids
  // paying ~150MB RAM if the user never dictates. The trade-off is a
  // ~100-300ms latency on the first DICTATE_START.
  // BUG-03 round 8b: ensureSttReady is now BOTH retry-friendly AND
  // crash-aware.
  //   - On init failure → clear cache, re-throw so .then() chain skips
  //     stt.start(); next PTT retries from scratch.
  //   - On utility CRASH (whisper.cpp native fail) → stt.isReady() flips
  //     to false. Without checking that, the cached resolved promise
  //     would still be returned, stt.start() would be called on a dead
  //     handle, every dictation would fail with model_load_failed for
  //     the rest of the session.
  let sttInitPromise: Promise<void> | null = null;
  const ensureSttReady = (): Promise<void> => {
    // If the cached promise resolved and the service is genuinely ready,
    // short-circuit. If the promise resolved but the service is NOT ready
    // any more (utility died), drop the cache so we re-init below.
    if (sttInitPromise && !stt.isReady()) {
      sttInitPromise = null;
    }
    if (!sttInitPromise) {
      sttInitPromise = stt.init().catch((err) => {
        const msg = err instanceof Error ? err.message : 'unknown';
        console.error(`[main] STTService.init failed: ${msg}`);
        bridge.emitToast({
          level: 'error',
          message: 'Motore vocale non disponibile — riprova',
          durationMs: 5000,
        });
        sttInitPromise = null;
        throw err;
      });
    }
    return sttInitPromise;
  };
  reducer.setSttHandle({
    start: () => {
      void ensureSttReady().then(
        () => {
          // BUG-03 Round 12: defensive freshness check. The init promise
          // can take 100-300ms (worst case: SHA-256 of base model + spawn
          // pre-flight). If the user toggles OFF dictation before init
          // completes, the renderer-side forceDictateStop emits dictate:stop
          // immediately, but THIS .then() callback still runs after init
          // resolves and would call stt.start() on a session the user has
          // already abandoned — leaving STT in an active state nobody can
          // see in the UI. Gate on the FSM state: only start the audio
          // pipeline if we're still in DICTATING.
          if (reducer.getState() === 'DICTATING') {
            stt.start();
          }
        },
        () => {
          // BUG-03 round 6: if init fails, the FSMReducer has already
          // transitioned to DICTATING (it does so synchronously before
          // calling stt.start()). Force the reducer back to IDLE so the
          // user keeps cursor control while the dictation fails with a toast.
          reducer.forceIdle('stt-init-failed');
        },
      );
    },
    stop: () => {
      void stt.stop();
    },
    pushChunk: (pcm) => stt.pushChunk(pcm),
  });

  // 6c. ActionExecutor + ActionLogger (AREA v2-6, TASK #v2.57). Constructed
  // after FSMReducer because pause_toggle / ptt action kinds dispatch
  // synthetic Intents through `reducer.handleIntent`. The executor itself is
  // not yet reachable from the renderer — BindingDispatcher (AREA v2-7) wires
  // the renderer-side dispatch path that calls into the executor. For now we
  // just build it and pin a reference on `bridge` for v2-7 to pick up.
  const actionLogger = new ActionLogger(app.getPath('userData'));
  const actionExecutor = new ActionExecutor({
    os,
    emitIntent: async (kind) => {
      // Synthetic intents bypass IPC zod (we built them locally) and go
      // straight into the reducer.
      await reducer.handleIntent({ type: kind });
    },
    openExternal: async (url) => {
      await shell.openExternal(url);
    },
    spawn: defaultSpawn,
    logger: actionLogger,
    onToast: (toast) => bridge.emitToast(toast),
    // BUG-02 / Policy A: inject the controlState so the executor can
    // refuse every action while the user is in MOUSE mode.
    controlState,
  });
  // AREA v2-7 (TASK #v2.63): renderer-side BindingDispatcher dispatches
  // actions via the `action:execute` RPC. The handler zod-validates the
  // incoming ActionDescriptor (defense in depth: even though the renderer
  // is sandboxed and the BindingDispatcher only dispatches descriptors that
  // come from validated SettingsV2, we re-validate at the IPC boundary per
  // MUST-S-04). On invalid payload, log only the failing field paths.
  ipcMain.handle(IPC_RPC_CHANNELS.EXECUTE_ACTION, async (_e, payload: unknown) => {
    const parsed = ActionDescriptor.safeParse(payload);
    if (!parsed.success) {
      const fields = parsed.error.issues
        .map((i) => i.path.join('.') || '<root>')
        .join(', ');
      console.warn(`[main] action:execute invalid_payload: ${fields}`);
      return { ok: false, error: 'invalid_payload' };
    }
    return actionExecutor.execute(parsed.data);
  });

  // Now that the reducer + STT are installed, register IPC handlers.
  bridge.registerIntentHandlers();

  // Settings + model RPC handlers (called by AppRoot on boot via window.handcontrol.getSettings()).
  ipcMain.handle(IPC_RPC_CHANNELS.SETTINGS_GET, () => settingsStore.get());
  ipcMain.handle(IPC_RPC_CHANNELS.SETTINGS_SET, (_e, patch: unknown) => {
    if (patch === null || typeof patch !== 'object') return { ok: false, reason: 'invalid_patch' };
    return { ok: true, settings: settingsStore.update(patch as Record<string, unknown>) };
  });
  ipcMain.handle(IPC_RPC_CHANNELS.MODEL_DOWNLOAD, () => {
    // Phase-2: full in-app download flow. For MVP, user runs scripts/fetch-whisper.mjs manually.
    return { ok: false, reason: 'not_implemented_run_script_manually' };
  });

  // ---- Background-mode toggle with confirmation dialog (TASK #v2.21, DEC-023) ---
  // Enabling backgroundMode keeps the webcam ON while minimized and lets gestures
  // trigger clicks/typing while the user works elsewhere — that's a meaningful
  // privacy/UX surface, so the first toggle requires explicit confirmation.
  // Disabling skips the dialog (always safe to revert).
  ipcMain.handle(IPC_RPC_CHANNELS.SET_BACKGROUND_MODE, async (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return { ok: false };
    if (!enabled) {
      settingsStore.update({ backgroundMode: false });
      return { ok: true };
    }
    // Enabling — confirm.
    let confirmed = true;
    try {
      const targetWindow = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const opts = {
        type: 'question' as const,
        buttons: ['Annulla', 'Attiva'],
        defaultId: 0,
        cancelId: 0,
        title: 'Attivare la modalità background?',
        message:
          'In modalità background la webcam resta attiva e i gesti vengono ' +
          'riconosciuti anche quando minimizzi.',
        detail:
          "Se mostri inavvertitamente la mano alla camera, l'app cliccherà o digiterà. " +
          "Usa ESC per uscire dall'app in qualsiasi momento. Continuare?",
      };
      const res = targetWindow
        ? await dialog.showMessageBox(targetWindow, opts)
        : await dialog.showMessageBox(opts);
      confirmed = res.response === 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      console.warn(`[AppShell] background-mode dialog failed: ${msg}`);
      confirmed = false;
    }
    if (!confirmed) return { ok: false };
    settingsStore.update({ backgroundMode: true });
    return { ok: true };
  });

  // ---- Active profile switcher (TASK #v2.67) -------------------------------
  // Validates the id exists in `bindingProfiles` and persists. SettingsStore's
  // onChange fires `settings:updated` which the renderer's BindingDispatcher
  // consumes, swapping the active profile within ≤ 1 frame.
  ipcMain.handle(IPC_RPC_CHANNELS.SET_ACTIVE_PROFILE, (_e, id: unknown) => {
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, error: 'invalid_id' };
    }
    const settings = settingsStore.get();
    const exists = settings.bindingProfiles.some((p) => p.id === id);
    if (!exists) {
      return { ok: false, error: 'profile_not_found' };
    }
    settingsStore.update({ activeProfileId: id });
    return { ok: true };
  });

  // ---- File picker RPC (TASK #v2.75, AREA v2-8) ----------------------------
  // Settings UI ActionEditor's `launch_app` form opens a native OS file-picker
  // through this RPC. We hard-clamp the dialog `properties` to `['openFile']`
  // regardless of what the renderer requests — preventing a hijacked renderer
  // from upgrading to an "openDirectory" or "multiSelections" mode. We never
  // log the resolved path (privacy: filenames can include user identifiers).
  ipcMain.handle(IPC_RPC_CHANNELS.PICK_FILE, async (_e, opts: unknown) => {
    let title: string | undefined;
    let filters: Electron.FileFilter[] | undefined;
    if (opts && typeof opts === 'object') {
      const o = opts as Record<string, unknown>;
      if (typeof o['title'] === 'string') title = o['title'];
      if (Array.isArray(o['filters'])) {
        // Defensive: validate filter shape; drop entirely if malformed.
        const ok = (o['filters'] as unknown[]).every(
          (f) =>
            f !== null &&
            typeof f === 'object' &&
            typeof (f as { name?: unknown }).name === 'string' &&
            Array.isArray((f as { extensions?: unknown }).extensions) &&
            ((f as { extensions: unknown[] }).extensions as unknown[]).every(
              (x) => typeof x === 'string',
            ),
        );
        if (ok) filters = o['filters'] as Electron.FileFilter[];
      }
    }
    try {
      const targetWindow = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const dlgOpts: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        ...(typeof title === 'string' ? { title } : {}),
        ...(filters ? { filters } : {}),
      };
      const res = targetWindow
        ? await dialog.showOpenDialog(targetWindow, dlgOpts)
        : await dialog.showOpenDialog(dlgOpts);
      if (res.canceled || res.filePaths.length === 0) {
        return { path: null };
      }
      return { path: res.filePaths[0] ?? null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      console.warn(`[AppShell] dialog:pick-file failed: ${msg}`);
      return { path: null };
    }
  });

  // ---- Auto-launch toggle (TASK #v2.31, DEC-024) ---------------------------
  // Per SECURITY_AUDIT_V2 MEDIUM-1: enabling auto-launch is a persistence
  // escalation (app starts at every login) — require explicit user confirmation
  // when the renderer asks to enable. Disabling skips the dialog (always safe).
  // The dialog mirrors the SET_BACKGROUND_MODE pattern above.
  ipcMain.handle(IPC_RPC_CHANNELS.SET_AUTO_LAUNCH, async (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return { ok: false };
    if (enabled) {
      const currentlyEnabled = settingsStore.get().autoLaunchAtLogin === true;
      if (!currentlyEnabled) {
        let confirmed = false;
        try {
          const targetWindow =
            BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
          const opts = {
            type: 'warning' as const,
            buttons: ['Attiva', 'Annulla'],
            defaultId: 1,
            cancelId: 1,
            title: 'Avvia con Windows',
            message:
              "Attivando questa opzione, HandControl si avvierà automaticamente al login. " +
              "La webcam si attiva all'avvio. Puoi disattivarla in qualsiasi momento dalle Impostazioni.",
            detail: 'Continuare?',
          };
          const res = targetWindow
            ? await dialog.showMessageBox(targetWindow, opts)
            : await dialog.showMessageBox(opts);
          // Buttons: ['Attiva', 'Annulla'] — index 0 is Attiva (confirm).
          confirmed = res.response === 0;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'unknown';
          console.warn(`[AppShell] auto-launch dialog failed: ${msg}`);
          confirmed = false;
        }
        if (!confirmed) return { ok: false, reason: 'user_cancelled' };
      }
    }
    try {
      app.setLoginItemSettings({
        openAtLogin: enabled,
        path: process.execPath,
        args: ['--autostarted'],
      });
      settingsStore.update({ autoLaunchAtLogin: enabled });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      console.warn(`[AppShell] setLoginItemSettings failed: ${msg}`);
      return { ok: false };
    }
  });

  // Reconcile auto-launch on boot: persistent setting may differ from OS state
  // (e.g. user moved the portable .exe to a new path). Calling
  // setLoginItemSettings is idempotent when the value matches.
  try {
    app.setLoginItemSettings({
      openAtLogin: initialSettings.autoLaunchAtLogin === true,
      path: process.execPath,
      args: ['--autostarted'],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown';
    console.warn(`[AppShell] auto-launch reconcile failed: ${msg}`);
  }

  // 7. ShortcutGuard.
  // Esc è una safety key context-aware. NON chiude più l'app per evitare
  // chiusure accidentali (l'utente premeva Esc per riflesso post-dettatura
  // e l'app quittava). Comportamento attuale:
  //   - In DICTATING → forceIdle (uscita dalla dettatura).
  //   - In qualsiasi altro stato → panicReleaseAll (rilascia modificatori
  //     e mouse button stuck) + toast informativo. NESSUN quit.
  // Per chiudere l'app: tray → "Esci" o la X della finestra.
  const shortcutGuard = new ShortcutGuard(
    os,
    () => {
      if (reducer.getState() === 'DICTATING') {
        reducer.forceIdle('panic-from-dictating');
        bridge.emitToast({
          level: 'info',
          message: 'Dettatura interrotta',
          durationMs: 2000,
        });
        return;
      }
      // No-op sul quit: panicReleaseAll + toast sono già stati eseguiti
      // da ShortcutGuard.handlePanic() prima di invocare questo callback.
    },
    (toast) => bridge.emitToast(toast),
  );

  // 8. Watchdog toast wiring + start.
  watchdog.setToastEmitter((toast) => bridge.emitToast(toast));
  watchdog.start();

  // 9. Settings → renderer fanout.
  settingsStore.onChange((settings) => {
    bridge.emitSettingsUpdated(settings);
  });

  // 10. TrayController.
  const win = createWindow(bridge);

  // ---- Ghost overlay window (TASK #v2.23) -----------------------------------
  // Construction is cheap — the BrowserWindow is created lazily on open(); this
  // only stores config. The ghost is opened only when minimize fires while
  // backgroundMode is on (see minimize handler below).
  const ghost = new GhostOverlayWindow(initialSettings.ghostOverlay);

  // Forward landmark frames from the main renderer to the ghost. The main
  // renderer emits these throttled to ~10 fps regardless of state — we drop
  // them here when the ghost is closed (cheap).
  ipcMain.on(IPC_GHOST_CHANNELS.FRAME_UPDATE_FROM_RENDERER, (_e, payload: unknown) => {
    // SECURITY_AUDIT_V2 LOW-2: validate the FULL inner shape, not just the
    // outer hand-count. A hijacked renderer could otherwise flood the ghost
    // with arbitrarily large/typed inner arrays. Drop malformed silently —
    // no log (avoid noise + privacy), no echo back to the renderer.
    const parsed = GhostLandmarksFrame.safeParse(payload);
    if (!parsed.success) return;
    ghost.pushFrame(parsed.data as number[][][]);
  });

  // ---- Global cursor-feedback overlay (TASK #v2.45, AREA v2-5) ------------
  // Construction is cheap — the BrowserWindow is built lazily on open(). We
  // open immediately if the user has the feature enabled in settings; the
  // settings.onChange below toggles open/close as the user flips the master
  // switch.
  const feedback = new GlobalCursorFeedbackWindow(initialSettings.cursorFeedback);
  if (initialSettings.cursorFeedback.enabled) {
    feedback.open();
  }

  // Subscribe to OSController events. The listener is registered for the
  // process lifetime — no unsubscribe path. Closing the feedback window
  // makes pushCursorAt / pushAction no-ops, so this is cheap when the
  // feature is off.
  os.onAction((e) => {
    if (e.kind === 'cursor-moved') {
      feedback.pushCursorAt(e.xPx, e.yPx);
    } else {
      feedback.pushAction(e.action, e.xPx, e.yPx);
    }
  });

  // Reactively open/close the feedback window when the user toggles
  // cursorFeedback.enabled. Always re-pushes the config so per-effect toggles
  // and color edits land immediately.
  settingsStore.onChange((settings) => {
    if (settings.cursorFeedback.enabled) {
      if (!feedback.isOpen()) feedback.open();
      feedback.setConfig(settings.cursorFeedback);
    } else if (feedback.isOpen()) {
      feedback.close();
    }
  });

  // ---- State indicator mini-overlay (Blocco 6) ----------------------------
  // Triple-surface indicator: HUD banner (renderer-side) + this always-on-top
  // mini-overlay window + tray icon. AppShell owns the orchestration; on every
  // FSM transition AND every ControlSource flip we recompute IndicatorState
  // and dispatch to (a) the indicator window via setState, and (b) the tray
  // via fsmToTray(currentFsm, currentSource).
  const indicator = new StateIndicatorWindow({
    enabled: initialSettings.stateIndicator.showMiniOverlay,
    x: initialSettings.stateIndicator.miniOverlayX,
    y: initialSettings.stateIndicator.miniOverlayY,
  });
  let lastIndicatorState: IndicatorState = 'Hand Control';
  let currentFsm: FsmState = 'IDLE';
  if (initialSettings.stateIndicator.showMiniOverlay) {
    indicator.open();
  }
  // React to settings updates — toggle open/close on showMiniOverlay flips
  // and rotate the persisted (x,y) sentinel forward.
  settingsStore.onChange((settings) => {
    indicator.setConfig({
      enabled: settings.stateIndicator.showMiniOverlay,
      x: settings.stateIndicator.miniOverlayX,
      y: settings.stateIndicator.miniOverlayY,
    });
    if (settings.stateIndicator.showMiniOverlay) {
      if (!indicator.isOpen()) indicator.open();
    } else if (indicator.isOpen()) {
      indicator.close();
    }
  });

  // ---- Mouse Control auto-detect (Blocco 4 — Steps 7 + 8) -----------------
  // Polls the OS cursor; when it drifts > movementThresholdPx without a
  // recent HandControl moveCursor (settle window), flip ControlSource → MOUSE.
  // The reducer's gate (Step 12) then drops MOVE_CURSOR / DRAG_* until the
  // renderer's reclaim gesture (Blocco 5) flips us back via SET_CONTROL_SOURCE.
  //
  // The monitor itself is constructed earlier (block 5c) so the FSMReducer
  // can anchor every MOVE_CURSOR Intent on it (Step 2 / minimize-control-fix).
  // The OS-event listener that previously called `noteHandControlMove` from
  // the throttled `cursor-moved` path was REMOVED: the FSMReducer is now the
  // single, non-throttled source. Keeping both would race — the throttled
  // listener could overwrite a fresher reducer-driven baseline.
  cursorMonitor.on('mouse-detected', () => {
    controlState.setSource('MOUSE', 'auto-detect');
  });
  // Seed the active source so the monitor uses the right asymmetric threshold
  // from the very first tick (Step 3 / minimize-control-fix).
  cursorMonitor.setActiveSource(controlState.getSource());
  if (initialSettings.mouseDetect.enabled) {
    cursorMonitor.start();
  }
  // React to settings toggle at runtime (kill-switch from F2 → Mouse Detect).
  settingsStore.onChange((settings) => {
    if (settings.mouseDetect.enabled) {
      if (!cursorMonitor.isRunning()) cursorMonitor.start();
    } else if (cursorMonitor.isRunning()) {
      cursorMonitor.stop();
      // When the user disables auto-detect, we DON'T silently flip back to
      // HAND — the user may currently be in MOUSE mode on purpose. Reclaim
      // is always explicit, even when the detector is off.
    }
  });

  // ControlSource → all renderers (main HUD + ghost + indicator-window).
  // Send AFTER the bridge has a window; AppShell creates `win` above before
  // this block runs, so `win.webContents` is safe to address here.
  controlState.on('change', (payload: { source: ControlSource; previous: ControlSource; reason: string }) => {
    if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
      // BUG-01 / BUG-02: every source flip is interesting. Log the FSM and
      // window state to correlate flips with minimize/restore/focus events.
      // eslint-disable-next-line no-console
      console.warn(
        `[bug01-control] ${payload.previous}→${payload.source} reason=${payload.reason} ` +
        `fsm=${currentFsm} winState=${win.isMinimized() ? 'min' : 'shown'}`,
      );
    }
    // BUG-02 round 2: on a MOUSE→HAND transition, force the FSM back to
    // IDLE. If the user was in DICTATING (or any other non-IDLE state)
    // when the auto-detect flipped to MOUSE, that state would otherwise
    // persist and block every MOVE_CURSOR by mode_invariant after the
    // reclaim — exactly the "stessa regressione di prima" symptom.
    if (payload.previous === 'MOUSE' && payload.source === 'HAND') {
      reducer.forceIdle(`reclaim-from-${payload.reason}`);
      // BUG-04 follow-up — su ogni MOUSE→HAND transition, sincronizza
      // `os.lastCursorPx` E `cursorMonitor.lastSampledPos` alla posizione
      // attuale del cursore OS. Senza questo, il displacement check in
      // FSMReducer.MOVE_CURSOR vedrebbe un delta enorme (vecchia posizione
      // hand-driven pre-MOUSE vs cursore attuale post-reclaim, mosso dal
      // mouse fisico) e flipperebbe di nuovo a MOUSE per falso positivo.
      try {
        const cur = screen.getCursorScreenPoint();
        os.noteCursorPos(cur.x, cur.y);
        cursorMonitor.noteHandControlMove(cur.x, cur.y);
        cursorMonitor.extendSettleOnce(1500);
      } catch {
        // screen unavailable during teardown — extended settle below still
        // protects against spurious re-flip until the next genuine emit.
      }
    }
    try {
      win.webContents.send(IPC_EVENT_CHANNELS.CONTROL_SOURCE_CHANGED, payload);
    } catch {
      // Window may already be torn down during quit — emit is best-effort.
    }
    // Step 3 / minimize-control-fix.md — keep the cursor monitor's active
    // source in lockstep with ControlStateService so the asymmetric threshold
    // applies from the very next tick.
    cursorMonitor.setActiveSource(payload.source);
    // Blocco 6 — recompute IndicatorState and dispatch to the indicator
    // window + tray on every source flip.
    const next = computeIndicatorState(currentFsm, payload.source);
    if (next !== lastIndicatorState) {
      lastIndicatorState = next;
      indicator.setState(next);
      tray.setState(indicatorToTray(next));
    }
  });

  // RPC: renderer → main set the active source. Used by the reclaim-gesture
  // detector (Blocco 5) to flip MOUSE → HAND. Validates the payload before
  // touching state — defense in depth, even though renderer is sandboxed.
  ipcMain.handle(IPC_RPC_CHANNELS.SET_CONTROL_SOURCE, (_e, source: unknown) => {
    if (source !== 'HAND' && source !== 'MOUSE') {
      return { ok: false };
    }
    const previousSource = controlState.getSource();
    const changed = controlState.setSource(source, 'rpc');
    // Bug A fix — DoublePinchReclaim invisibility:
    // When the user reclaims HAND control via the renderer's reclaim gesture
    // (typically while currently MOUSE), the cursor monitor's next tick
    // (~100 ms later) would otherwise see a stale `lastSampledPos` vs the
    // OS cursor's current position and immediately re-fire 'mouse-detected'
    // → flipping back to MOUSE within ~200 ms. Two compensations:
    //   1. Snap the monitor's baseline to the OS cursor's CURRENT pixel
    //      (via noteHandControlMove) so the next tick's delta is 0.
    //   2. Open a one-shot 1500 ms extended settle window so the user has
    //      time to actually move their hand (which produces a real
    //      cursor-moved event from OSController and re-baselines the
    //      monitor through its existing os.onAction subscription) before
    //      the regular threshold-based detection arms again.
    // BUG-04 follow-up: la sincronizzazione `os.lastCursorPx` +
    // `cursorMonitor` su MOUSE→HAND transition è ora centralizzata nel
    // `controlState.on('change')` handler (sopra), così copre TUTTE le
    // transition (RPC reclaim, displacement reverse, future) senza
    // duplicare la logica qui.
    void changed; void previousSource;
    return { ok: true };
  });

  // Forward FSM state into the ghost. We wrap emitFsmState below; pushState
  // happens there.

  const tray = new TrayController({
    onPauseToggle: () => {
      void reducer.handleIntent(syntheticPauseToggle());
    },
    onShow: () => {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    },
    onSettings: () => {
      bridge.emitToast({ level: 'info', message: 'Settings panel: coming soon', durationMs: 2000 });
    },
    onQuit: () => {
      app.quit();
    },
    // ---- Profile switcher (TASK #v2.67) ----------------------------------
    getProfiles: () => {
      // Project down to {id, name} so the tray module stays decoupled from
      // the full BindingProfile schema.
      return settingsStore.get().bindingProfiles.map((p) => ({ id: p.id, name: p.name }));
    },
    getActiveProfileId: () => settingsStore.get().activeProfileId,
    onProfileSelected: (id) => {
      const settings = settingsStore.get();
      const exists = settings.bindingProfiles.some((p) => p.id === id);
      if (!exists) {
        bridge.emitToast({
          level: 'warn',
          message: `Profilo non trovato: ${id}`,
          durationMs: 3000,
        });
        return;
      }
      settingsStore.update({ activeProfileId: id });
    },
  });
  tray.init();

  // Refresh the tray menu whenever the profile list or active profile id
  // changes so the submenu mirrors persisted state.
  settingsStore.onChange(() => {
    tray.refreshMenu();
  });

  // Mirror FSM transitions into the tray + indicator window. We can't
  // subscribe to bridge events (those go to the renderer) — instead we wrap
  // `emitFsmState` so we intercept every emission. Tray now reflects the
  // user-facing IndicatorState (which considers ControlSource), so the tray
  // surface stays in lockstep with the HUD banner and the mini-overlay
  // (Blocco 6 — AC-5.4 "no drift" invariant).
  const originalEmitFsmState = bridge.emitFsmState.bind(bridge);
  bridge.emitFsmState = (state: string, previous: string, reason: string) => {
    originalEmitFsmState(state, previous, reason);
    currentFsm = state as FsmState;
    // BUG-01 hotfix: while the FSM is in DICTATING or PAUSED the cursor
    // MUST NOT be moved by HandControl (PRD §7 mode invariants — cursor is
    // frozen). Therefore any OS-cursor delta observed by SystemCursorMonitor
    // during those states cannot be a HandControl-emitted move and is also
    // very unlikely to be a deliberate user mouse gesture (the user is
    // dictating or has explicitly paused). Arming a long extended settle on
    // entry to those states neutralises the spurious auto-detect that we
    // observed in dogfood (e.g. `HAND→MOUSE reason=auto-detect fsm=DICTATING`).
    // We refresh the window on any transition INTO DICTATING/PAUSED so a
    // bounce out and back keeps the cursor frozen for the whole duration.
    if (state === 'DICTATING' || state === 'PAUSED') {
      // 60 s is well over the per-PTT cap (pttSafety.maxHoldMs default 30 s)
      // and a typical pause is rarely longer. The window is one-shot — if
      // the state lingers beyond this we'll have already exited and entered
      // again, refreshing the window at each transition.
      cursorMonitor.extendSettleOnce(60_000);
    } else if (previous === 'DICTATING' || previous === 'PAUSED') {
      // On exit, shorten the window to the regular post-resume budget so
      // the user can reclaim mouse use immediately if needed.
      cursorMonitor.extendSettleOnce(1_000);
    }
    const next = computeIndicatorState(currentFsm, controlState.getSource());
    if (next !== lastIndicatorState) {
      const wasPrev = lastIndicatorState;
      lastIndicatorState = next;
      indicator.setState(next);
      // Step 4 / minimize-control-fix.md (AC-4.4) — explicit toast on the
      // transition INTO Paused so the user notices the state change even
      // when the main HUD is minimized. Fired only on transition to avoid
      // spamming if subsequent FSM events recompute the same indicator.
      if (next === 'Paused' && wasPrev !== 'Paused') {
        try {
          bridge.emitToast({
            level: 'warn',
            message: 'In pausa. Doppio pinch su entrambe le mani per riprendere.',
            durationMs: 4000,
          });
        } catch {
          // Bridge may already be torn down during quit — toast is best-effort.
        }
      }
    }
    tray.setState(indicatorToTray(next));
    // Forward to ghost (no-op if ghost not open).
    ghost.pushState(state);
  };

  // Push ghost config updates whenever ghostOverlay settings change. Wrap the
  // existing settings → renderer fanout with a ghost-specific reaction.
  settingsStore.onChange((settings) => {
    ghost.setConfig(settings.ghostOverlay);
  });

  // Now register the global Escape accelerator.
  const escOk = shortcutGuard.register();
  if (!escOk) {
    console.warn('[main] failed to register Escape global accelerator — panic hotkey unavailable');
  }

  // BUG-03 Round 8h: global F8 = "exit dictation" (gesture-independent
  // escape route). When the FSM is in DICTATING, F8 forces it back to IDLE
  // and emits a toast. When NOT in DICTATING, F8 is a no-op so it doesn't
  // accidentally close the app. Esc remains the panic-quit (or in-DICTATING
  // soft-exit) global key — F8 is purely the dictation escape.
  try {
    const f8Registered = globalShortcut.register('F8', () => {
      if (reducer.getState() === 'DICTATING') {
        if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
          // eslint-disable-next-line no-console
          console.warn('[bug03-shortcut] F8 pressed while DICTATING → forceIdle');
        }
        reducer.forceIdle('f8-exit-dictation');
        bridge.emitToast({
          level: 'info',
          message: 'Dettatura interrotta (F8)',
          durationMs: 2000,
        });
      } else if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
        // eslint-disable-next-line no-console
        console.info(
          `[bug03-shortcut] F8 pressed but FSM=${reducer.getState()} → no-op`,
        );
      }
    });
    if (!f8Registered) {
      console.warn('[main] failed to register F8 global accelerator');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown';
    console.warn(`[main] F8 globalShortcut registration threw: ${msg}`);
  }

  // Window minimize / restore — driven by `settings.backgroundMode` (TASK #v2.21).
  //   - backgroundMode === false (default, FR-P-07): synthetic PAUSE_TOGGLE.
  //   - backgroundMode === true: keep tracking, emit `lifecycle:background-mode-entered`,
  //     and (if the user enabled the ghost) open the ghost overlay.
  // Settings are re-read on each minimize so toggling at runtime takes effect
  // immediately (no app restart).
  win.on('minimize', () => {
    const settings = settingsStore.get();
    const action = decideMinimizeAction(settings);
    if (action.kind === 'pause_toggle') {
      void reducer.handleIntent(syntheticPauseToggle());
      // First pause-on-minimize per session: surface a one-time tip so the
      // user knows tracking paused (vs the app silently freezing) and
      // discovers the background-mode + ghost option. Subsequent minimizes
      // stay quiet to avoid toast spam.
      if (!pauseTipShown) {
        pauseTipShown = true;
        bridge.emitToast({
          level: 'info',
          message:
            'Tracking in pausa. Per continuare con la finestra minimizzata, attiva "Modalità background" da F2 → Sfondo & Ghost.',
          durationMs: 6000,
        });
      }
      return;
    }
    win.webContents.send(IPC_EVENT_CHANNELS.LIFECYCLE_BACKGROUND_ENTERED);
    if (action.openGhost) {
      ghost.setConfig(settings.ghostOverlay);
      ghost.open();
    }
    // BUG-01: the per-note gap guard in SystemCursorMonitor.noteHandControlMove
    // already covers the minimize→overlay transition: as soon as the renderer
    // resumes pumping notes, the first one with `ageSinceLast > settleMs`
    // arms an extended settle automatically. We deliberately do NOT add a
    // preventive `extendSettleOnce` here — preventive extensions bias the
    // monitor toward "always in settle", which masks legitimate physical
    // mouse motion the user makes while the HUD is minimized.
  });

  // BUGFIX (Bug B — stuck-in-MOUSE after restore): during minimize, the
  // SystemCursorMonitor may have flipped to MOUSE (the OS cursor moved while
  // tracking was paused, or the user wiggled their mouse). On restore the
  // user expects HAND control immediately — without this reset they have to
  // perform the double-pinch reclaim every time, which often fails because
  // the FSM is still IDLE/PAUSED.
  //
  // Strategy:
  //   1. Re-baseline the cursor monitor (stop+start re-samples lastSampledPos
  //      from the current OS cursor so the next tick's delta is 0).
  //   2. Force ControlSource → HAND with reason 'window-restore'.
  //   3. Open a 2 s extended settle window so the user can begin moving their
  //      hand without a false MOUSE re-detection.
  // BUG-02 §4.4: split the reset into two flavors. Only the explicit
  // RESTORE path forces ControlSource back to HAND. The plain FOCUS path
  // (Alt+Tab, taskbar click) only re-baselines the cursor monitor — the
  // user's MOUSE state is preserved, in line with DEC-016 / Blocco 5
  // ("the only way out of MOUSE is the deliberate double-pinch reclaim").
  const resetMonitorBaseline = (): void => {
    if (cursorMonitor.isRunning()) {
      cursorMonitor.stop();
      cursorMonitor.start();
    }
    cursorMonitor.extendSettleOnce(2000);
  };
  const resetForReclaim = (reason: string): void => {
    resetMonitorBaseline();
    controlState.setSource('HAND', reason);
  };

  win.on('restore', () => {
    const settings = settingsStore.get();
    const action = decideRestoreAction(settings, ghost.isOpen());
    if (action.kind === 'exit_background') {
      if (settings.backgroundMode) {
        win.webContents.send(IPC_EVENT_CHANNELS.LIFECYCLE_BACKGROUND_EXITED);
      }
      if (action.closeGhost) ghost.close();
    }
    if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
      console.info('[bug02-shell] restore → baseline + force HAND');
    }
    resetForReclaim('window-restore');
  });

  // Plain focus events (Alt+Tab, taskbar click, click in HUD) — only
  // re-baseline the monitor. Do NOT force HAND: that would silently
  // bypass the reclaim gesture and let the user unknowingly leave MOUSE
  // mode (BUG-02 dogfood evidence: `MOUSE→HAND reason=window-focus`).
  let lastFocusResetAt = 0;
  win.on('focus', () => {
    const now = Date.now();
    if (now - lastFocusResetAt < 500) return;
    lastFocusResetAt = now;
    if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
      console.info('[bug02-shell] focus → baseline only (no force HAND)');
    }
    resetMonitorBaseline();
  });

  // Process-level safety hooks (Research C insight #2).
  process.on('uncaughtException', (err) => {
    console.error('[main] uncaughtException — releasing modifiers and exiting', err.message);
    void os.panicReleaseAll();
    // Do not rethrow synchronously here — that would skip our cleanup.
    setTimeout(() => process.exit(1), 100);
  });

  // BUG-03 instrumentation: log every exit/signal so a native crash
  // (e.g. STATUS_STACK_BUFFER_OVERRUN inside whisper_full) leaves a
  // breadcrumb. Native crashes bypass uncaughtException — they kill the
  // process directly — so these `exit`/`SIGTERM` listeners are the last
  // thing v8 can record.
  if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
    process.on('exit', (code) => {
      // eslint-disable-next-line no-console
      console.error(`[bug03-process] exit code=${code}`);
    });
    process.on('SIGTERM', () => {
      // eslint-disable-next-line no-console
      console.error('[bug03-process] SIGTERM received');
    });
    process.on('SIGINT', () => {
      // eslint-disable-next-line no-console
      console.error('[bug03-process] SIGINT received');
    });
  }
  // Mirror the uncaughtException safety path for the async sibling. Without
  // this, an unhandled promise rejection in fire-and-forget OS actuation could
  // terminate the process (Node's --unhandled-rejections=throw default in
  // recent versions) without ever running panicReleaseAll, leaving modifiers
  // or a held mouse button stuck on the host OS. Per SECURITY_AUDIT MEDIUM-1.
  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    console.error('[main] unhandledRejection — releasing modifiers and exiting', msg);
    void os.panicReleaseAll();
    try {
      bridge.emitToast({
        level: 'warn',
        message: 'Errore interno — sto rilasciando i tasti e terminando',
        durationMs: 4000,
      });
    } catch {
      // Bridge may already be torn down; emitter throws are non-fatal here.
    }
    setTimeout(() => process.exit(1), 100);
  });
  process.on('SIGINT', () => {
    console.warn('[main] SIGINT — releasing modifiers and exiting');
    void os.panicReleaseAll();
    setTimeout(() => process.exit(130), 100);
  });

  app.on('before-quit', () => {
    // Synchronous-ish: panicReleaseAll fires; Electron will continue tearing
    // down regardless. The 8 nut-js releaseKey calls together complete in
    // typically <50 ms on Windows — sufficient before window destruction.
    void os.panicReleaseAll();
    shortcutGuard.unregister();
    tray.dispose();
  });

  app.on('will-quit', () => {
    bridge.dispose();
    ghost.dispose();
    feedback.dispose();
    indicator.dispose();
    cursorMonitor.dispose();
    controlState.dispose();
    // Free the whisper model. Fire-and-forget — Electron is tearing down.
    void stt.dispose();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow(bridge);
    }
  });
}

function createWindow(bridge: IPCBridge): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      // Disable Chromium throttling: HandControl must run at full speed even when minimized (per cursor-control-and-state-indicator.md AC-1)
      backgroundThrottling: false,
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
    },
  });
  // Belt-and-braces: also force the runtime flag — webPreferences is only
  // honored at construction, but Chromium has historically ignored it on some
  // platforms when minimized. The runtime call guarantees no timer throttling.
  win.webContents.setBackgroundThrottling(false);

  bridge.attachWindow(win);

  win.webContents.once('dom-ready', () => {
    bridge.emitFsmState('IDLE', 'IDLE', 'boot');
  });

  if (DEV_URL) {
    void win.loadURL(DEV_URL);
  } else {
    void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  }

  if (process.env['HANDCONTROL_DEV_TOOLS'] === '1') {
    win.webContents.openDevTools({ mode: 'detach' });
  }

  // BUG-03 Round 8g: forward renderer console messages tagged with our debug
  // prefixes ([bug01-, bug02-, bug03-]) to the main stdout so dogfood logs
  // captured from `npm run dev` include the renderer state machine traces.
  // Privacy: only the message string is forwarded; we don't log every console
  // call indiscriminately, only the ones explicitly tagged for debug.
  if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
    win.webContents.on(
      'console-message',
      (_event: unknown, level: number, message: string) => {
        if (typeof message !== 'string') return;
        if (
          message.startsWith('[bug01-')
          || message.startsWith('[bug02-')
          || message.startsWith('[bug03-')
          || message.startsWith('[track-')
        ) {
          // level 0=verbose, 1=info, 2=warning, 3=error
          const prefix = level >= 3 ? '[renderer/error]' : level >= 2 ? '[renderer/warn]' : '[renderer]';
          // eslint-disable-next-line no-console
          console.info(`${prefix} ${message}`);
        }
      },
    );
  }

  return win;
}

// Hook for test imports — never actually called from tests but available so
// `import { bootstrap } from '...AppShell'` works in any environment that has
// the electron module mocked.
export const __testing = { fsmToTray, indicatorToTray, syntheticPauseToggle, NullHandler, createWindow };
