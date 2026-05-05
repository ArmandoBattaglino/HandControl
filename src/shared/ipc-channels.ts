// HandControl — IPC channel name registry.
//
// Single source of truth for the wire-level channel strings. Both the preload
// bridge (`src/preload/index.ts`) and the main IPC bridge (`src/main/ipc/IPCBridge.ts`)
// import these constants — never inline string literals.
//
// Naming convention:
//   - Forward (renderer -> main, request/response):  `intent:<verb>`
//   - Reverse (main -> renderer, push events):        `<topic>:<event>`
//   - Bidirectional RPC (settings, model download):   `<topic>:<verb>`

// ---------------------------------------------------------------------------
// Forward channels: one per Intent type (renderer -> main, ipcRenderer.invoke)
// ---------------------------------------------------------------------------
export const IPC_INTENT_CHANNELS = {
  MOVE_CURSOR:         'intent:move-cursor',
  CLICK:               'intent:click',
  DRAG_START:          'intent:drag-start',
  DRAG_END:            'intent:drag-end',
  SHORTCUT:            'intent:shortcut',
  DICTATE_START:       'intent:dictate-start',
  DICTATE_AUDIO_CHUNK: 'intent:dictate-audio-chunk',
  DICTATE_STOP:        'intent:dictate-stop',
  PAUSE_TOGGLE:        'intent:pause-toggle',
  PANIC_EXIT:          'intent:panic-exit',
} as const;

// ---------------------------------------------------------------------------
// Reverse channels: main -> renderer push (webContents.send, ipcRenderer.on)
// ---------------------------------------------------------------------------
export const IPC_EVENT_CHANNELS = {
  /** FSMReducer/IPCBridge -> renderer on every authoritative transition. */
  FSM_STATE: 'fsm:state',
  /** AppShell, STTService, Watchdog, ShortcutGuard -> renderer for user-facing notifications. */
  TOAST_SHOW: 'toast:show',
  /** STTService -> renderer after transcription completes (success boolean only — no transcript). */
  DICTATE_RESULT: 'dictate:result',
  /** SettingsStore -> renderer after any persisted change. */
  SETTINGS_UPDATED: 'settings:updated',
  /** AppShell -> renderer when minimize fires while backgroundMode=true (TASK #v2.21). */
  LIFECYCLE_BACKGROUND_ENTERED: 'lifecycle:background-mode-entered',
  /** AppShell -> renderer when restore fires while backgroundMode=true (TASK #v2.21). */
  LIFECYCLE_BACKGROUND_EXITED: 'lifecycle:background-mode-exited',
  /**
   * ControlStateService -> renderer (and ghost / indicator) on every flip of
   * the active `ControlSource` (HAND ↔ MOUSE). Per
   * `cursor-control-and-state-indicator.md` Blocco 4 / Blocco 6.
   * Payload: `{ source, previous, reason }` — source/previous are 'HAND'|'MOUSE',
   * reason is an opaque short string used for diagnostics only.
   */
  CONTROL_SOURCE_CHANGED: 'control:source-changed',
} as const;

// ---------------------------------------------------------------------------
// Ghost overlay channels (TASK #v2.23..#v2.33). The ghost is a SECOND renderer
// process — it has its own webContents, its own preload, and no camera. Frame
// data (landmark coordinates only — NEVER raw pixels) flows
// renderer-of-main -> main -> ghost via the FRAME_UPDATE_FROM_RENDERER /
// FRAME_FORWARD_TO_GHOST pair.
// ---------------------------------------------------------------------------
export const IPC_GHOST_CHANNELS = {
  /** Main renderer -> main: latest landmarks at most 10 fps (DEC-024 privacy: landmarks only). */
  FRAME_UPDATE_FROM_RENDERER: 'ghost:frame-update-from-renderer',
  /** Main -> ghost renderer: forwarded landmark frame. */
  FRAME_FORWARD_TO_GHOST:     'ghost:frame',
  /** Main -> ghost renderer: ghostOverlay config so the renderer can toggle showCamera/showSkeleton/showStateLabel. */
  CONFIG_TO_GHOST:            'ghost:config',
  /** Main -> ghost renderer: latest FSM state label. */
  STATE_TO_GHOST:             'ghost:state',
} as const;

