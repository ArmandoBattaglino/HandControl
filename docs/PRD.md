# PRD: HandControl
**Version:** 1.0
**Date:** 2026-05-04
**Status:** Draft

---

## 1. Executive Summary

HandControl is a Windows 11 Electron desktop application that turns a single USB 1080p webcam into a full-control surface for the operating system. The user controls the cursor, clicks, drags, copies, pastes, and switches windows entirely with hand gestures, and dictates text in Italian or English via a push-to-talk hand gesture that triggers offline Whisper transcription. The aesthetic borrows from the open-source HandConnect project (neon skeleton overlay, particle effects, Canvas 2D + Web Audio click sounds) but the input layer is real (`@nut-tree-fork/nut-js` driving Win32 `SendInput`), not simulated.

**Primary user**: a single right-handed Italian/English-speaking developer who will run the app daily as a productivity tool on a single-monitor Windows 11 workstation. **MVP timeline**: a 2-day sprint producing a functional personal daily-driver. **Phase 2**: hardening and packaging into a portable distributable .exe.

**Why this exists**: the user wants a hands-on-the-desk-not-keyboard mode of working that does not rely on existing Windows accessibility tools (which are not gesture-first), is fully offline (no cloud STT, no telemetry), and is built on a stack the user can read, modify, and own end-to-end.

