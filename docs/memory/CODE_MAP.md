# Code Map

_Live function/component graph. Updated by code-mapper after every implementation task._

**Last updated:** 2026-05-04 (AREA v2-6 Action Engine — NEW `src/main/actions/ActionExecutor.ts` (9-kind dispatcher; defaultSpawn locks shell:false + detached + stdio:'ignore' + unref; launch_app rejects shell-meta + UNC + args with nl/cr/nul; open_url http(s)-only allow-list; macro caps 20 steps + 5s/step + 30s total + depth 1; PRIVACY: text/args/full-path/full-url NEVER in console or logger), NEW `src/main/actions/ActionLogger.ts` (JSON-Lines append-only at userData/handcontrol-actions.log, 1MB rotation, swallows IO errors). Extended `OSController` with `clickMiddle()` + `typeArbitraryShortcut(keys[])` (KEY_TOKEN_MAP + RESERVED_KEY_TOKENS) + `sendSystemKey(cmd)` (AudioVolUp/Down/Mute/AudioPlay; brightness throws unsupported). Updated `AppShell` to instantiate ActionLogger + ActionExecutor after FSMReducer + STT, deps include shell.openExternal + defaultSpawn + bridge.emitToast; ref pinned at `(bridge as unknown).__actionExecutor` for v2-7 BindingDispatcher pickup.)

## Implemented modules

### Renderer — capture
- `src/renderer/capture/CameraCapture.ts`
  - exports: `CameraCapture` class, `DEFAULT_CONSTRAINTS`, `CameraPermissionDeniedError`, `NoCameraDeviceError`, `CameraUnknownError`, types `CameraError` / `CameraErrorKind`.
  - public API: `start(): Promise<HTMLVideoElement>`, `stop(): void`, `getStream(): MediaStream | null`, `onError(cb)`.
  - invariants: `audio: false` always; one of three typed errors thrown on getUserMedia rejection.

### Renderer — tracking
- `src/renderer/tracking/HandTracker.ts`
  - exports: `HandTracker` class, type re-exports `HandLandmarkerResult`, `NormalizedLandmark`, types `FrameCallback`, `HandTrackerOptions`.
  - public API: `init(): Promise<void>`, `bindVideo(video)`, `onFrame(cb)`, `getFps(): number`, `dispose()`.
  - invariants: NEW Tasks Vision API only; relative paths `./mp/wasm` + `./mp/hand_landmarker.task`; GPU delegate with one CPU fallback on rejection.
