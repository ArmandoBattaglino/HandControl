// HandControl — PreloadBridge (PRD §11.7, MUST-S-03).
//
// Exposes a strictly-typed `window.handcontrol` surface to the renderer via
// `contextBridge.exposeInMainWorld`. NEVER exposes `ipcRenderer` itself —
// renderer can only call the methods enumerated below. This file is the
// SINGLE allowed importer of `electron`'s `ipcRenderer` in the codebase.
//
// All Intent forwarders post a payload that already includes the discriminator
// `type` field. The main IPCBridge zod-validates every payload before
// dispatching to the FSMReducer (defense in depth: even though the renderer
// is sandboxed, a Chromium RCE could send a malformed payload).
//
// Reverse-channel subscribers (`onFsmState`, `onToast`, `onDictateResult`,
// `onSettingsUpdated`) return an unsubscribe function — the renderer cleans up
// listeners on unmount to avoid leaks across hot-reloads.

import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';
import {
  IPC_INTENT_CHANNELS,
  IPC_EVENT_CHANNELS,
  IPC_RPC_CHANNELS,
  IPC_GHOST_CHANNELS,
  IPC_FEEDBACK_CHANNELS,
  IPC_INDICATOR_CHANNELS,
} from '@shared/ipc-channels';

// Feedback config shape — kept inline (no @shared/settings-v2 import) so the
// preload bundle stays free of zod. Mirrors CursorFeedbackConfig exactly.
interface FeedbackColors {
  LEFT: string;
  RIGHT: string;
  DRAG: string;
  COPY: string;
  PASTE: string;
}
interface FeedbackConfig {
  enabled: boolean;
  ring: boolean;
  trail: boolean;
  aura: boolean;
  ripple: boolean;
  flash: boolean;
  sound: boolean;
  colors: FeedbackColors;
}
type FeedbackActionKind = 'LEFT' | 'RIGHT' | 'DRAG' | 'COPY' | 'PASTE';

// ActionDescriptor is structurally typed here (no zod import) — preload stays
// dependency-light. Main re-validates with the canonical schema on receive.
type ActionDescriptorPayload = unknown;