[ASSUMED: the user's "personal productivity" use case implies short-burst use across the day rather than continuous 8-hour operation — sprint planning targets day-long usability, not 8h sustained-load testing.]

---

## 2. Goals & Non-Goals

### 2.1 Goals (and Success Metrics)

| Goal | Metric | Target |
|---|---|---|
| The user can move the cursor accurately across the full screen with one hand. | End-to-end latency from finger movement to cursor render (p95). | ≤ 80 ms |
| The user can left-click, right-click, and drag with one-handed pinches. | Successful click rate on a 64×64 px target at 30 cm hand distance. | ≥ 95 % over 50 attempts |
| The user can dictate Italian text into any focused text field. | STT latency for ≤ 10 s utterance, end-to-end (release → paste). | ≤ 1.5 s p95 |
| The user can switch windows and copy/paste without a keyboard. | All five MVP shortcuts (Ctrl+C, Ctrl+V, Alt+Tab, Alt+Shift+Tab, Ctrl+Tab) fire reliably from gesture. | ≥ 98 % success per shortcut over 50 attempts |
| The system never gets stuck with a held modifier key. | Stuck-modifier incidents during a 4 h dogfood session. | 0 |
| The system runs fully offline. | Outbound network requests during a 1 h session (verified via netstat / Windows resource monitor). | 0 |
| The system never persists transcribed audio or text. | Files containing transcript text or PCM on disk after 50 dictations. | 0 |
| The system feels responsive. | Tracking frame rate. | ≥ 30 fps sustained on the user's i7 box |
| Cold-start time. | App launch → camera live → tracking ready. | ≤ 4 s |
| Memory footprint. | RSS of the Electron main + renderer combined during steady-state CURSOR mode. | ≤ 400 MB |
| False-positive clicks. | Unintended clicks while the user is moving the cursor without intent to click. | ≤ 1 per 10 minutes |

### 2.2 Non-Goals (Explicitly Excluded from MVP and Phase 2)

- **Virtual on-screen keyboard.** Voice dictation replaces it.
- **Multi-monitor support.** Single primary monitor only. Cursor coordinates are clamped to the primary display bounds.
- **macOS or Linux support.** Windows 11 only. nut-js Win32 SendInput is the chosen actuator.
- **Gesture trainer / calibration wizard.** Gestures are fixed (see §4); the user adapts to them.
- **Per-application gesture profiles.** One global gesture map.
- **Two-handed compound gestures.** No "L+R together" gesture beyond the existing "both hands open >1.5 s = pause toggle." No two-handed pinch-zoom, rotate, etc.
- **Telemetry, analytics, crash reporting.** Zero outbound network.
- **Code signing of the .exe.** Phase 2 distribution concern, not an MVP requirement. SmartScreen warning on download is accepted for personal use.
- **Accessibility certification (WCAG, Section 508).** Not pursued.
- **Internationalization of the app UI.** App UI is English-only; only the dictation input is multilingual.
- **Cloud STT or "scenario 3" fallback.** Whisper local only.
- **Admin / elevated input injection.** App runs unelevated; UIPI block on elevated foreground windows is documented and accepted.
- **Click-and-hold / hover-to-click dwell mode.** Pinch is the explicit click action.

---

## 3. User Stories

- **US-01 — Cursor steering.** As a daily user, I want to move my right hand in front of the camera so that the OS cursor follows my fingertip smoothly across the screen.
- **US-02 — Left click.** As a user, I want to pinch my right thumb and index together so that a left-click fires at the cursor position.
- **US-03 — Right click.** As a user, I want to pinch my right thumb and middle together so that a right-click fires at the cursor position.
- **US-04 — Drag.** As a user, I want to hold the right thumb-index pinch closed while moving so that I can drag windows, files, and selections.
- **US-05 — Copy.** As a user, I want to bring my right index and middle fingers together (scissors-close) so that Ctrl+C is sent to the foreground window.
- **US-06 — Paste.** As a user, I want to flick my right open palm sharply downward so that Ctrl+V is sent to the foreground window.
- **US-07 — Window switching forward.** As a user, I want to swipe my left hand right so that Alt+Tab is sent.
- **US-08 — Window switching backward.** As a user, I want to swipe my left hand left so that Alt+Shift+Tab is sent.
- **US-09 — Tab cycling.** As a user, I want to swipe my left hand up so that Ctrl+Tab is sent.
- **US-10 — Dictation (Italian or English).** As a user, I want to hold my left fist closed for >250 ms so that the app starts capturing audio for dictation, and release the fist so that the recognized text is pasted into the focused field.
- **US-11 — Pause.** As a user, I want to show both open palms for >1.5 s so that the app stops actuating any input until I show both palms again.
- **US-12 — Panic exit.** As a user, I want to press the physical Escape key on my keyboard so that the app instantly releases all modifier keys and closes, regardless of what state it is in.
- **US-13 — Cheatsheet HUD.** As a first-run user, I want a static on-screen cheatsheet showing the gesture-to-action map so that I do not have to memorize gestures from documentation.
- **US-14 — Tray indicator.** As a user, I want a system-tray icon showing camera-on / mic-on / paused state so that I can verify what the app is currently doing without looking at the overlay.
- **US-15 — Background mode (opt-in).** As a user, I want to minimize the app to the tray; by default tracking pauses when the window is minimized, but I can opt in to "background mode" so that tracking continues while the window is hidden.
- **US-16 — Model upgrade (post-install).** As an Italian-speaking user, I want a settings option to download the larger Whisper `small` model so that I can improve dictation accuracy if `base` proves insufficient.

---

## 4. Functional Requirements

Every requirement below is testable. Priority labels: **MVP** = day-1 or day-2; **P1** = phase 2; **P2** = nice-to-have.

### 4.1 Tracking & Capture

- **FR-T-01 (MVP)** The app SHALL acquire video from the default `getUserMedia` device at 1280×720 or 1920×1080, 30 fps preferred, mono camera.
- **FR-T-02 (MVP)** The app SHALL run `@mediapipe/tasks-vision` HandLandmarker (Tasks Vision API, NOT legacy `@mediapipe/hands`) in `runningMode: 'VIDEO'` with `numHands: 2`, `minHandDetectionConfidence: 0.5`, `minTrackingConfidence: 0.5`.
- **FR-T-03 (MVP)** The app SHALL prefer the GPU delegate (`delegate: 'GPU'`) and SHALL fall back automatically to `'CPU'` if `createFromOptions` rejects.
- **FR-T-04 (MVP)** Tracking SHALL run at ≥ 30 fps p50 on the user's i7 single-monitor box. The renderer SHALL measure and display current fps in the HUD.
- **FR-T-05 (MVP)** All MediaPipe assets (SIMD wasm pair, nosimd wasm pair, `hand_landmarker.task` float16 model) SHALL ship vendored under `dist/renderer/mp/` with no runtime CDN fetch.
- **FR-T-06 (MVP)** When no hand is present for ≥ 2 frames, the cursor SHALL freeze at its last filtered position.
- **FR-T-07 (MVP)** When no hand is present for ≥ 500 ms, the FSM SHALL transition to `IDLE` and the One-Euro filter state SHALL reset on entry.
- **FR-T-08 (MVP)** Camera permission denial SHALL fail gracefully: a clear HUD message ("Camera access denied — grant permission in Windows Settings") and no crash.

### 4.2 Cursor Control

- **FR-C-01 (MVP)** The right-hand index fingertip (landmark index 8 in MediaPipe convention) SHALL drive the cursor.
- **FR-C-02 (MVP)** Filtering SHALL use an inline OneEuroFilter implementation (~30 lines) with `mincutoff = 1.0`, `beta = 0.007`, `dcutoff = 1.0`, computing `freq` per sample from `performance.now()` timestamps. Two filter instances (X and Y) with independent state.
- **FR-C-03 (MVP)** Filtering SHALL operate in normalized [0,1] landmark space; the result SHALL then be scaled to the primary display's pixel dimensions and clamped to display bounds.
- **FR-C-04 (MVP)** End-to-end cursor latency (camera frame timestamp → `mouse.move` actuated) SHALL be ≤ 80 ms p95, ≤ 120 ms p99, measured on the user's box.
- **FR-C-05 (MVP)** The cursor SHALL be drivable to every screen pixel including corners, with the user's hand at 30–60 cm from the camera. No "dead zone" inside the addressable region.
- **FR-C-06 (P1)** `mincutoff` and `beta` SHALL be exposed as user-tunable sliders in the Settings panel.

### 4.3 Click & Drag

- **FR-K-01 (MVP)** A right-hand thumb-tip ↔ index-tip distance below a configurable threshold (default 0.05 in normalized landmark space) sustained for 100–150 ms SHALL fire a left-click via `mouse.click(Button.LEFT)`.
- **FR-K-02 (MVP)** A right-hand thumb-tip ↔ middle-tip distance below threshold sustained for 100–150 ms SHALL fire a right-click via `mouse.click(Button.RIGHT)`.
- **FR-K-03 (MVP)** Sustaining the thumb-index pinch for ≥ 300 ms SHALL transition to `DRAGGING` via `mouse.pressButton(Button.LEFT)`. Releasing the pinch SHALL fire `mouse.releaseButton(Button.LEFT)`.
- **FR-K-04 (MVP)** A click cooldown of 300 ms SHALL prevent retriggering CLICK Intents.
- **FR-K-05 (MVP)** While `DRAGGING`, cursor moves continue to actuate (i.e. drag is movement-with-button-down).
- **FR-K-06 (MVP)** If the hand is lost while `DRAGGING`, the FSM SHALL release the mouse button before transitioning to `IDLE`. No "stuck mouse button" condition is permissible.

### 4.4 Shortcuts

- **FR-S-01 (MVP)** Right-hand "scissors-close" (index-tip ↔ middle-tip distance < threshold for 150 ms) SHALL fire `keyboard.type(Key.LeftControl, Key.C)`.
- **FR-S-02 (MVP)** Right-hand "throw-down palm flick" (open palm with downward velocity exceeding a threshold for ≥ 150 ms) SHALL fire `keyboard.type(Key.LeftControl, Key.V)`.
- **FR-S-03 (MVP)** Left-hand horizontal swipe right (wrist X delta exceeding threshold over 200 ms) SHALL fire `keyboard.type(Key.LeftAlt, Key.Tab)`.
- **FR-S-04 (MVP)** Left-hand horizontal swipe left SHALL fire `keyboard.type(Key.LeftAlt, Key.LeftShift, Key.Tab)`.
- **FR-S-05 (MVP)** Left-hand upward swipe (wrist Y delta upward) SHALL fire `keyboard.type(Key.LeftControl, Key.Tab)`.
- **FR-S-06 (MVP)** All shortcuts SHALL use `keyboard.type(...)` (atomic press+release) — never `pressKey`/`releaseKey` for these chords.
- **FR-S-07 (MVP)** A SHORTCUT cooldown of 500 ms SHALL prevent retriggering. Throttle ≥ 100 ms apart at minimum.
- **FR-S-08 (MVP)** While the FSM is in `DICTATING`, `DRAGGING`, or `PAUSED`, all shortcut Intents SHALL be dropped (not actuated).

### 4.5 Voice Dictation

- **FR-V-01 (MVP)** Sustained closed left fist for ≥ 300 ms SHALL transition the FSM to `DICTATING` and start renderer-side `MediaRecorder`/`AudioWorklet` PCM capture at 16 kHz mono.
- **FR-V-02 (MVP)** PCM SHALL stream to main as transferable `ArrayBuffer` chunks via `ipcRenderer.invoke('dictate:audio', chunk)`. Main accumulates in a ring buffer.
- **FR-V-03 (MVP)** Releasing the left fist SHALL emit `DICTATE_STOP`; main concatenates the buffer and calls `smart-whisper.transcribe(buffer, { language: 'auto' })` (multilingual model, automatic language detection between Italian and English).
- **FR-V-04 (MVP)** The default model SHALL be ggml multilingual `base` (~140 MB). Settings SHALL expose a one-click upgrade to `small` (~466 MB), downloaded post-install with SHA-256 verification.
- **FR-V-05 (MVP)** End-to-end dictation latency (release → paste) SHALL be ≤ 1.5 s p95 for utterances ≤ 10 s.
- **FR-V-06 (MVP)** The transcript SHALL be pasted into the foreground window via the clipboard-preserving paste sequence: read current clipboard → write transcript → `keyboard.type(Key.LeftControl, Key.V)` → wait 150 ms → restore prior clipboard.
- **FR-V-07 (MVP, security-critical)** Before paste, main SHALL invoke the `PasswordFieldGuard` (Win32 `GetForegroundWindow` + `GetClassNameW` + `GetWindowLongPtrW(GWL_STYLE) & ES_PASSWORD (0x0020)`). If the foreground field is detected as a password field, paste SHALL be refused. The transcript text SHALL be discarded; no fallback (no log, no clipboard).
- **FR-V-08 (MVP, security-critical)** Transcripts SHALL NEVER be persisted to disk, NEVER logged to file, NEVER returned across the IPC boundary back to the renderer.
- **FR-V-09 (MVP)** A "transcribing…" HUD indicator SHALL appear from `DICTATE_STOP` until the paste actuates.
- **FR-V-10 (MVP)** If both hands open >1.5 s while `DICTATING`, the pause toggle SHALL win: dictation is canceled (audio buffer dropped, no transcription, no paste), FSM transitions to `PAUSED`. [ASSUMED: pause-takes-priority is the safer default since the user can also just release the fist.]
- **FR-V-11 (MVP)** Mic permission denial SHALL fail gracefully with a HUD message; the rest of the app continues to work in CURSOR mode.

### 4.6 Pause / Safety

- **FR-P-01 (MVP)** Both hands showing open palms (all five fingers extended on each hand) for ≥ 1500 ms SHALL toggle pause: from any non-`PAUSED` state to `PAUSED`, or from `PAUSED` back to `IDLE`.
- **FR-P-02 (MVP)** While `PAUSED`, no Intent SHALL actuate. Tracking continues (so the FSM can detect the un-pause gesture) but no `mouse.*` or `keyboard.*` calls are made.
- **FR-P-03 (MVP)** A global accelerator on the physical `Escape` key SHALL trigger `PANIC_EXIT`: synchronous `panicReleaseAll()`, mouse-button release, then `app.quit()`. Registered via `globalShortcut.register('Escape', …)`.
- **FR-P-04 (MVP)** `panicReleaseAll()` SHALL release these 8 modifiers: `Key.LeftAlt`, `Key.RightAlt`, `Key.LeftControl`, `Key.RightControl`, `Key.LeftShift`, `Key.RightShift`, `Key.LeftSuper`, `Key.RightSuper`. Each release wrapped in try/catch (no-op on failure).
- **FR-P-05 (MVP)** `panicReleaseAll()` SHALL be invoked at exactly these 5 callsites: `OSController` startup sweep; `app.on('before-quit')`; `process.on('uncaughtException')` (then re-throw); `process.on('SIGINT')` (then `process.exit(130)`); a 2-second watchdog (`setInterval(500)` checking `heldModifiers.size > 0 && now - lastActivity > 2000`).
- **FR-P-06 (MVP)** Additionally, on every FSM state-exit transition out of `DICTATING`, `DRAGGING`, or `PAUSED`, `panicReleaseAll()` SHALL fire (belt-and-braces).
- **FR-P-07 (MVP)** When the Electron window is minimized, by default tracking SHALL pause (transition FSM to `PAUSED`). A settings flag `backgroundMode` (default `false`) SHALL allow tracking to continue while minimized.

### 4.7 Onboarding & UX

- **FR-U-01 (MVP)** On first run, the app SHALL display a static cheatsheet HUD overlay listing every gesture and its action. Toggle hotkey: `F1`.
- **FR-U-02 (MVP)** No calibration wizard SHALL be required. Defaults are hard-coded.
- **FR-U-03 (MVP)** The HUD SHALL render a neon-style 21-landmark hand skeleton overlay (per detected hand) on a transparent canvas, matching the HandConnect aesthetic palette. Z-order: behind the cheatsheet panel, in front of the camera preview.
- **FR-U-04 (MVP)** A small camera preview (≤ 320×180) SHALL be visible in a corner of the app window so the user can see what the camera sees.
- **FR-U-05 (MVP)** Web Audio click sounds SHALL play on every successful CLICK Intent actuation (volume configurable; default 0.3, mutable in settings).
- **FR-U-06 (MVP)** A system-tray icon SHALL be present with: app name, current FSM state in tooltip, three indicator dots (camera-on, mic-on, paused), and right-click menu (Show, Pause/Resume, Quit).
- **FR-U-07 (MVP)** The tray icon SHALL show camera-on dot ONLY when the FSM is in `CURSOR` / `CLICKING` / `DRAGGING`. Mic-on dot ONLY in `DICTATING`. Both clear in `PAUSED`.
- **FR-U-08 (MVP)** Settings UI SHALL expose: model selector (`base` / `small`, with download button for `small`), `backgroundMode` flag, click-sound volume, `paused-by-default` flag (start in PAUSED).
- **FR-U-09 (P1)** Settings UI SHALL expose `mincutoff`, `beta`, click-pinch threshold sliders.

---

## 5. Non-Functional Requirements

| NFR | Metric | Target | Verification method |
|---|---|---|---|
| **Cursor latency** | Frame timestamp → `mouse.move` syscall, end-to-end | p95 ≤ 80 ms, p99 ≤ 120 ms | Instrumented logging during a 5-min CURSOR session; histogram check |
| **Tracking frame rate** | HandLandmarker frames/sec sustained | ≥ 30 fps p50 | HUD-displayed fps over 5-min run |
| **STT latency** | DICTATE_STOP → paste actuated | ≤ 1.5 s p95 for ≤ 10 s utterance | Timed test with stopwatch script across 20 dictations |
| **False-positive click rate** | Unintended clicks per minute during pure cursor work | ≤ 1 per 10 min | 30-min dogfood log review |
| **Cold start** | Process spawn → camera live & tracking ready | ≤ 4 s | `console.time`/`console.timeEnd` boundary in app shell |
| **Memory footprint** | RSS of main + renderer combined, steady-state CURSOR | ≤ 400 MB | Task Manager / `process.memoryUsage()` after 10-min session |
| **Network egress** | Bytes sent to non-loopback during a 1 h session | 0 | `netstat -b` capture, Resource Monitor |
| **Transcript persistence** | Files containing transcript text or PCM after 50 dictations | 0 | grep over `%APPDATA%`, `%TEMP%`, app dir, project dir |
| **Stuck-modifier incidents** | Sessions ending with a held modifier on host OS | 0 | Run AHK monitor script during dogfood |
| **Power consumption** | Sustained CPU usage at idle CURSOR mode | ≤ 25 % of one core, ≤ 5 % total on 8-core i7 | Resource Monitor over 5 min |

[ASSUMED: power consumption is a soft target, not blocking — the user did not specify a battery target and the box is desktop-class.]

---

## 6. Tech Stack

| Layer | Chosen | Version | Rationale |
|---|---|---|---|
| App shell | Electron | ≥ 30.x stable | Mature Windows packaging, Chromium WebRTC mic stack, asar/asarUnpack |
| Language | TypeScript | ^5.x | Type-checked Intent contracts; zod-friendly |
| Hand tracking | `@mediapipe/tasks-vision` (HandLandmarker, **new** Tasks Vision API) | ^0.10.35 | Active maintenance, GPU delegate, Promise/TS API. **Legacy `@mediapipe/hands` is REJECTED.** |
| Smoothing filter | inline OneEuroFilter (~30 lines) | n/a | npm ports unmaintained; algorithm stable since 2012 |
| STT engine wrapper | `smart-whisper` | ^0.8.x | Native N-API, persistent model in memory, parallel inference, Windows prebuilds |
| STT model | ggml multilingual `base` default (~140 MB); `small` (~466 MB) optional post-install | n/a | Italian + English; reasonable installer size |
| OS input synthesis | `@nut-tree-fork/nut-js` | latest fork | API-compatible with upstream nut.js, libnut Win32 SendInput binding |
| IPC validation | `zod` | ^3.x | Runtime schema enforcement at Intent boundary |
| Settings persistence | `electron-store` | latest | JSON, unencrypted (documented limitation) |
| Packager | `electron-builder` | latest | `asarUnpack` glob support, portable .exe target |
| Overlay rendering | Canvas 2D + Web Audio | n/a | Matches HandConnect aesthetic; renderer-only |
| Build tooling | Vite (renderer) + tsc/esbuild (main) | latest | Fast HMR for renderer, simple main bundling |
| Win32 FFI (password-field guard) | `koffi` (preferred) or `win32-api` | latest | Call `GetForegroundWindow`, `GetClassNameW`, `GetWindowLongPtrW` without FFI rebuild pain |

**Native modules requiring `asarUnpack`**:
- `**/node_modules/@nut-tree-fork/**` (`.node` binding)
- `**/node_modules/smart-whisper/**` (native binding)
- `dist/renderer/mp/**` (wasm + .task — wasm streaming-compile cannot read from inside asar)
- `**/whisper-models/**` (`smart-whisper` reads model from disk path)

**Fallback path for STT**: if `smart-whisper` fails to install or build on the pinned Electron/Node version, fall back to `nodejs-whisper` (CLI shell-out, accept ~300 ms additional per-call latency from per-call model reload, still within the 1.5 s p95 budget for short utterances).

---

## 7. Data Model & State Machine

### 7.1 FSM States

```ts
type FSMState =
  | 'IDLE'        // No hands tracked, or app starting up
  | 'CURSOR'      // Right hand visible, cursor following
  | 'CLICKING'    // Right thumb-index pinch held briefly (<300 ms)
  | 'DRAGGING'    // Right thumb-index pinch held (≥300 ms), mouse button down
  | 'DICTATING'   // Left fist held, capturing audio
  | 'PAUSED';     // User paused; no actuation but tracking continues
```

States are mutually exclusive. Transitions are time-gated (see §4 hold thresholds).

### 7.2 FSM Structure (TypeScript types)

```ts
interface FSM {
  current: FSMState;
  enteredAt: number;                 // performance.now() at entry
  candidate: { to: FSMState; since: number } | null;
  heldModifiers: Set<Key>;           // tracked for watchdog
  lastActivity: number;              // last actuation time
  mouseButtonDown: boolean;          // tracked for drag-release safety
}
```

### 7.3 Intent Types (renderer → main)

```ts
type Intent =
  | { type: 'MOVE_CURSOR'; x: number; y: number }                           // x,y normalized [0,1]
  | { type: 'CLICK'; button: 'LEFT' | 'RIGHT' }
  | { type: 'DRAG_START'; x: number; y: number }
  | { type: 'DRAG_END';   x: number; y: number }
  | { type: 'SHORTCUT'; kind: 'alt+tab' | 'alt+shift+tab' | 'ctrl+tab' | 'ctrl+c' | 'ctrl+v' }
  | { type: 'DICTATE_START' }
  | { type: 'DICTATE_AUDIO_CHUNK'; pcm: ArrayBuffer; sampleRate: 16000; channels: 1 }
  | { type: 'DICTATE_STOP' }
  | { type: 'PAUSE_TOGGLE' }
  | { type: 'PANIC_EXIT' };
```

Every Intent is zod-validated at the main-process boundary. Numeric ranges enforced: x, y ∈ [0,1]; `kind` strictly enumerated.

### 7.4 Cooldowns (enforced in main FSM reducer)

| Intent | Cooldown |
|---|---|
| `CLICK` | 300 ms |
| `SHORTCUT` | 500 ms |
| `DICTATE_START` | 800 ms |
| `PAUSE_TOGGLE` | 1500 ms |

### 7.5 Settings (persisted in `electron-store`)

```ts
interface Settings {
  model: 'base' | 'small';                 // default 'base'
  modelDownloadedSmall: boolean;           // tracks if small was fetched + verified
  backgroundMode: boolean;                 // default false
  pausedByDefault: boolean;                // default false
  clickSoundVolume: number;                // 0..1, default 0.3
  filter: { mincutoff: number; beta: number; dcutoff: number };
                                           // default { 1.0, 0.007, 1.0 }
  pinchThreshold: number;                  // normalized landmark distance, default 0.05
  panicHotkey: string;                     // default 'Escape'
  schemaVersion: 1;
}
```

### 7.6 Calibration

No calibration wizard in MVP (per FR-U-02). Filter defaults are hard-coded. The user can manually edit `mincutoff`, `beta`, and `pinchThreshold` via the Settings panel (P1 surfacing).

---

## 8. Architecture

### 8.1 ASCII Diagram

```
+------------------------------------------------------------------+
|                       ELECTRON RENDERER (sandboxed)              |
|                                                                  |
|  [getUserMedia camera] -> <video> -> requestVideoFrameCallback   |
|              |                                                   |
|              v                                                   |
|     [HandLandmarker]  (mediapipe/tasks-vision, GPU delegate)     |
|              |                                                   |
|              v                                                   |
|     [GestureClassifier]   pure functions over landmark frames    |
|              |                                                   |
|              v                                                   |
|     [OneEuroFilter x2 (X,Y)]  + advisory FSM (HUD only)          |
|              |                                                   |
|              v                                                   |
|     [IntentEmitter]  -- contextBridge --> window.handcontrol.* --|
|              |                                                   |
|     [OverlayRenderer]                                            |
|       Canvas 2D neon skeleton + cheatsheet + tray-mirror dots    |
|       Web Audio click sounds                                     |
|                                                                  |
|     [MediaRecorder / AudioWorklet]   on DICTATE_START..STOP      |
|                                                                  |
+--------------------------|---------------------------------------+
                           |
                  IPC (validated by zod)
                           |
+--------------------------v---------------------------------------+
|                          ELECTRON MAIN                           |
|                                                                  |
|  [PreloadBridge]  exposes typed ipc surface; no raw ipcRenderer  |
|              |                                                   |
|              v                                                   |
|  [IPCBridge]   zod-validated handlers per Intent                 |
|              |                                                   |
|              v                                                   |
|  [FSMReducer]  authoritative state, cooldowns, mode invariants   |
|        |              |                |                         |
|        v              v                v                         |
|  [OSController]  [STTService]  [ShortcutGuard]  [Watchdog]       |
|  (nut-js only    (smart-whisper (globalShortcut  (2s held-mod    |
|   here)           model in mem)  ESC)             check)         |
|        |              |                                          |
|        v              v                                          |
|  Win32 SendInput  ggml model (base/small) + PasswordFieldGuard   |
|                   + clipboard-preserving paste                   |
|                                                                  |
|  [SettingsStore]  electron-store JSON                            |
|  [TrayController] system tray icon + indicator dots              |
|  [AppShell]       lifecycle, BrowserWindow, panic-release hooks  |
|                                                                  |
+------------------------------------------------------------------+
```

### 8.2 Process Boundaries

- **Renderer**: sandboxed (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`). Owns camera, mic, MediaPipe, filtering, gesture classification, Intent emission, all rendering. Has zero Node access. CSP-enforced `connect-src 'self'` blocks any network egress attempt.
- **Main**: trust boundary. Owns `nut-js` (the only place it's imported), `smart-whisper`, FSM state, cooldown enforcement, panic release, password-field guard, settings, tray, lifecycle.
- **Preload**: only `contextBridge.exposeInMainWorld('handcontrol', { … })` with one method per Intent type. No raw `ipcRenderer` leaked.

### 8.3 IPC Boundary Rules

- Main NEVER trusts renderer payload shape — every handler runs `IntentSchema.parse(payload)`.
- Renderer NEVER calls `nut-js`, NEVER sees keyboard state, NEVER sees clipboard contents.
- Main NEVER sees raw landmarks, NEVER sees pixels, NEVER sees PCM beyond opaque `Buffer`.
- Transcripts NEVER cross IPC back to renderer.

### 8.4 Lint / Boundary Enforcement

- ESLint rule (or import-restrictions config) bans `import '@nut-tree-fork/nut-js'` outside `src/main/os/OSController.ts`.
- ESLint rule bans `import 'smart-whisper'` outside `src/main/stt/STTService.ts`.

---

## 9. Security Requirements (12 Mandatory MUSTs)

These restate the Stage 3 Security Assessment as binding requirements. Each is testable.

1. **MUST-S-01 — Electron hardening.** `BrowserWindow` config: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`. No `allowRunningInsecureContent`, no `experimentalFeatures`, no remote module.
2. **MUST-S-02 — CSP exact policy.** `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self';` — set BOTH via `<meta http-equiv="Content-Security-Policy">` AND via main-process `webRequest.onHeadersReceived` for defense in depth.
3. **MUST-S-03 — Preload + contextBridge only.** No `nodeIntegration`. The renderer exposes a typed `window.handcontrol` surface via `contextBridge.exposeInMainWorld`; raw `ipcRenderer` is not exposed.
4. **MUST-S-04 — IPC zod validation at every Intent.** Main rejects malformed payloads with a logged warning and a no-op. `MOVE_CURSOR` x/y clamped to [0,1] post-validation. `kind` strictly enumerated.
5. **MUST-S-05 — Transcripts NEVER persisted.** No log files, no telemetry, no debug dumps containing transcript text. `smart-whisper` debug output disabled. Zero transcript bytes hit any logger or filesystem.
6. **MUST-S-06 — Dictation password-field guard.** Before paste, `PasswordFieldGuard` runs Win32 checks (`GetForegroundWindow` + `GetClassNameW` + `GetWindowLongPtrW(GWL_STYLE) & ES_PASSWORD`). If matched, paste is refused, transcript discarded. Heuristic-grade, documented limitation: browser password fields cannot be reliably detected via Win32; user is informed in HUD/docs.
7. **MUST-S-07 — Camera/mic indicators in tray.** Tray icon shows camera-on dot when `CURSOR`/`CLICKING`/`DRAGGING`, mic-on dot when `DICTATING`. `PAUSED` clears both.
8. **MUST-S-08 — Modifier watchdog + 5-callsite panic release.** As specified in §4.6. Releases the 8 modifier keys unconditionally.
9. **MUST-S-09 — Whisper model SHA-256 verification on load.** The expected hashes for ggml `base` and `small` are pinned in source. On model load, the file is hashed and compared; mismatch refuses to load (HUD error, model not used).
10. **MUST-S-10 — MediaPipe vendored locally.** wasm + .task files committed to repo or fetched once during build with hash-pinned URL. Zero CDN at runtime. CSP `connect-src 'self'` enforces this — any accidental CDN fetch will be blocked and observable.
11. **MUST-S-11 — `npm audit` gate.** A `prepackage` npm script runs `npm audit --audit-level=high`. `high` or `critical` advisories block the package step.
12. **MUST-S-12 — Settings unencrypted, documented.** `electron-store` JSON is plain. No sensitive data is persisted (no transcripts, no audio, no telemetry tokens). Only: gesture sensitivities, model choice, filter params, paused-by-default flag, schema version.

(13. **MUST-S-13 — Code-signing.** Phase-2 distribution requirement. Not blocking MVP personal use. SmartScreen warning is accepted for unsigned MVP build.)

---

## 10. Risks & Mitigations (Top 5)

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R-01 | `smart-whisper` fails to build on the pinned Electron/Node version. | Medium | High (dictation broken, MVP scope shrinks) | Fallback to `nodejs-whisper` (CLI shell-out). Accept ~300 ms extra latency per call. Day-1 install verification is the first STT task. |
| R-02 | Stuck modifier key after a crash or unhandled exception (every click becomes Alt+click — desktop unusable). | Low after mitigation, High before | Critical (user must reboot) | 5-callsite `panicReleaseAll()`; 2 s watchdog; `keyboard.type` (atomic) for all chords; explicit QA test for stuck-key kill switch. |
| R-03 | Italian WER on `base` model is unusable; user cannot rely on dictation. | Medium | Medium | Day-1 dogfood A/B: 30 s Italian sample, `base` vs `small` WER. If `base` < acceptable, ship default `small` and accept larger installer. Settings exposes upgrade path either way. |
| R-04 | Packaged .exe loads in dev but fails in production due to asar issues with wasm/.node files. | Medium | High (distribution blocked) | `asarUnpack` config audit; smoke test on a fresh Windows 11 box (or VM) at the end of day 2; do not rely on dev-mode validation. |
| R-05 | False-positive clicks during normal cursor use erode trust. | Medium | Medium (user disables click — tool unusable) | 100–150 ms hold gate before CLICK; 300 ms cooldown; pinch threshold tunable; QA: 30-min cursor-only session, count unintended clicks against ≤ 1/10 min target. |

---

## 11. Component Specifications

This section is the single source of truth for the task plan and qa-tester gates. Every component lists file path, type, inputs, outputs, behavior, contracts, and acceptance criteria.

---

### 11.1 CameraCapture

**File:** `src/renderer/capture/CameraCapture.ts`
**Type:** `frontend-component`
**Layer:** `client`
**Purpose:** Acquire video from default webcam at 1280×720 / 1920×1080 30 fps and expose a `<video>` element ready for `HandLandmarker.detectForVideo`.

**Inputs:**
| Name | Type | Required | Description |
|---|---|---|---|
| `constraints` | `MediaStreamConstraints` | yes | `{ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false }` |

**Outputs / Emits:**
| Name | Type | Description |
|---|---|---|
| `videoElement` | `HTMLVideoElement` | Live video element used by HandTracker |
| `error` | `'permission_denied' \| 'no_device' \| 'unknown'` | Failure mode when getUserMedia rejects |

**Behavior:**
1. Call `navigator.mediaDevices.getUserMedia(constraints)`.
2. On success, assign the stream to a hidden `<video>` element, wait for `loadedmetadata`, then `play()`.
3. On permission denial, surface a HUD message via `OverlayRenderer` and resolve with `error: 'permission_denied'`.
4. Expose `stop()` for lifecycle teardown (release tracks).

**Contracts with other components:**
- **Called by:** `AppShell` (renderer entry).
- **Calls:** `OverlayRenderer.showError()` on failure.
- **Consumed by:** `HandTracker.bindVideo(videoElement)`.

**Acceptance Criteria:**
- [ ] User grants camera permission → video element starts streaming within 2 s.
- [ ] User denies permission → HUD shows "Camera access denied — grant permission in Windows Settings", app does not crash.
- [ ] When `stop()` is called, all camera tracks transition to `readyState === 'ended'`.

---

### 11.2 HandTracker

**File:** `src/renderer/tracking/HandTracker.ts`
**Type:** `frontend-component`
**Layer:** `client`
**Purpose:** Run `@mediapipe/tasks-vision` HandLandmarker on every video frame and emit landmark frames to `GestureClassifier`.

**Inputs:**
| Name | Type | Required | Description |
|---|---|---|---|
| `videoElement` | `HTMLVideoElement` | yes | From `CameraCapture` |
| `wasmDir` | `string` | yes | URL to `dist/renderer/mp/wasm/` |
| `modelAssetPath` | `string` | yes | URL to `dist/renderer/mp/hand_landmarker.task` |

**Outputs / Emits:**
| Name | Type | Description |
|---|---|---|
| `onFrame(frame)` callback | `LandmarkFrame` | `{ timestamp: number; hands: HandLandmarks[] }` where `HandLandmarks = { handedness: 'Left'\|'Right'; landmarks: {x,y,z}[21] }` |
| `fps` | `number` | Rolling average for HUD |

**Behavior:**
1. `await FilesetResolver.forVisionTasks(wasmDir)`.
2. `await HandLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath, delegate: 'GPU' }, runningMode: 'VIDEO', numHands: 2, minHandDetectionConfidence: 0.5, minTrackingConfidence: 0.5 })`. On rejection, retry once with `delegate: 'CPU'`.
3. Per `requestVideoFrameCallback` (fallback `requestAnimationFrame`): call `landmarker.detectForVideo(videoElement, performance.now())`, transform result into `LandmarkFrame`, invoke `onFrame`.
4. Track rolling fps (last 30 frames) and update `fps`.

**Contracts with other components:**
- **Called by:** `AppShell` after `CameraCapture` is ready.
- **Calls:** `GestureClassifier.classify(frame)` and `OverlayRenderer.drawSkeleton(frame)`.

**Acceptance Criteria:**
- [ ] User holds one hand in view → `onFrame` is called ≥ 30 times per second on the user's i7.
- [ ] GPU delegate fails → tracker falls back to CPU and continues working with a logged warning.
- [ ] User leaves frame for 2+ s → `onFrame` is called with `hands: []` for those frames.

---

### 11.3 GestureClassifier

**File:** `src/renderer/tracking/GestureClassifier.ts`
**Type:** `frontend-component` (pure module, no React)
**Layer:** `client`
**Purpose:** Classify gestures from landmark frames into discrete gesture events.

**Inputs:**
| Name | Type | Required | Description |
|---|---|---|---|
| `frame` | `LandmarkFrame` | yes | From HandTracker |
| `pinchThreshold` | `number` | yes | Default 0.05 normalized |

**Outputs / Emits:**
| Name | Type | Description |
|---|---|---|
| `gesture` | `GestureFrame` | `{ rightHand: RightGesture; leftHand: LeftGesture; both: BothGesture }` |

```ts
type RightGesture =
  | { kind: 'absent' }
  | { kind: 'open_palm'; tipNorm: {x,y} }
  | { kind: 'pinch_index' }       // thumb-index close
  | { kind: 'pinch_middle' }      // thumb-middle close
  | { kind: 'scissors_close' }    // index-middle close
  | { kind: 'palm_flick_down'; vy: number };

type LeftGesture =
  | { kind: 'absent' }
  | { kind: 'open_palm' }
  | { kind: 'closed_fist' }
  | { kind: 'swipe_right'; vx: number }
  | { kind: 'swipe_left';  vx: number }
  | { kind: 'swipe_up';    vy: number };

type BothGesture = { kind: 'idle' } | { kind: 'both_open' };
```

**Behavior:**
1. Identify left/right hands from `handedness`.
2. Compute fingertip distances, openness, velocity (compared to previous frame's wrist position with `dt` from timestamps).
3. Return a `GestureFrame`.

**Contracts:**
- **Called by:** `HandTracker.onFrame`.
- **Consumed by:** Renderer-side advisory FSM in `IntentEmitter`.

**Acceptance Criteria:**
- [ ] User pinches thumb-index → next 3 consecutive frames classify rightHand as `pinch_index`.
- [ ] User shows open right palm → rightHand classifies as `open_palm` with `tipNorm` populated.
- [ ] No hand visible → both hands classify as `absent`.

---

### 11.4 OneEuroFilter

**File:** `src/renderer/filter/OneEuroFilter.ts`
**Type:** `frontend-component` (pure module)
**Layer:** `client`
**Purpose:** Per-axis adaptive low-pass filter (~30 lines) to smooth fingertip → cursor movement.

**Inputs:**
| Name | Type | Required | Description |
|---|---|---|---|
| `mincutoff` | `number` | yes | Default 1.0 Hz |
| `beta` | `number` | yes | Default 0.007 |
| `dcutoff` | `number` | yes | Default 1.0 Hz |
| `value` | `number` | yes (per-call) | Sample value (normalized [0,1]) |
| `timestamp` | `number` | yes (per-call) | `performance.now()` |

**Outputs:**
| Name | Type | Description |
|---|---|---|
| `filter(value, timestamp)` | `number` | Filtered output |
| `reset()` | `void` | Clear internal state |

**Behavior:** Standard OneEuroFilter algorithm (Casiez 2012). Compute `freq` from timestamps; do not hardcode 30.

**Contracts:**
- **Called by:** `IntentEmitter` for cursor X and Y (two independent instances).

**Acceptance Criteria:**
- [ ] Hand still → output stable to 3 decimal places.
- [ ] Hand moves fast → output lag ≤ 1 frame (~33 ms).
- [ ] After `reset()` and re-feeding, the filter does not produce a "ghost sweep" toward the previous position.

---

### 11.5 OverlayRenderer

**File:** `src/renderer/ui/OverlayRenderer.ts`
**Type:** `frontend-component`
**Layer:** `client`
**Purpose:** Render the neon HUD: 21-landmark hand skeleton, particles, current FSM state, fps, cheatsheet panel, tray-mirror dots, "transcribing…" indicator. Plays Web Audio click sounds.

**Inputs:**
| Name | Type | Required | Description |
|---|---|---|---|
| `frame` | `LandmarkFrame` | yes | Hand skeleton source |
| `fsmState` | `FSMState` | yes | For HUD label |
| `fps` | `number` | yes | For HUD |
| `transcribing` | `boolean` | yes | "transcribing…" indicator |
| `cheatsheetVisible` | `boolean` | yes | F1-toggleable |
| `clickSoundVolume` | `number` | yes | 0..1 |

**Outputs / Emits:**
- Renders to a fullscreen transparent `<canvas>`.
- `playClick()` method invoked by `IntentEmitter` on every CLICK.

**Behavior:**
1. Draw camera preview (scaled, corner).
2. For each detected hand, draw 21 landmarks as glowing nodes connected by neon-palette lines (HandConnect aesthetic).
3. Particle trail follows the index fingertip.
4. Top-left text: FSM state, fps.
5. Bottom-right: tray-mirror dots (camera, mic, paused).
6. F1 toggles cheatsheet panel (overlay box listing every gesture → action).
7. `playClick()` triggers a Web Audio `OscillatorNode` short ping at `clickSoundVolume`.

**Contracts:**
- **Called by:** `HandTracker` (per frame), `IntentEmitter` (click sounds), `AppShell` (state changes).

**Acceptance Criteria:**
- [ ] User shows one hand → 21-landmark skeleton renders at ≥ 30 fps without flicker.
- [ ] User presses F1 → cheatsheet appears listing all 10 gestures and their actions.
- [ ] User triggers a click → audible click within 50 ms of cursor click actuation.
- [ ] FSM transitions to `DICTATING` → "transcribing…" indicator NOT shown yet (only after STOP).
- [ ] FSM transitions to `PAUSED` → tray-mirror dots show paused state, camera/mic dots clear.

---

### 11.6 IntentEmitter

**File:** `src/renderer/intents/IntentEmitter.ts`
**Type:** `frontend-component`
**Layer:** `client`
**Purpose:** Renderer-side advisory FSM that converts gesture frames into Intent calls on `window.handcontrol.*`. Drives HUD state. Trusted only for UX, never for actuation authority.

**Inputs:**
| Name | Type | Required | Description |
|---|---|---|---|
| `gesture` | `GestureFrame` | yes | From GestureClassifier |
| `xFilter`, `yFilter` | `OneEuroFilter` | yes | Cursor smoothing |

**Outputs / Emits:** Calls into `window.handcontrol`:
- `moveCursor({ x, y })`
- `click({ button: 'LEFT' \| 'RIGHT' })`
- `dragStart({ x, y })` / `dragEnd({ x, y })`
- `shortcut({ kind })`
- `dictateStart()` / `dictateAudioChunk(pcm)` / `dictateStop()`
- `pauseToggle()`
- `panicExit()`

Also calls `OverlayRenderer.playClick()` on click intents.

**Behavior:**
1. Per gesture frame, advance an advisory FSM mirroring the main-side FSM.
2. Apply candidate-transition pattern with hold thresholds (200 / 100–150 / 300–400 / 500 / 1500 / 300–500 ms).
3. On state entries / actions, emit Intents.
4. For cursor: feed right-hand index tip through `xFilter`/`yFilter`, emit `moveCursor` per frame at ≥ 30 Hz.
5. Manage MediaRecorder/AudioWorklet lifecycle for DICTATING.

**Contracts:**
- **Calls:** `window.handcontrol.*` (PreloadBridge surface).
- **Consumes:** `GestureClassifier` output.

**Acceptance Criteria:**
- [ ] User pinches thumb-index briefly → exactly one `click({ button: 'LEFT' })` is emitted.
- [ ] User pinches thumb-index for >300 ms → exactly one `dragStart` followed by `dragEnd` on release.
- [ ] User shows both open palms for >1.5 s → exactly one `pauseToggle()`.
- [ ] User holds left fist >300 ms → `dictateStart()` emitted, then audio chunks stream, then `dictateStop()` on fist release.

---

### 11.7 PreloadBridge

**File:** `src/preload/index.ts`
**Type:** `hook` (preload script)
**Layer:** `shared` (renderer/main boundary)
**Purpose:** Expose a strictly typed `window.handcontrol` surface via `contextBridge.exposeInMainWorld`. No raw `ipcRenderer`.

**Inputs:** None directly. Wraps `ipcRenderer.invoke`.

**Outputs:** `window.handcontrol` global with typed methods (one per Intent).

**Behavior:**
```ts
contextBridge.exposeInMainWorld('handcontrol', {
  moveCursor:        (p) => ipcRenderer.invoke('intent:move_cursor', p),
  click:             (p) => ipcRenderer.invoke('intent:click', p),
  dragStart:         (p) => ipcRenderer.invoke('intent:drag_start', p),
  dragEnd:           (p) => ipcRenderer.invoke('intent:drag_end', p),
  shortcut:          (p) => ipcRenderer.invoke('intent:shortcut', p),
  dictateStart:      ()  => ipcRenderer.invoke('intent:dictate_start'),
  dictateAudioChunk: (pcm) => ipcRenderer.invoke('intent:dictate_audio_chunk', pcm),
  dictateStop:       ()  => ipcRenderer.invoke('intent:dictate_stop'),
  pauseToggle:       ()  => ipcRenderer.invoke('intent:pause_toggle'),
  panicExit:         ()  => ipcRenderer.invoke('intent:panic_exit'),
  getSettings:       ()  => ipcRenderer.invoke('settings:get'),
  setSettings:       (p) => ipcRenderer.invoke('settings:set', p),
  downloadModel:     (m) => ipcRenderer.invoke('model:download', m),
  onFsmState:        (cb) => ipcRenderer.on('fsm:state', (_, s) => cb(s)),
});
```

**Contracts:**
- **Called by:** Renderer (`IntentEmitter`, settings UI).
- **Calls:** Main IPCBridge handlers.

**Acceptance Criteria:**
- [ ] `window.handcontrol` is defined in renderer; `window.require` and `window.process` are not.
- [ ] DevTools `window.ipcRenderer` is undefined.
- [ ] Calling each method round-trips to main and resolves with the documented response shape.

---

### 11.8 IPCBridge

**File:** `src/main/ipc/IPCBridge.ts`
**Type:** `route` (request/response handlers)
**Layer:** `server`
**Purpose:** Validate every renderer Intent with zod and dispatch to FSMReducer. The main process never trusts the renderer payload shape.

**Inputs:** IPC messages on each `intent:*` channel.

**Full Intent message schema (zod):**
```ts
const Coord = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });

const MoveCursor       = Coord;
const Click            = z.object({ button: z.enum(['LEFT', 'RIGHT']) });
const DragStart        = Coord;
const DragEnd          = Coord;
const Shortcut         = z.object({ kind: z.enum(['alt+tab', 'alt+shift+tab', 'ctrl+tab', 'ctrl+c', 'ctrl+v']) });
const DictateAudioChunk = z.instanceof(ArrayBuffer);
// DictateStart, DictateStop, PauseToggle, PanicExit have empty payloads.
```

**Outputs / Emits:** Each handler returns `{ ok: true }` on accept, `{ ok: false; reason: 'invalid_payload' \| 'cooldown' \| 'mode_invariant' \| 'paused' }` on reject. Emits `fsm:state` event back to renderer on every transition.

**Reverse-channel events (main → renderer) — full schemas:**
```ts
// fsm:state — emitted by FSMReducer/IPCBridge on every transition
type FsmStateEvent = {
  state:    'IDLE' | 'CURSOR' | 'CLICKING' | 'DRAGGING' | 'DICTATING' | 'PAUSED';
  previous: 'IDLE' | 'CURSOR' | 'CLICKING' | 'DRAGGING' | 'DICTATING' | 'PAUSED';
  reason:   string;  // human-readable, e.g. 'pinch_thumb_index', 'pause_gesture', 'hand_lost'
};

// toast:show — emitted by AppShell, STTService, Watchdog, ShortcutGuard for user-facing notifications
type ToastShowEvent = {
  level:        'info' | 'warn' | 'error';
  message:      string;          // human-readable, NEVER contains transcript content
  durationMs?:  number;          // optional auto-dismiss timeout, default 4000
};

// dictate:result — emitted by STTService after transcription completes (success or failure)
type DictateResultEvent = {
  success:  boolean;
  error?:   string;              // error category only, NEVER transcript text
};

// settings:updated — emitted by SettingsStore after any persisted change
type SettingsUpdatedEvent = {
  settings: Settings;            // full Settings object, see §7.5
};
```
All four reverse events MUST be emitted via a single typed dispatcher (e.g. `mainEvents.emit(channel, payload)`) and consumed by AppRoot via the typed `window.handcontrol.on*` preload bindings.

**Behavior (per channel):**
1. Receive payload.
2. `Schema.safeParse(payload)` — on failure, log and return `{ ok: false, reason: 'invalid_payload' }`. NEVER throw.
3. Hand off to `FSMReducer.handleIntent(intent)`.
4. Return reducer result.

**Contracts:**
- **Called by:** PreloadBridge.
- **Calls:** `FSMReducer.handleIntent`.

**Acceptance Criteria:**
- [ ] Renderer sends `{ x: 1.5, y: 0.5 }` → handler responds `{ ok: false, reason: 'invalid_payload' }` and FSM is unchanged.
- [ ] Renderer sends valid `MOVE_CURSOR` → handler returns `{ ok: true }` and main `mouse.move` is called.
- [ ] Every transition emits a `fsm:state` event consumed by the renderer HUD.

---

### 11.9 FSMReducer

**File:** `src/main/fsm/FSMReducer.ts`
**Type:** `store-action` (state machine)
**Layer:** `server`
**Purpose:** Authoritative FSM. Single source of truth for current mode. Enforces cooldowns, mode invariants, and side-effect ordering.

**Inputs:** `Intent` (validated).

**Outputs / Emits:** `{ ok: true }` / `{ ok: false; reason }`. Emits `fsm:state` on transition.

**Behavior:**
1. On `MOVE_CURSOR`: if mode ∈ {CURSOR, CLICKING, DRAGGING}, scale (x,y) to display pixels, call `OSController.moveCursor(px, py)`.
2. On `CLICK`: if cooldown not expired or mode = PAUSED/DICTATING, drop. Else `OSController.click(button)`, update `lastActivity`.
3. On `DRAG_START`: transition to `DRAGGING`, `OSController.pressMouse(LEFT)`, mark `mouseButtonDown = true`.
4. On `DRAG_END`: `OSController.releaseMouse(LEFT)`, transition to `CURSOR`, `mouseButtonDown = false`.
5. On `SHORTCUT`: if mode ∈ {DICTATING, DRAGGING, PAUSED}, drop. Else if cooldown ok, dispatch to `OSController.shortcut(kind)`.
6. On `DICTATE_START`: transition to `DICTATING`, init audio buffer in `STTService`.
7. On `DICTATE_AUDIO_CHUNK`: append to STT ring buffer.
8. On `DICTATE_STOP`: call `STTService.transcribe()`, on result run `PasswordFieldGuard`, then `OSController.pasteText(transcript)`. Transition back to `IDLE` or `CURSOR`.
9. On `PAUSE_TOGGLE`: toggle PAUSED ↔ previous (with cooldown). On entry to PAUSED: `panicReleaseAll()`, `mouseButtonDown` released if true. If current mode is `DICTATING`, drop the audio buffer (FR-V-10).
10. On `PANIC_EXIT`: `panicReleaseAll()`, mouse release, `app.quit()`.
11. On every state-exit from `DICTATING`/`DRAGGING`/`PAUSED`: `panicReleaseAll()` (belt-and-braces).
12. On hand-loss (timer-driven, not Intent-driven): if `DRAGGING`, release mouse button. Transition to IDLE after 500 ms.

**Contracts:**
- **Calls:** `OSController.*`, `STTService.*`, `PasswordFieldGuard.check()`.
- **Called by:** `IPCBridge`.

**Acceptance Criteria:**
- [ ] User moves cursor while PAUSED → `mouse.move` is NOT called.
- [ ] User clicks within 100 ms of last click → second click is dropped (cooldown).
- [ ] User drags then yanks hand out of frame → mouse button released within 500 ms.
- [ ] User triggers PAUSE_TOGGLE during DICTATING → audio buffer is dropped, no transcription, no paste.
- [ ] User triggers PANIC_EXIT → `panicReleaseAll()` runs synchronously and app quits.

---

### 11.10 OSController

**File:** `src/main/os/OSController.ts`
**Type:** `backend-service`
**Layer:** `server`
**Purpose:** The ONLY module that imports `@nut-tree-fork/nut-js`. All input synthesis flows through here. Owns `panicReleaseAll()` and modifier tracking.

**Inputs:**
| Name | Type | Required | Description |
|---|---|---|---|
| `pixelX, pixelY` | `number` | yes (moveCursor) | Clamped to display |
| `button` | `'LEFT'\|'RIGHT'` | yes (click/press/release) | |
| `kind` | shortcut enum | yes (shortcut) | |
| `text` | `string` | yes (pasteText) | Transcript |

**Outputs / Emits:** None directly. Mutates `heldModifiers` set, `lastActivity` timestamp.

**Behavior:**
- **constructor:** run `panicReleaseAll()` (startup sweep). Wire `app.on('before-quit')`, `process.on('uncaughtException')`, `process.on('SIGINT')` to panic release. Start 500 ms watchdog interval.
- **moveCursor(x, y):** `await mouse.setPosition(new Point(x, y))`.
- **click(button):** `await mouse.click(button === 'LEFT' ? Button.LEFT : Button.RIGHT)`. Update `lastActivity`.
- **pressMouse / releaseMouse(button):** `mouse.pressButton` / `mouse.releaseButton`.
- **shortcut(kind):** dispatch to one of `keyboard.type(...)` calls (FR-S-01..05). NEVER use `pressKey`/`releaseKey` here.
- **pasteText(text):**
  1. `saved = clipboard.readText()`.
  2. `clipboard.writeText(text)`.
  3. `await keyboard.type(Key.LeftControl, Key.V)`.
  4. `await delay(150)`.
  5. `clipboard.writeText(saved)`.
- **panicReleaseAll():** for each of the 8 modifier keys, `try { await keyboard.releaseKey(k) } catch {}`. Clear `heldModifiers`.
- **Watchdog:** every 500 ms, if `heldModifiers.size > 0 && now - lastActivity > 2000`, force `panicReleaseAll()`.

**Contracts:**
- **Called by:** `FSMReducer`.
- **Calls:** `nut-js` keyboard/mouse, `electron.clipboard`.

**Acceptance Criteria:**
- [ ] Process is killed mid-`pressKey` (synthesized) → on next startup, no modifier remains held (verified via AHK monitor).
- [ ] User triggers Ctrl+C → `keyboard.type(Key.LeftControl, Key.C)` runs once; foreground app receives the chord.
- [ ] PasteText preserves prior clipboard content within 200 ms after paste completes.
- [ ] Watchdog with synthetic stuck modifier → release fires within 2.5 s.

---

### 11.11 STTService

**File:** `src/main/stt/STTService.ts`
**Type:** `backend-service`
**Layer:** `server`
**Purpose:** The only module that imports `smart-whisper`. Holds the model resident in memory. Receives PCM audio chunks via IPC, buffers them, runs `transcribe()` on demand. Verifies model SHA-256 on load.

**Inputs:**
| Name | Type | Required | Description |
|---|---|---|---|
| `modelChoice` | `'base' \| 'small'` | yes | From settings |
| `modelPath` | `string` | yes | Disk path to ggml model |
| `chunk` | `Buffer` (PCM 16 kHz mono) | yes | Per chunk during DICTATING |

**Outputs:**
| Name | Type | Description |
|---|---|---|
| `transcribe()` | `Promise<string>` | Transcript text |
| `init()` / `dispose()` | `Promise<void>` | Lifecycle |

**Behavior:**
1. `init()`: read model file, compute SHA-256, compare to pinned hash for the chosen model. On mismatch, refuse to init and surface error.
2. Construct `smart-whisper` instance, keep model resident.
3. `appendAudio(chunk)`: append to ring buffer.
4. `transcribe()`: concatenate buffer, call `smart-whisper.transcribe(buffer, { language: 'auto' })`. Return transcript. Clear buffer.
5. Disable any debug-output / log-to-disk options of `smart-whisper`.
6. **Fallback path:** if `smart-whisper` import or init fails, fall back to `nodejs-whisper` shell-out (model reload per call). Log the fallback once, do not include this in user-facing UI.

**Contracts:**
- **Called by:** `FSMReducer`.

**Acceptance Criteria:**
- [ ] Init with correct hash → ready in ≤ 3 s.
- [ ] Init with tampered model file → `init()` rejects with a logged hash-mismatch error and the app surfaces a HUD message.
- [ ] 5 s English/Italian utterance → transcript returns in ≤ 1.5 s p95 (`base`).
- [ ] Transcript text never appears in any file under `%APPDATA%/handcontrol/`, `%TEMP%`, or app dir.

---

### 11.12 PasswordFieldGuard

**File:** `src/main/security/PasswordFieldGuard.ts`
**Type:** `backend-service`
**Layer:** `server`
**Purpose:** Heuristic Win32 detection of password fields. Refuse to paste if foreground is a password field.

**Inputs:** None (queries Win32 at call time).

**Outputs:** `check(): Promise<{ isPassword: boolean; reason: string }>`.

**Behavior:**
1. `koffi`/`win32-api` bindings for `GetForegroundWindow`, `GetFocus` (best effort), `GetClassNameW`, `GetWindowLongPtrW`.
2. Resolve the focused control if available; else use the foreground window.
3. Read class name. If class is `Edit` and `(GWL_STYLE & 0x0020) === 0x0020` (`ES_PASSWORD`) → return `{ isPassword: true, reason: 'ES_PASSWORD' }`.
4. Otherwise return `{ isPassword: false, reason: 'no_match' }` with a documented disclaimer that browser/Electron password fields cannot be reliably detected this way.

**Contracts:**
- **Called by:** `FSMReducer` before `OSController.pasteText`.

**Acceptance Criteria:**
- [ ] Focus a Win32 password field (e.g. RDP credential prompt) → `check()` returns `{ isPassword: true }`.
- [ ] Focus a Notepad text area → `check()` returns `{ isPassword: false }`.
- [ ] Browser password field → `check()` returns `{ isPassword: false }` (documented limitation; user is informed).

---

### 11.13 Watchdog

**File:** `src/main/safety/Watchdog.ts`
**Type:** `backend-service`
**Layer:** `server`
**Purpose:** Periodic check that no modifier is held longer than 2 s without activity. Triggers `panicReleaseAll`.

**Inputs:** Reference to `OSController` (for `heldModifiers` and `lastActivity`).

**Outputs:** None.

**Behavior:** `setInterval(500)`. Condition: `heldModifiers.size > 0 && Date.now() - lastActivity > 2000`. On hit, call `OSController.panicReleaseAll()` and log `watchdog_fired` to dev console only.

**Contracts:**
- **Called by:** `OSController` constructor.

**Acceptance Criteria:**
- [ ] With a synthetic held modifier and no activity → release fires within 2.5 s.
- [ ] Active key activity → watchdog never fires.

---

### 11.14 ShortcutGuard

**File:** `src/main/safety/ShortcutGuard.ts`
**Type:** `backend-service`
**Layer:** `server`
**Purpose:** Register the global Escape accelerator for panic exit; manage app-quit lifecycle.

**Inputs:** Hotkey string (default `'Escape'`).

**Outputs:** None.

**Behavior:**
1. `globalShortcut.register('Escape', () => { OSController.panicReleaseAll(); app.quit(); })`.
2. On `app.on('will-quit')`: `globalShortcut.unregisterAll()`.

**Contracts:**
- **Called by:** `AppShell` on ready.

**Acceptance Criteria:**
- [ ] User presses Escape while app is foreground or background → app quits within 200 ms after panic release.
- [ ] On exit, no leftover global accelerator.

---

### 11.15 SettingsStore

**File:** `src/main/settings/SettingsStore.ts`
**Type:** `store-action`
**Layer:** `server`
**Purpose:** Persist settings via `electron-store`. Provide get/set IPC handlers.

**Inputs:** Settings object.

**Outputs:** Current settings.

**Behavior:** `electron-store` JSON, schema-versioned. Handlers `settings:get` and `settings:set` (with zod validation of writes). On schema bump, run a one-time migration.

**Contracts:**
- **Called by:** `IPCBridge`.

**Acceptance Criteria:**
- [ ] Setting `model: 'small'` → persists across app restart.
- [ ] Sending malformed settings via IPC → rejected with `invalid_payload`, on-disk file unchanged.

---

### 11.16 TrayController

**File:** `src/main/tray/TrayController.ts`
**Type:** `backend-service`
**Layer:** `server`
**Purpose:** System tray icon with state indicators (camera/mic/paused) and right-click menu (Show, Pause/Resume, Quit).

**Inputs:** FSM state events.

**Outputs:** Tray menu actions emit IPC events back to FSMReducer.

**Behavior:**
1. Create `Tray` with default icon.
2. On FSM transition: render an icon variant with the correct dot composition (camera-on for CURSOR/CLICKING/DRAGGING; mic-on for DICTATING; both clear in PAUSED).
3. Tooltip = current FSM state name.
4. Context menu: Show window, Pause/Resume, Quit.

**Contracts:**
- **Called by:** `AppShell` (ready), `FSMReducer` (transitions).

**Acceptance Criteria:**
- [ ] FSM enters DICTATING → tray icon shows mic-on dot within 200 ms.
- [ ] FSM enters PAUSED → tray icon shows paused state, no camera/mic dots.
- [ ] Right-click → Quit → app quits via the same path as PANIC_EXIT (panic release first).

---

### 11.17 AppShell

**File:** `src/main/index.ts`
**Type:** `backend-service` (Electron main entry)
**Layer:** `server`
**Purpose:** Electron lifecycle, BrowserWindow creation, hooking every component together.

**Inputs:** Process argv, env.

**Outputs:** Window, tray, all main components running.

**Behavior:**
1. `app.whenReady()`:
   - Construct `OSController` (runs startup panic-release sweep).
   - Construct `STTService.init()`.
   - Construct `SettingsStore`, `TrayController`, `FSMReducer`, `IPCBridge`, `Watchdog`, `ShortcutGuard`.
   - Create `BrowserWindow` with hardened webPreferences (FR-S-01 above).
   - Set CSP via `webRequest.onHeadersReceived` (defense in depth).
   - Load renderer.
2. On `'before-quit'`: `OSController.panicReleaseAll()` synchronously.
3. On `'window-all-closed'`: `app.quit()` (Windows behavior).
4. Implement minimize-to-tray behavior; if `backgroundMode === false`, on minimize emit `PAUSE_TOGGLE`.

**Contracts:** Wires everything.

**Acceptance Criteria:**
- [ ] `npm start` → window appears, camera live, FSM IDLE → CURSOR within 4 s of process start.
- [ ] On window minimize with default settings → FSM transitions to PAUSED, tray reflects.
- [ ] On uncaughtException in main → panic release runs before process exits.

---

### 11.18 Renderer AppRoot

**File:** `src/renderer/index.tsx` (or `index.ts` if no React)
**Type:** `frontend-component`
**Layer:** `client`
**Purpose:** Wire renderer modules: CameraCapture → HandTracker → GestureClassifier → IntentEmitter → OverlayRenderer. Subscribe to `onFsmState` events for HUD.

**Inputs:** None (top-level entry).

**Outputs:** Running renderer.

**Behavior:**
1. On DOMContentLoaded:
   - `CameraCapture.start()`.
   - `HandTracker.init()` and bind to video.
   - Construct `xFilter`, `yFilter` from settings.
   - Construct `IntentEmitter`.
   - Construct `OverlayRenderer`.
   - Bind `window.handcontrol.onFsmState(state => overlay.setFsmState(state))`.
2. Bind F1 to `overlay.toggleCheatsheet()`.

**Acceptance Criteria:**
- [ ] Renderer boot does not throw, CSP does not log violations.
- [ ] Renderer never accesses `window.require`, `process`, or `ipcRenderer` directly.

---

## 12. Acceptance Criteria & Verification

This section MIRRORS the seven AC categories from the original 2-day plan plus four explicit NFR verification scenarios. Each scenario is QA-ready.

### AC-1 — Cursor Steering
- **Setup:** App in CURSOR mode, single hand, 30–60 cm distance.
- **Test:** Move fingertip across full screen — corners, edges, center.
- **Pass:** Cursor follows within ≤ 80 ms p95 latency. No dead zones. Filter visibly smooths jitter at rest.

### AC-2 — Click Accuracy
- **Setup:** 64×64 px target rendered at known screen position.
- **Test:** 50 click attempts (left and right).
- **Pass:** ≥ 95 % land within target. ≤ 1 false-positive click in 30 minutes of pure cursor work (NFR check).

### AC-3 — Drag
- **Setup:** Drag a window across screen, drag-select files in Explorer.
- **Test:** 20 drag operations of varying length.
- **Pass:** Each drag starts on pinch-hold ≥ 300 ms, ends on release. No "stuck mouse button" — verified by Task Manager + AHK monitor.

### AC-4 — Shortcuts
- **Setup:** Notepad open with text, browser with multiple tabs.
- **Test:** Each of Ctrl+C, Ctrl+V, Alt+Tab, Alt+Shift+Tab, Ctrl+Tab fired 50 times via gesture.
- **Pass:** ≥ 98 % success per shortcut. Cooldown prevents double-fire. No stuck modifier (Stage-end AHK check).

### AC-5 — Voice Dictation
- **Setup:** Notepad focused. User holds left fist, speaks one of:
  1. Italian: "Ciao, oggi è una bella giornata e voglio scrivere un messaggio."
  2. English: "Hello, today is a fine day and I want to write a message."
- **Test:** Release fist; observe paste.
- **Pass:** Transcript appears in Notepad within ≤ 1.5 s p95. Correct language auto-detected. Clipboard restored. Italian WER ≤ acceptable threshold (set during day-1 dogfood).

### AC-6 — Pause / Panic
- **Pause:** Both palms open >1.5 s → tray shows paused, no actuation. Repeat → resumed.
- **Panic:** Hold a synthesized modifier (force via test hook), press Escape → modifier released within 200 ms, app exits cleanly.

### AC-7 — Onboarding & UX
- First run: cheatsheet HUD visible without further action.
- F1 toggles cheatsheet.
- Tray icon shows correct dot composition for every FSM state across a 10-min mixed-use session.

### NFR-V-1 — Latency Measurement
- Instrumented logging captures camera-frame timestamp → `mouse.move` actuated. p50, p95, p99 reported. Pass: p95 ≤ 80 ms, p99 ≤ 120 ms.

### NFR-V-2 — Stuck-Modifier Kill Switch
- Run a script that synthesizes a held LeftAlt, then SIGKILL the Electron process. Restart the app. Verify (via AHK monitor) that no modifier is held within 2 s of restart.

### NFR-V-3 — Transcript-Not-Persisted
- Perform 50 dictations spanning 30 min. Then `findstr /r /c:"<known sentence>" %APPDATA%\handcontrol\* %TEMP%\* <appdir>\*` and grep main process logs. Pass: zero matches.

### NFR-V-4 — Password-Field Guard
- Open RDP credential prompt (or any Win32 `Edit` with `ES_PASSWORD`). Trigger dictation with a known sentence. Pass: paste does NOT occur. Transcript is discarded. HUD/log shows refusal reason.

### NFR-V-5 — Network Egress
- Run `netstat -anob` capture during a 1 h dogfood session. Pass: zero outbound bytes to non-loopback addresses. CSP logs zero `connect-src` violations.

### NFR-V-6 — Cold Start
- Stopwatch from `electron .` invocation to FSM transition CURSOR. Repeat 5 times. Pass: ≤ 4 s p95.

### NFR-V-7 — Memory Footprint
- After 10 minutes in CURSOR mode, `process.memoryUsage()` for main + renderer summed. Pass: ≤ 400 MB RSS.

### NFR-V-8 — Packaged .exe Smoke Test
- Build portable .exe via `electron-builder`. Copy to a fresh Windows 11 box (or VM). Run.
- Pass: wasm loads (no streaming-compile error), `nut-js` native binding loads (no ENOENT), Whisper model loads (no SHA mismatch).

### NFR-V-9 — Hand-Leaves-Frame Matrix
- Test the matrix: leave during CURSOR / CLICKING / DRAGGING / DICTATING / PAUSED.
- Pass: cursor freeze (CURSOR), drag ends with mouse-button release (DRAGGING), dictation cancels gracefully (DICTATING), pause holds (PAUSED).

### NFR-V-10 — Both-Hands-Open During DICTATING
- Trigger dictation; while DICTATING, show both open palms >1.5 s.
- Pass per FR-V-10: pause wins, audio buffer dropped, no transcription, no paste, FSM ends in PAUSED.

### NFR-V-11 — Italian WER A/B (Day-1 Dogfood Task)
- Record a 30 s Italian sample. Transcribe with `base` and `small`. Manual WER review.
- Pass criterion: choose default model based on WER. If `base` WER > acceptable threshold (≥ 25 % suggested cap), default to `small` and accept the larger installer.

### NFR-V-12 — Elevation Limitation
- Open elevated PowerShell as foreground. Trigger Alt+Tab via gesture.
- Pass: gesture does NOT switch (UIPI block), app does not crash, error logged once.

---

## Open Questions & Assumptions Log

- [ASSUMED] "Personal daily-driver" implies short bursts; NFR sustained-load tests are not 8h.
- [ASSUMED] Pause wins over continued dictation when both hands open during DICTATING (FR-V-10) — reasoning: user can also just release fist; double-redundancy on cancel is safer.
- [ASSUMED] Power consumption is a soft NFR target.
- [ASSUMED] `base` is the right default model; flip to `small` if day-1 Italian WER A/B says so. (R-03)
- [OPEN] Exact pinch-distance threshold: defaulted 0.05 normalized, may need tuning during day-1 dogfood.
- [OPEN] Throw-down palm-flick velocity threshold: defaulted to "downward velocity > X over 150 ms"; X requires day-1 calibration.
- [OPEN] Whether the cheatsheet should be visible by default or only after F1 — defaulted visible on first run, hidden subsequently (persisted per-user).