- `src/renderer/tracking/GestureClassifier.ts`
  - exports: `classifyFrame()` (pure), helpers `palmCenter()` / `handBboxDiagonal()`, types `Hand`, `GestureLabel`, `ClassifiedHand`, `Point2`, `ClassifyOpts`.
  - 8 gesture labels: `idle`, `pinch_thumb_index`, `pinch_thumb_middle`, `fist`, `open_palm`, `thumbs_up`, `scissors_close`, `palm_flick_down`.
  - signature: `classifyFrame(landmarks, handedness, prior?, timestamp?, opts?)` where `opts: { pinchThreshold?, openPalmRadius? }` overrides the default thresholds (TASK #v2.19 calibration consumption). When `opts.pinchThreshold` is set, ENTER bound = opts value, EXIT = enter + 0.03 hysteresis margin.
  - invariants: pure module; no `electron`/`fs`/`node:*` imports; no `Date.now()`.

### Renderer — calibration
- `src/renderer/calibration/CalibrationWizard.ts`
  - exports: `CalibrationWizard` class, `STEP_TIMEOUTS_MS` constants, types `CalibrationStepKind`, `CalibrationWizardOpts`.
  - public API: `start()`, `abort()`, `skip()`, `isRunning(): boolean`, `getStep(): CalibrationStepKind`, `render(now: number): void`, `hitsSkipButton(x, y): boolean`.
  - 5-step state machine: intro (800ms) → hand_range (8s cap, 1s stable) → pinch_threshold (1s steady, clamps [0.02, 0.10]) → open_palm (1s steady, clamps [0.2, 0.8]) → dominant_hand (2s window, vy>0.4 wave) → optimal_distance (1s steady bbox diagonal, clamps [0.05, 1.0]) → review → done (commits via `onComplete(CalibrationData)`).
  - invariants: NO `electron`/`fs`/`Date.now`; NO console.log/info/debug/warn/error of landmark or distance values (privacy invariant tested).
  - Visual style: black 62% scrim, cyan title, magenta Skip button, cyan progress bar, accumulating cyan rectangle during hand_range step.

### Renderer — filter
- `src/renderer/filter/OneEuroFilter.ts`
  - exports: `OneEuroFilter` class, `DEFAULT_ONEEURO`, type `OneEuroParams`.
  - public API: `filter(x, tMs): number`, `reset(): void`.
  - invariants: Casiez 2012 algorithm; defaults locked at `(1.0, 0.007, 1.0)`; per-sample `freq` from timestamp delta (no hardcoded 30 fps).

### Renderer — overlay (AREA 3 + Blocco 6)
- `src/renderer/overlay/OverlayRenderer.ts`
  - exports: `OverlayRenderer` class, type `ToastInput`.
  - public API: `start()` / `stop()` / `dispose()`; `drawSkeleton(landmarks, handedness)`; `setFsmState(state, reason?)`; `showToast(toast)`; `setTranscribing(on)`; `toggleCheatsheet()`; `setActiveMode(active)`; `playClick(volume?)`; `playPinchSound()`; **`setCalibrationIncomplete(visible: boolean)`** + **`onCalibrationBannerClick(handler: () => void)`** (TASK #v2.15 — persistent magenta neon banner top-center); **`setIndicatorState(state: IndicatorState | null)`** + **`setIndicatorVisible(boolean)`** (Blocco 6 — 140×30 banner top-center with colored dot + monospace label; cyan/gray/amber/magenta).
  - invariants: HUD canvas is `pointer-events: none` for HUD layers; DPR-correct backing store (canvas.width = cssW * dpr, ctx.setTransform(dpr,…)); cheatsheet visible by default; toast auto-dismiss after `durationMs ?? 4000`; lazy AudioContext (created on first audio call); never reads transcript text — `setTranscribing(boolean)` only; calibration banner persists until `setCalibrationIncomplete(false)` (no auto-dismiss); indicator banner draws AFTER skeleton + HUD chrome AND BEFORE wizard layer so wizard always wins on top.

### Renderer — indicator (Blocco 6)
- `src/renderer/indicator/indicator.html` + `indicator-renderer.ts` — minimal renderer for the StateIndicatorWindow. CSP-clean; no inline scripts. CSS panel rgba(10,14,26,0.85) bg + cyan border + glow; flex row with 10-px circle dot + 12-px monospace label. Renderer subscribes `window.handcontrol.onIndicatorState`, maps the 4 IndicatorState values to color (cyan/gray/amber/magenta) + Italian label (Mani/Mouse/Pausa/Dettatura), recolors `#dot.background`, `#text.color`, `#indicator.borderColor + boxShadow`. Default `Hand Control` / `Mani` applied on load. NEVER receives transcripts/audio — only the short IndicatorState enum string.

### Renderer — audio (AREA 6)
- `src/renderer/audio/MicCapture.ts`
  - exports: `MicCapture` class, types `MicCaptureApi`, `MicError`, `MicErrorKind`.
  - public API: `constructor(api: MicCaptureApi)`, `start(): Promise<void>`, `stop(): Promise<void>`, `isRecording(): boolean`, `getStartedAt(): number`, `setOnError(cb)`.
  - invariants: `getUserMedia({ audio: true, video: false })` (mic-side; camera-side stays `audio:false`); `AudioContext({ sampleRate: 16000 })`; AudioWorkletNode (`pcm-worklet`) preferred, ScriptProcessorNode fallback; PCM buffer is transferable Int16 ArrayBuffer (1600 samples / ~100 ms); NEVER `console.log`s the buffer (PRD §9 MUST-S-04); on `stop()` nullifies all audio refs; idempotent stop; typed errors `mic_permission_denied` / `no_mic_device` / `audio_context_failed` / `unknown`.
- `src/renderer/audio/pcm-worklet.js` (plain JS asset, served via `new URL('./pcm-worklet.js', import.meta.url)`)
  - `AudioWorkletProcessor` named `pcm-worklet`; per `process()` accumulates Float32 → Int16; on fill (1600 samples) posts `port.postMessage(out.buffer, [out.buffer])` so the buffer is *transferred* (not copied) to the main thread.

### Renderer — intents (AREA 3)
- `src/renderer/intents/IntentEmitter.ts`
  - exports: `IntentEmitter` class, types `PreloadAPI`, `IntentAck`, `EmitterMode`, `OneEuroParams`.
  - public API: `process(hands, tMs)`; `getMode()`; `setMode(mode)`; `reset()`; **`setCalibration(cal: CalibrationData | null)`** + **`getCalibration()`** (TASK #v2.19).
  - invariants: never imports `ipcRenderer` — every Intent goes through the supplied `PreloadAPI`; cursor emits only when right-hand label is `idle`; cursor throttled to ~30 Hz (CURSOR_THROTTLE_MS=33); per-Intent cooldowns (CLICK 300, SHORTCUT 500, DICTATE 800, PAUSE 1500); DICTATING mode suppresses cursor+click+shortcut emits; PAUSED suppresses everything; pulses (scissors_close, palm_flick_down) only fire on rising edge; left-hand swipe via 300ms wrist-velocity window with 0.6 normalized-units/sec dominant-axis threshold.
  - calibration mapping (DEC-021 + TASK #v2.19): private `mapToScreen(x, y)` — without calibration → `(1 - x, y)` mirror-only; with calibration → linearly remap `(x, y)` from `[rect.x1, rect.x2] × [rect.y1, rect.y2]` to `[0, 1]²`, clamp, then mirror X. Degenerate rect (width or height < 0.01) silently falls back to mirror-only.

### Renderer — settings (AREA 7 + AREA v2-8)
- `src/renderer/settings/SettingsPanel.ts`
  - exports: `toggleSettingsPanel(deps)`, `closePanel()`, `isPanelOpen()`, types `RendererSettings`, `RendererCalibration`, `RendererGhostOverlay`, `RendererCursorFeedback`, `FilterSettings`.
  - public API: `toggleSettingsPanel({ getSettings, setSettings, downloadModel, onSettingsUpdated, onStartCalibration?, setBackgroundMode?, setAutoLaunch?, pickFile?, getDispatcher?, showToast? })` — idempotent open/close.
  - **AREA v2-8 layout**: 5-tab vanilla-TS shell (Generale / Sfondo & Ghost / Feedback / Gesti / Avanzate). All panes mounted EAGERLY (only `display` toggles) so existing tests can still resolve `hc-set-bg`/`hc-set-volume`/`hc-set-fb-*`/`hc-set-ghost-*` regardless of active tab. Active-tab styling toggles via plain `className` swap (no `dataset`/`classList`).
  - Generale tab: Whisper model, Behavior, Audio, Calibrazione (TASK #v2.17 — last-calibration text + "Ricalibra mani" button).
  - Sfondo & Ghost tab: backgroundMode toggle (live RPC with confirm dialog), autoLaunchAtLogin (live RPC), ghost-overlay sub-section (greyed when bg=false).
  - Feedback tab: master toggle + movement/click effect toggles + 5 color pickers (Feature 3-bis).
  - Gesti tab: wraps `BindingsTab` (see below).
  - Avanzate tab: pinch threshold, mincutoff, beta sliders.
  - invariants: vanilla TS, no UI framework; module-level `mountedRoot` so toggle is idempotent; reads draft via `deps.getSettings()` on open; Save dispatches a Partial<Settings> patch via `deps.setSettings`; subscribes to `onSettingsUpdated` for live external refresh; outside-click + Cancel close without saving; renderer never reaches into main code (RendererSettings shape mirrors `SettingsStore.Settings` but is declared locally); "Ricalibra mani" closes the panel and calls `deps.onStartCalibration?.()` (AppRoot routes to the wizard).
- `src/renderer/settings/BindingsTab.ts` (NEW, TASK #v2.71/#v2.81/#v2.83)
  - exports: `renderBindingsTab(host, state, deps)` + `BindingsTabState`/`BindingsTabDeps` types.
  - Profile selector + management buttons: Nuovo (prompt + UUID + new profile, switches active), Rinomina (in-place rename), Duplica (clones with " (copia)" suffix + switches active), Elimina (confirm; blocked when only one profile remains, with warn toast; switches active to first remaining), Esporta (Blob + temporary `<a download>` with filename `handcontrol-profile-<safeName>-<date>.json`), Importa (file input → text → JSON.parse → `BindingProfileSchema.safeParse`; on success appends with FRESH UUID; on failure category-level toast + state UNCHANGED — file content NEVER logged).
  - Bindings table: rows per binding with [Gesto / Mano / Azione / Parametri / Abilitato / Modifica / Test / Elimina]. `summarizeAction` truncates launch_app paths to last 24 chars and shows only URL hostname for open_url.
  - "Aggiungi binding" → opens ActionEditor for a fresh draft; "Reset al default" replaces active profile bindings with `makeDefaultBindingProfile().bindings` after confirm.
  - **Test mode** (TASK #v2.79): per-row "Test" button calls `deps.getDispatcher().setProfile(singletonProfile)`, shows banner + "Esci dalla modalità test" button that restores the original profile reference.
- `src/renderer/settings/ActionEditor.ts` (NEW, TASK #v2.73)
  - exports: `openActionEditor({ initial, onSave, onCancel, deps?, hideMacro? })` returning a `close()` function.
  - Modal sub-panel layered above the SettingsPanel (own backdrop at z-index 1100). Gesture dropdown (GESTURE_LABELS + preserves custom strings like swipe_*); Hand dropdown (Sinistra/Destra/Entrambe); optional Composite section (toggle reveals partner gesture + hand dropdowns); Enabled toggle; 9-kind action dropdown.
  - Per-kind forms:
    - `click`: button picker LEFT/RIGHT/MIDDLE.
    - `shortcut`: chord recorder via keydown event (Ctrl/Shift/Alt/Win + key); ESC NOT captured so panel-level ESC handler still fires; high-risk warning + ack checkbox sets `highRiskAcknowledged: true`; save blocked without ack when chord matches `HIGH_RISK_SHORTCUTS`.
    - `launch_app`: text input + Sfoglia button (calls `deps.pickFile`) + args textarea (one per line).
    - `open_url`: text input validated against `^https?://`.
    - `type_text`: textarea with live char counter (max 2000).
    - `macro`: nested step list — kind dropdown excludes `macro` to enforce schema's depth-1 cap; max 20 steps; per-step delayMs input.
    - `pause_toggle` / `ptt`: no params (label only).
    - `system`: cmd dropdown (vol_up/down/mute/media_play_pause/brightness_up/down).
  - Save validates via `GestureBindingSchema.safeParse` (canonical zod schema) plus UI-level pre-checks for clearer error messages. On failure, inline error banner appears; modal stays open. On success, calls `onSave(validatedBinding)` and closes.
  - Privacy: NEVER logs path/url/text/args contents.
- `src/renderer/settings/settings.css`
  - CSS variables `--hc-cyan`/`--hc-magenta`/`--hc-amber`/`--hc-bg-panel`/`--hc-border`/`--hc-shadow`/`--hc-mono`; matches OverlayRenderer neon palette. Added (v2-8): `.hc-tab-bar`/`.hc-tab-btn`/`.hc-tab-btn-active`/`.hc-tab-pane`/`.hc-bindings-test-banner`/`.hc-bindings-row*`/`.hc-action-editor*` classes.

### Renderer — root (AREA 7)
- `src/renderer/AppRoot.ts` (entry, replaces removed `main.ts`)
  - exports: `bootstrap(): Promise<BootHandle>` where `BootHandle = { dispose, startCalibrationWizard, isCalibrationWizardActive }` (TASK #v2.11 added the calibration members) — auto-invoked on `DOMContentLoaded` unless `__HC_TEST__` is set.
  - flow: getSettings → construct OverlayRenderer/CameraCapture/HandTracker/MicCapture/IntentEmitter → seed `emitter.setCalibration(settings.calibration)` → if `settings.calibrationCompleted!==true` show banner + auto-start wizard → overlay.start → camera.start → tracker.init → tracker.bindVideo → tracker.onFrame(result, t) → classifyFrame(landmarks, handedness, prior, t, opts) (opts pulls `pinchThreshold`+`openPalmRadius` from current calibration); when wizard active routes to `wizard.render(now)`; otherwise overlay.drawSkeleton + emitter.process. Subscribes to all 4 reverse channels with payload schema validation; settings:updated re-pushes calibration into emitter and toggles banner visibility.
  - invariants: ONLY uses `window.handcontrol.*` for IPC (no `ipcRenderer`/`window.require`/electron import); F1 → overlay.toggleCheatsheet; F2 → toggleSettingsPanel (deps include `onStartCalibration: startCalibrationWizard`); on FSM transition INTO 'DICTATING' starts mic + setTranscribing(true); on transition OUT stops mic + clears flag; on entering 'CLICKING' plays click sound; **privacy guard MUST-S-04**: dictate:result with any forbidden field [`transcript`,`text`,`pcm`,`samples`,`audio`,`audioData`,`rawText`] is dropped + error toast emitted; beforeunload disposes camera/tracker/overlay/mic and unsubscribes all channels.

### Preload (AREA 4)
- `src/preload/index.ts`
  - exports `HandControlAPI` type. Exposes `window.handcontrol` via `contextBridge.exposeInMainWorld`.
  - Forward Intents (10): `moveCursor`, `click`, `dragStart`, `dragEnd`, `shortcut`, `dictateStart`, `dictateAudioChunk`, `dictateStop`, `pauseToggle`, `panicExit` — each builds an Intent payload with the `type` discriminator and `ipcRenderer.invoke`s the `IPC_INTENT_CHANNELS[*]` channel.
  - Reverse subscribers (4): `onFsmState`, `onToast`, `onDictateResult`, `onSettingsUpdated` — each registers an `ipcRenderer.on` listener and returns an unsubscribe function.
  - RPC (3): `getSettings`, `setSettings`, `downloadModel`.
  - invariants: ONLY allowed importer of `electron`'s `ipcRenderer`; channel strings imported from `@shared/ipc-channels`, no inline literals; surface is closed (no `...rest`).

### Main — IPC (AREA 4)
- `src/main/ipc/IPCBridge.ts`
  - exports: `IPCBridge` class, `IntentAck` type, `IntentHandler` interface.
  - public API: `constructor(handler: IntentHandler)`, `attachWindow(win)`, `registerIntentHandlers()`, `emitFsmState(state, previous, reason)`, `emitToast({level, message, durationMs?})`, `emitDictateResult({success, error?})`, `emitSettingsUpdated(settings)`, `dispose()`.
  - invariants: every Intent channel zod-validated (`IntentSchema.safeParse`); `invalid_payload` log echoes ONLY field paths, never payload (MUST-S-04 PCM privacy); handler exception → `{ok:false, reason:'mode_invariant'}`; `emitDictateResult` shape is TS-enforced `{success, error?}` only (no transcript).

### Main — OS actuation (AREA 5 + AREA v2-6)
- `src/main/os/OSController.ts`
  - exports: `OSController` class, `ShortcutKind` type, `SystemKeyCmd` type.
  - public API: `moveCursor(xNorm, yNorm)`, `click('LEFT'|'RIGHT')`, **`clickMiddle()`** (TASK #v2.51), `dragStart/dragMove/dragEnd(xNorm, yNorm)`, `sendShortcut(ShortcutKind)`, **`typeArbitraryShortcut(keys: readonly string[])`** (TASK #v2.51), `typeText(text)`, **`sendSystemKey(cmd: SystemKeyCmd)`** (TASK #v2.51), `pasteWithClipboardRestore(text)`, `panicReleaseAll()`, `getHeldModifiers()`, `getHeldMouseButton()`, `onAction(cb)` (AREA v2-5), `dispose()`.
  - invariants: SOLE importer of `@nut-tree-fork/nut-js` (lint-enforced); coords `[0,1]→pixels` via cached `screen.width()/height()` (lazy on first call); ALL chords use atomic `keyboard.type(...)` — never `pressKey`/`releaseKey` (Research C #1); `panicReleaseAll` releases 8 modifiers + held mouse button best-effort, swallows individual failures, never throws; `pasteWithClipboardRestore` save→write→Ctrl+V→150ms→restore (FR-V-06); `dispose` panic-releases then locks.
  - v2-6 extensions: `typeArbitraryShortcut` uses module-level `KEY_TOKEN_MAP` (case-insensitive) covering modifiers (Ctrl/Shift/Alt/Win/Super/Meta/Cmd), letters a-z, digits 0-9, F1..F24, arrows, whitespace/control (Enter/Tab/Esc/Space/Backspace/Delete/Insert/Home/End/PageUp/PageDown), punctuation; `RESERVED_KEY_TOKENS = {esc, escape}` so the panic accelerator can never be remapped; throws on unknown/empty/reserved tokens (NEVER silently no-ops a partial chord — could leave a modifier stuck). `sendSystemKey` maps to `Key.AudioVolUp/AudioVolDown/AudioMute/AudioPlay`; brightness commands throw `Error('unsupported')` (nut-js fork has no brightness virtual key).

### Main — actions (AREA v2-6)
- `src/main/actions/ActionExecutor.ts`
  - exports: `ActionExecutor` class, `defaultSpawn` (production wrapper), types `ActionExecutorDeps`, `ActionResult`, `OpenExternalFn`, `SpawnFn`, `SyntheticIntentEmitter`.
  - public API: `constructor(deps)`, `execute(action: ActionDescriptor, depth?: number): Promise<{ok, error?}>`.
  - invariants: NEVER throws — every dispatch path try/catch'd; top-level belt-and-braces translates uncaught throws to `{ok:false, error:'invalid_action'}`. 9 dispatch branches (click | shortcut | launch_app | open_url | type_text | macro | pause_toggle | ptt | system). Dependency-injected (`os`, `emitIntent`, `openExternal`, `spawn`, `logger`, optional `onToast`) — decoupled from electron + child_process for testability.
  - SECURITY (launch_app): `defaultSpawn` locks `{detached:true, stdio:'ignore', shell:false, windowsHide:false}` + `child.unref()`; rejects empty path, paths with shell-meta `[& | ; < > $ \` " ' \n \r]`, UNC paths (`\\` / `//` prefix), args with `[\n \r \0]`; `fs.access(path, F_OK)` existence check (Windows X_OK is meaningless — always passes for readable files); args passed as array (never string).
  - SECURITY (open_url): `new URL(...)` parse + `protocol === 'http:' || 'https:'`; rejects `javascript:`, `file:`, `data:`, `vbscript:`, `chrome-extension:`, etc.
  - SECURITY (shortcut): OSController is the authoritative validator (allow-list + reserved-Esc). Translates throws to `shortcut_invalid` / `shortcut_reserved`.
  - SECURITY (macro): caps 20 steps (matches FROZEN bindings.ts schema), 5000 ms/step delay, 30000 ms total wall-clock (re-checked before each step), recursion depth 1 (top-level macros run; nested macros rejected with `macro_too_deep` → outer surfaces `macro_step_failed`).
  - PRIVACY (MUST-S-04 / MUST-S-05): NEVER logs `action.text`, `action.args[*]`, full `action.path`, full `action.url` — neither in `console.*` nor in logger entries. `type_text` logs `len=N`. `launch_app` logs basename. `open_url` logs hostname. Toasts are CATEGORY-only Italian strings.
  - `pause_toggle` → `emitIntent('PAUSE_TOGGLE')`. `ptt` → `emitIntent('DICTATE_START')` (DICTATE_STOP comes from BindingDispatcher's gesture-release in v2-7).
- `src/main/actions/ActionLogger.ts`
  - exports: `ActionLogger` class, `ActionErrorCode` type, `ActionLogEntry` type.
  - public API: `constructor(userDataDir: string)`, `log(entry: ActionLogEntry): void`.
  - invariants: append-only JSON-Lines at `<userDataDir>/handcontrol-actions.log`; one line per action `{ts, kind, ok, errorCode?, hint?}`; rotation at 1 MB → `.log.1` (single rotation, replaces older — caps disk at 2 MB); lazy `mkdirSync(recursive:true)`; best-effort — every IO error swallowed; first failure logs single `console.warn`, subsequent suppressed (logger NEVER throws via the action dispatch path).
  - error code enum: invalid_action | path_not_found | path_invalid | url_invalid | shortcut_invalid | shortcut_reserved | macro_too_long | macro_step_failed | macro_too_deep | unsupported | spawn_failed | ptt_requires_hold | open_url_failed | click_failed | shortcut_failed | system_failed | type_text_failed | pause_toggle_failed.

### Main — safety (AREA 5)
- `src/main/safety/Watchdog.ts`
  - exports: `Watchdog` class, `ToastEmitter`/`ToastPayload` types.
  - public API: `constructor(os: OSController)`, `setToastEmitter(emit)`, `noteActivity()`, `start()`, `stop()`, `check()`.
  - invariants: 200ms interval; fires `os.panicReleaseAll()` + warn toast when idle > 2000ms AND something is held; `firing` flag prevents re-entry; `start()` idempotent.
- `src/main/safety/ShortcutGuard.ts`
  - exports: `ShortcutGuard` class.
  - public API: `constructor(os, onPanic, emitToast)`, `register(): boolean`, `unregister()`, `handlePanic()` (public for tests).
  - invariants: registers `globalShortcut('Escape', handlePanic)`; on Escape: panicReleaseAll → toast → onPanic in order; each step try/catch'd so a thrown emitter or quit cb does NOT crash the global accelerator callback.
- `src/main/safety/PasswordFieldGuard.ts`
  - exports: `PasswordFieldGuard` class, `__setBindingsForTest` / `__resetBindingsForTest` test hooks.
  - public API: `isPasswordFieldLikelyFocused(): boolean`, `dispose()`.
  - invariants: koffi-loaded user32.dll (`GetForegroundWindow / GetClassNameW / GetWindowLongW / GetWindowTextW`); two-tier heuristic — Win32 Edit class + ES_PASSWORD style → true; title-hint fallback for browser/Electron (en+it: password/sign in/log in/login/accedi/autenticazione); load failure → false-always + single startup warn; non-Windows → false-always.

### Main — settings (AREA 5 + AREA v2-1)
- `src/main/settings/SettingsStore.ts`
  - exports: `SettingsStore` class, `Settings` (= SettingsV2 from `@shared/settings-v2`), `FilterSettings`, `DEFAULT_SETTINGS` (= `defaultSettingsV2()`), `SettingsListener` type.
  - public API: `get(): Settings`, `update(patch): Settings`, `onChange(cb): () => void`.
  - invariants: wraps `electron-store` JSON; v2 — every `get()` runs `migrateSettings(raw)` (v1→v2 forward-compat in one pass); `update()` deep-merges `filter`, validates the merged whole through `SettingsV2.parse` BEFORE persisting (out-of-schema patches throw without writing); one throwing listener does NOT block others.

### Shared — gestures + bindings + settings-v2 (AREA v2-1)
- `src/shared/gestures.ts`
  - exports: `Hand`, `GestureLabel` (FROZEN 8-label union), `GESTURE_LABELS` const tuple, `Point2`, `ClassifiedHand` interface.
  - invariants: pure types; no `electron`/`fs`/`nut-js`/`smart-whisper`/MediaPipe imports; consumed by both renderer GestureClassifier (re-exports for backwards compat) and main-process v2 modules.
- `src/shared/bindings.ts`
  - exports: `ActionDescriptor` (zod schema, 9-kind discriminated union with `z.lazy` recursion for macro), TS type `ActionDescriptor`, `GestureBinding` schema+type, `BindingProfile` schema+type, `HIGH_RISK_SHORTCUTS` (6 chords: Win+L, Alt+F4, Ctrl+Alt+Del, Win+D, Win+R, Ctrl+Shift+Esc), `isHighRiskShortcut(keys)` (case-insensitive, length-sensitive), `DEFAULT_CURSOR_FEEDBACK_COLORS` (LEFT/RIGHT/DRAG/COPY/PASTE), `DEFAULT_BINDING_PROFILE_ID`, `makeDefaultBindingProfile()`, `makeDefaultBindingProfiles()`.
  - invariants: pure shared module; `gesture: z.string()` for forward-compat with future ML labels and the swipe_* gestures referenced by the default profile; all 9 ActionDescriptor kinds covered; `macro.steps` recursive via `z.lazy`; default profile reproduces v0.1.0 hardcoded mapping (8 bindings) so a fresh install behaves identically to v1.
- `src/shared/settings-v2.ts`
  - exports: `SettingsV2` schema+type, `defaultSettingsV2()`, `migrateSettings(input: unknown): SettingsV2`, `CalibrationData` schema+type, `GhostOverlayConfig` schema+type, `CursorFeedbackConfig` schema+type, `CursorFeedbackColors` schema+type, `FilterSettings` schema+type.
  - invariants: pure shared module (importable from main, preload, renderer); `migrateSettings` is idempotent on v2 input, fills v2-new defaults from v1 input, returns defaults on null/undefined/non-object/empty; `calibrationCompleted` defaults false on upgrade so v1 users go through the wizard once; ghost overlay sentinel x=y=-1 means "compute bottom-right at first show"; v1 `Settings` shape is a proper subset of v2.

### Main — tray (AREA 5 + Blocco 6)
- `src/main/tray/TrayController.ts`
  - exports: `TrayController` class, `TrayHandlers`/`TrayDisplayState` types.
  - public API: `constructor({onPauseToggle, onShow, onSettings, onQuit})`, `init()`, `setState('idle'|'active'|'dictating'|'paused'|'mouse')`, `dispose()`.
  - invariants: tray icon falls back to `nativeImage.createEmpty()` if asset missing (documented MVP visual limitation); each menu callback wraps handler in try/catch. Blocco 6 added 'mouse' state — tooltip "HandControl — Mouse Control" + glyph 'M'; menu still shows 'Pause' (mouse mode is not paused).

### Main — indicator (Blocco 6)
- `src/main/indicator/StateIndicatorWindow.ts` — frameless transparent always-on-top click-through 140×44 window at top-right of primary display. Mirrors GhostOverlayWindow pattern (frame:false, transparent:true, alwaysOnTop:'screen-saver' via setAlwaysOnTop after construction, skipTaskbar:true, resizable/movable/focusable/hasShadow:false, backgroundThrottling:false at both webPreferences + runtime, setIgnoreMouseEvents(true,{forward:true})). Sentinel x=y=-1 → top-right minus 20px margin; off-screen geometry clamped via `isOnAnyDisplay` (slop=4). `setState(IndicatorState)` caches and sends `IPC_INDICATOR_CHANNELS.STATE_TO_INDICATOR`; pre-open setState replays on dom-ready. `__testing` exports computeTopRight + isOnAnyDisplay.

### Main — FSM (AREA 5)
- `src/main/fsm/FSMReducer.ts`
  - exports: `FSMReducer` class implementing `IntentHandler`, `SttHandle` interface.
  - public API: `constructor(os, watchdog, bridge, passwordGuard)`, `setSttHandle(stt | null)`, `getState(): FsmState`, `handleIntent(intent): Promise<IntentAck>`.
  - invariants: PAUSED rejects all but PAUSE_TOGGLE/PANIC_EXIT (`reason:'paused'`); cooldowns from `COOLDOWNS_MS` only enforced when `lastIntentTime[type] !== undefined` (so first call always passes); calls `watchdog.noteActivity()` on every Intent; entry to PAUSED runs `panicReleaseAll()` first; PANIC_EXIT does NOT call app.quit (AppShell owns lifecycle); DICTATE_START rejected if password field detected (toast warn).

### Main — AppShell (AREA 5 + v2-4 + v2-5 + v2-6)
- `src/main/AppShell.ts`
  - exports: `bootstrap(): Promise<void>`, `__testing` namespace.
  - wiring order: SettingsStore → PasswordFieldGuard → OSController + startup `panicReleaseAll()` sweep → IPCBridge w/ mutable handler holder → Watchdog → FSMReducer → swap reducer into holder → STTService (lazy init on first PTT) → **ActionLogger + ActionExecutor** (v2-6, deps include shell.openExternal + defaultSpawn + bridge.emitToast; `(bridge as unknown).__actionExecutor` ref pinned for v2-7 BindingDispatcher pickup) → registerIntentHandlers → ShortcutGuard → BrowserWindow + TrayController → wrap `bridge.emitFsmState` to mirror state into Tray + ghost → GhostOverlayWindow (v2-4) → GlobalCursorFeedbackWindow (v2-5) → window.minimize → synthetic PAUSE_TOGGLE if `!backgroundMode` else open ghost; uncaughtException/SIGINT/unhandledRejection/before-quit all call `os.panicReleaseAll()`.
- `src/main/index.ts`
  - 12-line `bootstrap().catch(err => process.exit(1))` wrapper.

### Tests
- `src/renderer/__tests__/OneEuroFilter.test.ts` — 7 vitest cases.
- `src/renderer/__tests__/GestureClassifier.test.ts` — 12 vitest cases with synthetic 21-landmark fixtures.
- `src/renderer/__tests__/CameraCapture.test.ts` — 8 vitest cases with stubbed navigator + DOM.
- `src/renderer/__tests__/HandTracker.test.ts` — 7 vitest cases with `vi.mock('@mediapipe/tasks-vision')`.
- `src/main/__tests__/IPCBridge.test.ts` — 16 vitest cases. `vi.hoisted`-mocked `electron`; verifies all 10 channels register, valid/invalid payload behavior, handler-throw firewall, all 4 reverse-channel emitters, dispose, and a privacy sniff confirming zero `/transcript|text|content|pcm/i` keys on dictate:result.
- `src/renderer/__tests__/OverlayRenderer.test.ts` — 10 vitest cases (DPR scaling, ctx-fail throw, cheatsheet visible+toggle, toast auto-dismiss with `performance.now` mock, lazy AudioContext, dispose).
- `src/renderer/__tests__/IntentEmitter.test.ts` — 10 vitest cases (cursor moveCursor on idle, click LEFT on brief thumb-index pinch, click RIGHT on thumb-middle pinch, drag promotion + dragEnd, PTT bracket, dictation suppression of cursor+click, pause + cursor-suppressed, scissors_close cooldown + re-arm past cooldown, reset).
- `src/main/__tests__/OSController.test.ts` — 18 vitest cases (vi.hoisted nut-js mock; pixel mapping, clamping, screen-size cache, click LEFT/RIGHT, drag press/release + held tracking, all 5 SHORTCUT kinds → exact `keyboard.type` calls, NEVER pressKey/releaseKey, panicReleaseAll releases 8 modifiers + held mouse button + swallows throws, pasteWithClipboardRestore order via invocationCallOrder, dispose semantics).
- `src/main/__tests__/Watchdog.test.ts` — 6 vitest cases (synced `performance.now` spy + fake timers; no-fire/fire-on-modifier/fire-on-mouse-button/noteActivity-defers/start-idempotent/no-double-fire-while-in-flight).
- `src/main/__tests__/ShortcutGuard.test.ts` — 7 vitest cases (electron `globalShortcut` mock with capture impl; register Escape, idempotent, false-on-fail, panic order via invocationCallOrder, throwing emitter/onPanic does not crash callback, unregister idempotent).
- `src/main/__tests__/PasswordFieldGuard.test.ts` — 9 vitest cases (`__setBindingsForTest`/`__resetBindingsForTest` hooks; null-bindings, Edit+ES_PASSWORD, Edit-no-style, browser title hints en+it, ordinary title, hwnd=0, class-throw fallback to title, both-throw → false).
- `src/main/__tests__/SettingsStore.test.ts` — 9 vitest cases (vi.hoisted store backend mirrors writes across instances; defaults, partial-merge, filter deep-merge, update shallow + filter deep, persistence across instances, onChange fires/unsubscribes/listener-throw-does-not-block).
- `src/main/__tests__/TrayController.test.ts` — 7 vitest cases (vi.hoisted Tray + Menu mocks; init creates+sets menu, idempotent, setState updates tooltip, Pause/Resume label, menu items wire to handlers, handler-throw swallowed, dispose destroys+idempotent).
- `src/main/__tests__/FSMReducer.test.ts` — 20 vitest cases (table-style across all 10 Intents × valid/invalid starting states; cooldown enforcement, PAUSED rejects 7 Intent types with `reason:'paused'`, password-field guard blocks DICTATE_START with toast, transition emissions verified via `bridge.emitFsmState` mock).

### AREA 6 — Voice Dictation (TASKs #49-#52)
- `src/main/stt/STTService.ts` (PRD §11.11) — sole importer of `smart-whisper` (lint-enforced via `.eslintrc.cjs` no-restricted-imports rule). Public: `init() / start() / pushChunk(ArrayBuffer) / stop() / dispose()` + opts `{modelDir?, model:'base'|'small', language:'auto'|'it'|'en'}` + callbacks `{onResult({success,error?}), injectText(text), onToast?}`. Probes 4 candidate model paths (opts.modelDir → userData → asar.unpacked → cwd); streams SHA-256 against `WHISPER_MODEL_HASHES` (placeholder `__PENDING__`); throws integrity error on mismatch WITHOUT loading; missing-file degrades to toast + future `stop()` returns `model_missing`. Audio path: Int16 chunks → Float32 `[-1,1]` → smart-whisper `transcribe(float,{language: 'auto'→undefined, debug_mode/print_* all false, suppress_blank})` → segments joined → trimmed → `cb.injectText(composed)` → local nulled. Privacy invariants: transcript text never in `console.*`, never in `cb.onResult` payload (TS enforces `{success, error?}` shape; categories: `model_missing | model_load_failed | model_hash_mismatch | audio_too_short | transcribe_failed`). CPU-only `{gpu: false}` per Research A. Eager `whisper.load()` so first-dictation excludes cold-load latency. `MAX_TRANSCRIPT_CHARS=10_000` defensive cap.
- `scripts/fetch-whisper.mjs` — mirrors `scripts/fetch-mediapipe.mjs`; downloads `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-{base|small}.bin` to `whisper-models/`; idempotent SHA check (`__PENDING__` first-run pattern); supports `node scripts/fetch-whisper.mjs base|small`; min-byte fail-safe (100/350 MB); NOT in postinstall — invoked via `npm run fetch-whisper`.
- `src/main/AppShell.ts` (updated for AREA 6) — STTService constructed AFTER FSMReducer + BEFORE `bridge.registerIntentHandlers()`. Reads `settingsStore.get().model`; language='auto'; wires onResult→bridge.emitDictateResult, injectText→os.pasteWithClipboardRestore, onToast→bridge.emitToast. `await stt.init()` wrapped in try/catch — hash mismatch / load failure does NOT abort startup. `reducer.setSttHandle({start, stop:()=>{void stt.stop()}, pushChunk})` decouples FSM transition from async transcribe. `app.on('will-quit')` calls `void stt.dispose()`.
- `src/main/__tests__/STTService.test.ts` — 14 vitest cases. `vi.hoisted` mocks for `smart-whisper` (FakeWhisper class), `electron` (deterministic `app.getPath`), `node:fs/promises` (path-keyed bytes Map for streamed reads). Tests: init missing/__PENDING__-pin (loads + warn includes computed hash)/match/mismatch (throws + no load), start+pushChunk inactive-drop, audio_too_short (<0.5s = <8000 samples), happy-path transcribe → Float32 shape + length + injectText + onResult({success:true}) + language=undefined for 'auto', transcribe-throws → transcribe_failed without injectText, empty-transcript → transcribe_failed, odd-byte chunk drop, model_missing path, PRIVACY 1 (no transcript in any console.*), PRIVACY 2 (onResult keys never match `/transcript|text|content|audio|pcm/i`), dispose idempotent.

### Build / test config
- `vitest.config.mts` — separate config (root = repo root) so vitest picks up tests across `src/main`, `src/preload`, `src/renderer`. Mirrors tsconfig path aliases.



## Planned Component Spine (from PRD §11)

### Renderer (sandboxed)
1. **CameraCapture** — `getUserMedia` → `<video>` → `requestVideoFrameCallback`
2. **HandTracker** — `@mediapipe/tasks-vision` HandLandmarker (GPU/CPU)
3. **GestureClassifier** — pure functions over landmark frames
4. **OneEuroFilter** — inline ~30 LOC, two instances (X/Y)
5. **OverlayRenderer** — Canvas 2D + Web Audio (HandConnect aesthetic)
6. **IntentEmitter** — emits zod-shaped Intent objects to PreloadBridge
7. **PreloadBridge** — `contextBridge` exposes typed sender to renderer
8. **Renderer AppRoot** — orchestrates camera/tracker/classifier/overlay

### Main
9. **IPCBridge** — `ipcMain.handle` per Intent kind, zod-validated
10. **FSMReducer** — owns `FSM` state, time-gated transitions, cooldowns
11. **OSController** — **SOLE importer of `nut-js`**; mouse/keyboard/clipboard
12. **STTService** — `smart-whisper` model lifecycle + transcribe() entry
13. **PasswordFieldGuard** — `koffi` Win32 query before any keyboard `type()`
14. **Watchdog** — periodic check for stuck modifiers; calls `panicReleaseAll()`
15. **ShortcutGuard** — registers Escape panic hotkey via `globalShortcut`
16. **SettingsStore** — `electron-store` JSON persistence
17. **TrayController** — system-tray icon + camera/mic/paused state indicator
18. **AppShell** — `BrowserWindow` lifecycle, CSP, `before-quit` panic release

## Critical Edge Constraints
- `nut-js` import: only OSController (lint rule).
- `panicReleaseAll()` callsites: exactly 5 (FSM→PAUSED, Escape, renderer-crash watchdog, before-quit, STT-error fallback).
- IPC: every Intent zod-validated at IPCBridge entry.
- Audio PCM: renderer → main only via `DICTATE_AUDIO_CHUNK`; never written to disk.

## AREA v2-7 — Gesture Binding Engine (dispatch layer)

- **`src/renderer/bindings/BindingDispatcher.ts`** (NEW) — renderer-side advisory dispatch. Reads the active `BindingProfile`, observes per-frame `ClassifiedHand[]` AFTER `IntentEmitter.process(...)`, and routes matching gestures to `executeAction(action)` (RPC into main's ActionExecutor). Rising-edge detection via per-hand last-label memory; per-binding cooldown table (default 350ms); composite gestures require BOTH primary+partner present in the SAME FRAME on DIFFERENT hands. **FASE 1 click dedup**: bindings whose action is `{kind:'click'}` on `pinch_thumb_index R` or `pinch_thumb_middle R` are SKIPPED — IntentEmitter still wires those via the FSM click path. Rebinding those gestures to a NON-click action will fire BOTH the FSM click AND the new action; v2-8 editor will surface a warning. NEVER logs action payload contents.
- **`src/main/AppShell.ts`** — registers `ipcMain.handle('action:execute', ...)` (zod-validates against `ActionDescriptor`, routes to `actionExecutor.execute(parsed.data)`, logs only field paths on invalid_payload) and `ipcMain.handle('profile:set-active', ...)` (validates id in `bindingProfiles`, persists via `settingsStore.update({activeProfileId})`). Removed the AREA v2-6 stash `(bridge as unknown as {__actionExecutor})` — executor is now a closure capture in the handler. Wires the tray with `getProfiles/getActiveProfileId/onProfileSelected` and refreshes the menu on `settingsStore.onChange`.
- **`src/main/tray/TrayController.ts`** — optional `getProfiles`, `getActiveProfileId`, `onProfileSelected` handlers in `TrayHandlers`. Builds a "Profilo gesti" radio submenu (only when handlers + non-empty list). Public `refreshMenu()` rebuilds without changing FSM state. `TrayProfile` interface (`{id, name}`) keeps the tray decoupled from the full BindingProfile schema.
- **`src/shared/ipc-channels.ts`** — added `IPC_RPC_CHANNELS.EXECUTE_ACTION = 'action:execute'` and `SET_ACTIVE_PROFILE = 'profile:set-active'`.
- **`src/preload/index.ts`** — exposes `executeAction(action) -> Promise<{ok, error?}>` and `setActiveProfile(id) -> Promise<{ok, error?}>`. No zod in the preload bundle — main re-validates.
- **`src/renderer/AppRoot.ts`** — constructs `BindingDispatcher` when `api.executeAction` is present; calls `dispatcher.process(hands, tMs)` AFTER `emitter.process(...)`. New helper `pickActiveProfile(settings)` resolves from `bindingProfiles + activeProfileId` (first-profile fallback). Re-resolves on every `settings:updated` event for ≤1-frame profile-switch latency.

### Dispatch flow
gesture frame → classifyFrame → IntentEmitter.process (cursor/click/PTT/pause via Intent path) → BindingDispatcher.process (rebindable actions via `action:execute` RPC) → ActionExecutor.execute (in main, switches on ActionDescriptor.kind)

### Why dual-path (Fase 1 design)
PTT, PAUSE_TOGGLE, MOVE_CURSOR, DRAG_*, CLICK are SAFETY-critical FSM transitions and stay on the IntentEmitter / FSMReducer path. Everything else (launch_app, open_url, type_text, macro, system, arbitrary shortcut chords) becomes user-rebindable and flows through ActionExecutor. The default profile reproduces the v0.1.0 hardcoded mapping; BindingDispatcher dedups click-on-default-pinch to avoid double-fire.