const handcontrol = {
  // ---- Forward Intents (renderer -> main) ---------------------------------
  moveCursor: (x: number, y: number) =>
    ipcRenderer.invoke(IPC_INTENT_CHANNELS.MOVE_CURSOR, { type: 'MOVE_CURSOR', x, y }),
  click: (button: 'LEFT' | 'RIGHT') =>
    ipcRenderer.invoke(IPC_INTENT_CHANNELS.CLICK, { type: 'CLICK', button }),
  dragStart: (x: number, y: number) =>
    ipcRenderer.invoke(IPC_INTENT_CHANNELS.DRAG_START, { type: 'DRAG_START', x, y }),
  dragEnd: (x: number, y: number) =>
    ipcRenderer.invoke(IPC_INTENT_CHANNELS.DRAG_END, { type: 'DRAG_END', x, y }),
  shortcut: (kind: 'alt+tab' | 'alt+shift+tab' | 'ctrl+tab' | 'ctrl+c' | 'ctrl+v') =>
    ipcRenderer.invoke(IPC_INTENT_CHANNELS.SHORTCUT, { type: 'SHORTCUT', kind }),
  dictateStart: () =>
    ipcRenderer.invoke(IPC_INTENT_CHANNELS.DICTATE_START, { type: 'DICTATE_START' }),
  dictateAudioChunk: (pcm: ArrayBuffer) =>
    ipcRenderer.invoke(IPC_INTENT_CHANNELS.DICTATE_AUDIO_CHUNK, {
      type: 'DICTATE_AUDIO_CHUNK',
      pcm,
      sampleRate: 16000,
      channels: 1,
    }),
  dictateStop: () =>
    ipcRenderer.invoke(IPC_INTENT_CHANNELS.DICTATE_STOP, { type: 'DICTATE_STOP' }),
  pauseToggle: () =>
    ipcRenderer.invoke(IPC_INTENT_CHANNELS.PAUSE_TOGGLE, { type: 'PAUSE_TOGGLE' }),
  panicExit: () =>
    ipcRenderer.invoke(IPC_INTENT_CHANNELS.PANIC_EXIT, { type: 'PANIC_EXIT' }),

  // ---- Reverse-channel subscriptions (main -> renderer) -------------------
  // Each returns an unsubscribe function so callers can clean up on unmount.
  onFsmState: (cb: (e: { state: string; previous: string; reason: string }) => void) => {
    const handler = (_: IpcRendererEvent, payload: { state: string; previous: string; reason: string }) =>
      cb(payload);
    ipcRenderer.on(IPC_EVENT_CHANNELS.FSM_STATE, handler);
    return () => {
      ipcRenderer.removeListener(IPC_EVENT_CHANNELS.FSM_STATE, handler);
    };
  },
  onToast: (cb: (t: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }) => void) => {
    const handler = (
      _: IpcRendererEvent,
      payload: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number },
    ) => cb(payload);
    ipcRenderer.on(IPC_EVENT_CHANNELS.TOAST_SHOW, handler);
    return () => {
      ipcRenderer.removeListener(IPC_EVENT_CHANNELS.TOAST_SHOW, handler);
    };
  },
  onDictateResult: (cb: (r: { success: boolean; error?: string }) => void) => {
    const handler = (_: IpcRendererEvent, payload: { success: boolean; error?: string }) => cb(payload);
    ipcRenderer.on(IPC_EVENT_CHANNELS.DICTATE_RESULT, handler);
    return () => {
      ipcRenderer.removeListener(IPC_EVENT_CHANNELS.DICTATE_RESULT, handler);
    };
  },
  onSettingsUpdated: (cb: (e: { settings: unknown }) => void) => {
    const handler = (_: IpcRendererEvent, payload: { settings: unknown }) => cb(payload);
    ipcRenderer.on(IPC_EVENT_CHANNELS.SETTINGS_UPDATED, handler);
    return () => {
      ipcRenderer.removeListener(IPC_EVENT_CHANNELS.SETTINGS_UPDATED, handler);
    };
  },

  // ---- RPC (settings + model download) ------------------------------------
  getSettings: () => ipcRenderer.invoke(IPC_RPC_CHANNELS.SETTINGS_GET),
  setSettings: (patch: Record<string, unknown>) =>
    ipcRenderer.invoke(IPC_RPC_CHANNELS.SETTINGS_SET, patch),
  downloadModel: (variant: 'base' | 'small') =>
    ipcRenderer.invoke(IPC_RPC_CHANNELS.MODEL_DOWNLOAD, variant),

  // ---- Background mode + auto-launch RPCs (TASK #v2.21/#v2.31) ------------
  /**
   * Set backgroundMode. When `enabled === true`, main shows a confirmation
   * dialog explaining the privacy implications; on cancel, the persisted
   * value stays false. On disabled (false), no dialog — persisted immediately.
   */
  setBackgroundMode: (enabled: boolean) =>
    ipcRenderer.invoke(IPC_RPC_CHANNELS.SET_BACKGROUND_MODE, enabled) as Promise<{ ok: boolean }>,
  /**
   * Toggle Windows auto-launch. Calls app.setLoginItemSettings in main.
   * Idempotent on the OS side.
   */
  setAutoLaunch: (enabled: boolean) =>
    ipcRenderer.invoke(IPC_RPC_CHANNELS.SET_AUTO_LAUNCH, enabled) as Promise<{ ok: boolean }>,

  // ---- Action execution RPC (TASK #v2.63) ---------------------------------
  /**
   * Dispatch an ActionDescriptor for ActionExecutor to run in main. The action
   * is plumbed through unchanged; main zod-validates against the canonical
   * `ActionDescriptor` schema in `@shared/bindings`. On invalid payload main
   * returns `{ok:false, error:'invalid_payload'}` and logs only field paths.
   */
  executeAction: (action: ActionDescriptorPayload) =>
    ipcRenderer.invoke(IPC_RPC_CHANNELS.EXECUTE_ACTION, action) as Promise<{
      ok: boolean;
      error?: string;
    }>,

  // ---- File picker RPC (TASK #v2.75, AREA v2-8) ----------------------------
  /**
   * Open a native OS file-picker dialog. Used by the ActionEditor's
   * `launch_app` form so the user can browse to an executable. Returns
   * `{path: null}` on cancel; the absolute path string otherwise. The main
   * handler clamps the dialog's `properties` to `['openFile']` regardless of
   * what the renderer requests, so the renderer cannot upgrade this to e.g.
   * an "openDirectory" picker.
   */
  pickFile: (
    opts?: { title?: string; filters?: { name: string; extensions: string[] }[] },
  ) =>
    ipcRenderer.invoke(IPC_RPC_CHANNELS.PICK_FILE, opts ?? {}) as Promise<{
      path: string | null;
    }>,

  // ---- Profile switcher RPC (TASK #v2.67) ---------------------------------
  /**
   * Switch the active binding profile. Main validates that the id exists in
   * `settings.bindingProfiles` and persists `activeProfileId`; SettingsStore
   * fires `settings:updated` which the renderer's BindingDispatcher consumes.
   */
  setActiveProfile: (id: string) =>
    ipcRenderer.invoke(IPC_RPC_CHANNELS.SET_ACTIVE_PROFILE, id) as Promise<{
      ok: boolean;
      error?: string;
    }>,

  // ---- Control source RPC + reverse channel (cursor-control plan, Blocco 4) ----
  /**
   * Flip the authoritative ControlSource. Used by the reclaim-gesture detector
   * (Blocco 5) to take HandControl back from physical-mouse mode. Main
   * validates `source ∈ {'HAND','MOUSE'}` and forwards to ControlStateService.
   * Idempotent: setting the same source returns `{ok:true}` but does not
   * re-broadcast a change event.
   */
  setControlSource: (source: 'HAND' | 'MOUSE') =>
    ipcRenderer.invoke(IPC_RPC_CHANNELS.SET_CONTROL_SOURCE, source) as Promise<{
      ok: boolean;
    }>,
  /**
   * Subscribe to ControlSource transitions. Main emits this every time the
   * source flips (auto-detect, reclaim RPC, or any future writer). Returns an
   * unsubscribe fn. Listeners across HUD / indicator window / ghost see the
   * same event in lockstep.
   */
  onControlSourceChanged: (
    cb: (e: { source: 'HAND' | 'MOUSE'; previous: 'HAND' | 'MOUSE'; reason: string }) => void,
  ) => {
    const handler = (
      _: IpcRendererEvent,
      payload: { source: 'HAND' | 'MOUSE'; previous: 'HAND' | 'MOUSE'; reason: string },
    ) => cb(payload);
    ipcRenderer.on(IPC_EVENT_CHANNELS.CONTROL_SOURCE_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC_EVENT_CHANNELS.CONTROL_SOURCE_CHANGED, handler);
    };
  },

  // ---- Ghost overlay reverse channels (TASK #v2.23..#v2.25) ---------------
  /** Renderer-of-main → main: forward landmarks for the ghost. Throttled in caller. */
  pushGhostFrame: (landmarks: number[][][]) => {
    ipcRenderer.send(IPC_GHOST_CHANNELS.FRAME_UPDATE_FROM_RENDERER, landmarks);
  },
  /** Main → ghost renderer: receive a forwarded landmark frame. */
  onGhostFrame: (cb: (landmarks: number[][][]) => void) => {
    const handler = (_: IpcRendererEvent, payload: number[][][]) => cb(payload);
    ipcRenderer.on(IPC_GHOST_CHANNELS.FRAME_FORWARD_TO_GHOST, handler);
    return () => {
      ipcRenderer.removeListener(IPC_GHOST_CHANNELS.FRAME_FORWARD_TO_GHOST, handler);
    };
  },
  /** Main → ghost renderer: receive a config update. */
  onGhostConfig: (
    cb: (config: { showCamera: boolean; showSkeleton: boolean; showStateLabel: boolean; opacity: number }) => void,
  ) => {
    const handler = (_: IpcRendererEvent, payload: {
      showCamera: boolean;
      showSkeleton: boolean;
      showStateLabel: boolean;
      opacity: number;
    }) => cb(payload);
    ipcRenderer.on(IPC_GHOST_CHANNELS.CONFIG_TO_GHOST, handler);
    return () => {
      ipcRenderer.removeListener(IPC_GHOST_CHANNELS.CONFIG_TO_GHOST, handler);
    };
  },
  /** Main → ghost renderer: receive an FSM state label. */
  onGhostState: (cb: (state: string) => void) => {
    const handler = (_: IpcRendererEvent, payload: string) => cb(payload);
    ipcRenderer.on(IPC_GHOST_CHANNELS.STATE_TO_GHOST, handler);
    return () => {
      ipcRenderer.removeListener(IPC_GHOST_CHANNELS.STATE_TO_GHOST, handler);
    };
  },

  // ---- Cursor-feedback overlay reverse channels (TASK #v2.37) -------------
  // LISTEN-only — the feedback renderer NEVER sends back to main. Privacy:
  // these channels carry only screen-pixel coordinates + action-kind enums +
  // CursorFeedbackConfig (toggles + hex color strings). Never transcripts.
  /** Main → feedback renderer: cursor moved to absolute screen pixel (xPx, yPx). */
  onCursorAt: (cb: (e: { xPx: number; yPx: number }) => void) => {
    const handler = (_: IpcRendererEvent, payload: { xPx: number; yPx: number }) => cb(payload);
    ipcRenderer.on(IPC_FEEDBACK_CHANNELS.CURSOR_AT, handler);
    return () => {
      ipcRenderer.removeListener(IPC_FEEDBACK_CHANNELS.CURSOR_AT, handler);
    };
  },
  /** Main → feedback renderer: action fired (kind + click point). */
  onAction: (cb: (e: { kind: FeedbackActionKind; xPx: number; yPx: number }) => void) => {
    const handler = (
      _: IpcRendererEvent,
      payload: { kind: FeedbackActionKind; xPx: number; yPx: number },
    ) => cb(payload);
    ipcRenderer.on(IPC_FEEDBACK_CHANNELS.ACTION_FIRED, handler);
    return () => {
      ipcRenderer.removeListener(IPC_FEEDBACK_CHANNELS.ACTION_FIRED, handler);
    };
  },
  /** Main → feedback renderer: full CursorFeedbackConfig (toggles + colors). */
  onCursorFeedbackConfig: (cb: (cfg: FeedbackConfig) => void) => {
    const handler = (_: IpcRendererEvent, payload: FeedbackConfig) => cb(payload);
    ipcRenderer.on(IPC_FEEDBACK_CHANNELS.CONFIG_TO_FEEDBACK, handler);
    return () => {
      ipcRenderer.removeListener(IPC_FEEDBACK_CHANNELS.CONFIG_TO_FEEDBACK, handler);
    };
  },

  // ---- State indicator mini-overlay reverse channel (Blocco 6) ------------
  /**
   * Subscribe to the IndicatorState pushed by main on every FSM transition
   * AND every ControlSource flip. Listener is registered for the lifetime of
   * the indicator BrowserWindow; AppShell's `setState(...)` flows through
   * the IPC_INDICATOR_CHANNELS.STATE_TO_INDICATOR channel.
   *
   * Privacy: payload is the short enum string only — never user content.
   */
  onIndicatorState: (
    cb: (state: 'Hand Control' | 'Mouse Control' | 'Paused' | 'Dictating') => void,
  ) => {
    const handler = (
      _: IpcRendererEvent,
      payload: 'Hand Control' | 'Mouse Control' | 'Paused' | 'Dictating',
    ): void => cb(payload);
    ipcRenderer.on(IPC_INDICATOR_CHANNELS.STATE_TO_INDICATOR, handler);
    return () => {
      ipcRenderer.removeListener(IPC_INDICATOR_CHANNELS.STATE_TO_INDICATOR, handler);
    };
  },

  // ---- Lifecycle (background mode entered/exited) -------------------------
  onLifecycleBackgroundEntered: (cb: () => void) => {
    const handler = (): void => cb();
    ipcRenderer.on(IPC_EVENT_CHANNELS.LIFECYCLE_BACKGROUND_ENTERED, handler);
    return () => {
      ipcRenderer.removeListener(IPC_EVENT_CHANNELS.LIFECYCLE_BACKGROUND_ENTERED, handler);
    };
  },
  onLifecycleBackgroundExited: (cb: () => void) => {
    const handler = (): void => cb();
    ipcRenderer.on(IPC_EVENT_CHANNELS.LIFECYCLE_BACKGROUND_EXITED, handler);
    return () => {
      ipcRenderer.removeListener(IPC_EVENT_CHANNELS.LIFECYCLE_BACKGROUND_EXITED, handler);
    };
  },
};

contextBridge.exposeInMainWorld('handcontrol', handcontrol);

// Type augmentation — renderer imports `type HandControlAPI` only.
export type HandControlAPI = typeof handcontrol;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface Window {
    handcontrol: HandControlAPI;
  }
}