// ---------------------------------------------------------------------------
// State indicator window channels (Blocco 6 — triple-surface indicator). The
// indicator window is a SECOND auxiliary BrowserWindow (alongside main HUD,
// ghost overlay, and feedback overlay). Always-on-top click-through tile that
// shows the current IndicatorState (Hand Control / Mouse Control / Paused /
// Dictating). AppShell pushes state to it on every FSM transition AND on every
// ControlSource flip.
// ---------------------------------------------------------------------------
export const IPC_INDICATOR_CHANNELS = {
  /** Main -> indicator renderer: latest IndicatorState string. */
  STATE_TO_INDICATOR: 'indicator:state',
} as const;

// ---------------------------------------------------------------------------
// Cursor-feedback overlay channels (TASK #v2.35..#v2.50, AREA v2-5 Feature
// 3-bis). The feedback window is a SECOND auxiliary BrowserWindow (a third
// renderer process — alongside main HUD + ghost). It paints a fullscreen
// transparent click-through canvas over the primary display and reacts to:
//   - cursor moves (every successful MOVE_CURSOR Intent)
//   - actions (LEFT/RIGHT click, DRAG_START, ctrl+c → COPY, ctrl+v → PASTE)
//
// Privacy invariant: this renderer NEVER receives transcripts, audio, or any
// sensitive content — only cursor coordinates and action-kind enums.
// ---------------------------------------------------------------------------
export const IPC_FEEDBACK_CHANNELS = {
  /** Main -> feedback renderer: cursor moved to absolute screen pixel (xPx, yPx). Throttled at source. */
  CURSOR_AT:          'cursor-feedback:cursor-at',
  /** Main -> feedback renderer: action fired ({ kind, xPx, yPx }) — renderer draws ripple/flash. */
  ACTION_FIRED:       'cursor-feedback:action-fired',
  /** Main -> feedback renderer: full CursorFeedbackConfig (toggles + colors). */
  CONFIG_TO_FEEDBACK: 'cursor-feedback:config',
} as const;

// ---------------------------------------------------------------------------
// Bidirectional RPC channels (request/response with non-empty payloads in both
// directions). settings:* is invoked by the settings UI; model:download streams
// progress via 'model:download:progress'.
// ---------------------------------------------------------------------------
export const IPC_RPC_CHANNELS = {
  SETTINGS_GET:           'settings:get',
  SETTINGS_SET:           'settings:set',
  MODEL_DOWNLOAD:         'model:download',
  MODEL_DOWNLOAD_PROGRESS: 'model:download:progress',
  /** TASK #v2.21/#v2.29: enabling backgroundMode requires a confirm dialog in main.
   *  Renderer calls this RPC; main shows dialog and persists only on confirm. */
  SET_BACKGROUND_MODE:    'app:set-background-mode',
  /** TASK #v2.31: toggle Windows auto-launch. */
  SET_AUTO_LAUNCH:        'app:set-auto-launch',
  /** TASK #v2.63: BindingDispatcher → main RPC; main routes to ActionExecutor. */
  EXECUTE_ACTION:         'action:execute',
  /** TASK #v2.67: Tray profile switcher → main; main mutates SettingsStore.activeProfileId. */
  SET_ACTIVE_PROFILE:     'profile:set-active',
  /** TASK #v2.75: ActionEditor's launch_app form → main shows native open-file dialog. */
  PICK_FILE:              'dialog:pick-file',
  /**
   * Renderer (reclaim-gesture detector — Blocco 5) → main: flip the active
   * ControlSource. Main validates payload ∈ {'HAND','MOUSE'} and forwards to
   * ControlStateService. Per `cursor-control-and-state-indicator.md` Step 11.
   */
  SET_CONTROL_SOURCE:     'control:set-source',
} as const;

export type IPCIntentChannel = (typeof IPC_INTENT_CHANNELS)[keyof typeof IPC_INTENT_CHANNELS];
export type IPCEventChannel = (typeof IPC_EVENT_CHANNELS)[keyof typeof IPC_EVENT_CHANNELS];
export type IPCRpcChannel = (typeof IPC_RPC_CHANNELS)[keyof typeof IPC_RPC_CHANNELS];
export type IPCGhostChannel = (typeof IPC_GHOST_CHANNELS)[keyof typeof IPC_GHOST_CHANNELS];
export type IPCFeedbackChannel = (typeof IPC_FEEDBACK_CHANNELS)[keyof typeof IPC_FEEDBACK_CHANNELS];
export type IPCIndicatorChannel = (typeof IPC_INDICATOR_CHANNELS)[keyof typeof IPC_INDICATOR_CHANNELS];
export type IPCChannel =
  | IPCIntentChannel
  | IPCEventChannel
  | IPCRpcChannel
  | IPCGhostChannel
  | IPCFeedbackChannel
  | IPCIndicatorChannel;
