# HandControl — Architecture

**Status:** locked 2026-05-04 (TASK #1).
**Authors:** architect.
**Source of truth for:** folder layout, build pipeline, Intent boundary, FSM, security enforcement, lint boundary rules.
**Read prerequisites:** `docs/PRD.md` §6–§11; `docs/memory/DECISIONS.md` DEC-001..DEC-018; `docs/memory/knowledge/research_complete.md`.

This document is intended to be readable end-to-end in under 10 minutes by a new engineer joining the project.

---

## 1. System Overview

HandControl is a Windows 11 Electron application that turns a single USB webcam into a full-OS control surface. The user moves the cursor, clicks, drags, copy/pastes, switches windows, and dictates Italian/English text via gesture and voice. The aesthetic borrows from the open-source HandConnect project (neon skeleton overlay, Web Audio click sounds), but the input layer is real (`@nut-tree-fork/nut-js` driving Win32 `SendInput`), not simulated.

The application is split between two Electron processes joined by a hardened preload bridge. The **renderer** is sandboxed (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`) and owns everything sensor-side: webcam capture, MediaPipe HandLandmarker, gesture classification, the One-Euro filter, advisory FSM for HUD, and microphone capture during dictation. It has zero Node access and zero network reachability — CSP `connect-src 'self'` blocks any egress attempt. The **main** process is the trust boundary: it owns `nut-js` (the only place it is imported, enforced by lint), `smart-whisper` (the only place it is imported), the authoritative FSM, cooldown enforcement, panic-release, password-field guard, settings, system tray, and lifecycle. The **preload** script exposes a strictly typed `window.handcontrol.*` surface via `contextBridge.exposeInMainWorld`; raw `ipcRenderer` is never leaked.

The wire-format between renderer and main is the **Intent boundary**. The renderer never sees keyboard state, clipboard contents, or transcript text. The main process never sees raw landmarks, pixels, or PCM beyond an opaque `ArrayBuffer` it transcribes and discards. Every renderer-originated message is one of 10 zod-validated `Intent` shapes, defined once in `src/shared/intents.ts` and imported by both sides — renderer imports the inferred TypeScript types only, main imports the schemas and runs `IntentSchema.parse(payload)` on every handler. This double-discipline (sandbox + zod) is the core of the security model: even if a Chromium RCE compromises the renderer, the main process refuses out-of-spec Intents.

---

## 2. Folder Structure

```
HandControl/
├── src/
│   ├── main/                          # Electron main process — trust boundary
│   │   ├── AppShell.ts                # AppShell (§11.17): lifecycle, BrowserWindow, wiring (v0.2.0 also wires Ghost + Feedback)
│   │   ├── index.ts                   # main entrypoint
│   │   ├── ipc/
│   │   │   └── IPCBridge.ts           # IPCBridge (§11.8): zod-validated handlers
│   │   ├── fsm/
│   │   │   └── FSMReducer.ts          # FSMReducer (§11.9): authoritative state machine
│   │   ├── os/
│   │   │   └── OSController.ts        # OSController (§11.10): ONLY importer of nut-js
│   │   ├── stt/
│   │   │   └── STTService.ts          # STTService (§11.11): ONLY importer of smart-whisper (lazy init — first PTT)
│   │   ├── actions/                   # v0.2.0
│   │   │   ├── ActionExecutor.ts      # routes ActionDescriptor → OSController / shell.openExternal / spawn
│   │   │   └── ActionLogger.ts        # privacy-safe per-execution log (kind + result, no payload)
│   │   ├── feedback/                  # v0.2.0
│   │   │   └── GlobalCursorFeedbackWindow.ts  # transparent click-through fullscreen overlay
│   │   ├── ghost/                     # v0.2.0
│   │   │   ├── GhostOverlayWindow.ts  # tiny always-on-top window for background mode
│   │   │   └── background-policy.ts   # AppShell minimize-vs-hide behavior switch
│   │   ├── safety/
│   │   │   ├── PasswordFieldGuard.ts  # PasswordFieldGuard (§11.12): Win32 paste refusal
│   │   │   ├── Watchdog.ts            # Watchdog (§11.13): 2 s held-modifier check
│   │   │   └── ShortcutGuard.ts       # ShortcutGuard (§11.14): global Escape panic exit
│   │   ├── settings/
│   │   │   └── SettingsStore.ts       # SettingsStore (§11.15): electron-store JSON, v0.2.0 schema
│   │   └── tray/
│   │       └── TrayController.ts      # TrayController (§11.16): tray + indicators + profile switcher (v0.2.0)
│   │
│   ├── preload/
│   │   └── index.ts                   # PreloadBridge (§11.7): contextBridge surface
│   │
│   ├── renderer/                      # Sandboxed renderer process
│   │   ├── AppRoot.ts                 # Renderer AppRoot (§11.18): wires everything (v0.2.0 also wires CalibrationWizard + BindingDispatcher)
│   │   ├── index.html                 # entry HTML; CSP <meta>; loaded by Vite
│   │   ├── capture/
│   │   │   └── CameraCapture.ts       # CameraCapture (§11.1): getUserMedia
│   │   ├── tracking/
│   │   │   ├── HandTracker.ts         # HandTracker (§11.2): MediaPipe HandLandmarker
│   │   │   └── GestureClassifier.ts   # GestureClassifier (§11.3): pure gesture mapping
│   │   ├── filter/
│   │   │   └── OneEuroFilter.ts       # OneEuroFilter (§11.4): inline ~30 LOC smoother
│   │   ├── overlay/
│   │   │   └── OverlayRenderer.ts     # OverlayRenderer (§11.5): Canvas 2D HUD + Web Audio (v0.2.0: mirror layer + calibration banner)
│   │   ├── intents/
│   │   │   └── IntentEmitter.ts       # IntentEmitter (§11.6): advisory FSM + IPC calls (v0.2.0: X-invert mirror + consults BindingDispatcher)
│   │   ├── bindings/                  # v0.2.0
│   │   │   └── BindingDispatcher.ts   # gesture → active profile lookup → action:execute RPC
│   │   ├── calibration/               # v0.2.0
│   │   │   └── CalibrationWizard.ts   # 5-step first-launch flow
│   │   ├── feedback/                  # v0.2.0 — secondary renderer process
│   │   │   ├── feedback.html
│   │   │   └── feedback-renderer.ts   # ring/trail/aura/ripple/flash painter (no Node)
│   │   ├── ghost/                     # v0.2.0 — secondary renderer process
│   │   │   ├── ghost.html
│   │   │   └── ghost-renderer.ts      # landmarks + state label, no raw pixels
│   │   ├── settings/
│   │   │   ├── SettingsPanel.ts       # F2 panel host (Gesti / Calibrazione / Effetti / Avanzate)
│   │   │   ├── BindingsTab.ts         # v0.2.0 — Gesti tab: profiles + bindings list + import/export
│   │   │   ├── ActionEditor.ts        # v0.2.0 — per-kind ActionDescriptor form
│   │   │   └── settings.css           # neon-themed settings UI
│   │   └── audio/
│   │       ├── MicCapture.ts          # AudioWorklet 16 kHz mono PCM source
│   │       └── pcm-worklet.js         # AudioWorkletProcessor (plain JS asset, copied into dist)
│   │
│   └── shared/                        # Pure TS, importable by all three processes
│       ├── intents.ts                 # Intent zod schemas + inferred types (FROZEN at v1; not extended in v2)
│       ├── fsm.ts                     # FsmState union, transitions, hold/cooldown ms
│       ├── ipc-channels.ts            # Channel name registry (v0.2.0 adds GHOST/FEEDBACK channels and 5 RPCs)
│       ├── bindings.ts                # v0.2.0 — ActionDescriptor (9 kinds) + GestureBinding + BindingProfile + zod
│       ├── gestures.ts                # v0.2.0 — canonical GestureLabel union
│       └── settings-v2.ts             # v0.2.0 — Settings shape + DEFAULT_SETTINGS_V2 + migrateSettings
│
├── dist/                              # Build output (gitignored)
│   ├── main/                          # esbuild output: main + preload as Node CJS
│   ├── preload/
│   └── renderer/                      # Vite output: ES modules + assets
│       └── mp/                        # MediaPipe assets — DO NOT HASH/RENAME
│           ├── hand_landmarker.task   # ggml model, ~7.46 MB, vendored
│           └── wasm/
│               ├── vision_wasm_internal.{js,wasm}        # SIMD pair (~11 MB)
│               └── vision_wasm_nosimd_internal.{js,wasm} # nosimd fallback
│
├── whisper-models/                    # ggml whisper models, asarUnpacked
│   ├── ggml-base.bin                  # ~140 MB, shipped in .exe
│   └── ggml-small.bin                 # ~466 MB, optional post-install download
│
├── docs/
│   ├── ARCHITECTURE.md                # this file
│   ├── PRD.md                         # locked 2026-05-04
│   ├── TASK_PLAN.md
│   ├── EXECUTION_PLAN.md
│   └── memory/                        # project memory (DECISIONS.md, agents/, knowledge/)
│
├── electron-builder.config.cjs        # asarUnpack rules + portable Win-x64 config
├── vite.config.mts                    # renderer build config (preserves MP filenames; copies pcm-worklet.js)
├── vitest.config.mts                  # test runner config (root = repo root)
├── esbuild.main.mjs                   # main + preload bundling (Node CJS)
├── tsconfig.json                      # strict mode + path aliases
├── package.json
└── CLAUDE.md                          # project-root agent prompt
```

**Top-level folder responsibilities (one line each):**

| Folder | Responsibility |
|---|---|
| `src/main/` | Electron main process — trust boundary, OS actuation, FSM authority, STT |
| `src/preload/` | `contextBridge` surface; the only renderer/main coupling layer |
| `src/renderer/` | Sandboxed UI process — camera, MediaPipe, gestures, filter, HUD, mic |
| `src/shared/` | Pure-TS contracts (zod schemas, types, channel names); imported by all sides |
| `dist/` | Build output (renderer Vite bundle + main/preload esbuild bundles); gitignored |
| `dist/renderer/mp/` | Vendored MediaPipe wasm + .task — filenames preserved, asarUnpacked |
| `whisper-models/` | ggml whisper models on disk; asarUnpacked because `smart-whisper` reads from path |
| `docs/` | PRD, this architecture doc, task plan, execution plan, project memory |

---

## 3. Build Pipeline

Two bundlers, one packager. Each tool has a single, scoped job.

**Renderer — Vite (TypeScript + TSX → ES bundle).** Vite serves the renderer in dev with HMR and produces an ES-module bundle for production. The Vite config lives at `vite.config.mts` (renamed from `.ts` to keep ESM-config semantics explicit alongside `vitest.config.mts` and `esbuild.main.mjs`). It runs the MediaPipe wasm at runtime via the standard `import.meta.url`-relative path resolution. Critical: **the MediaPipe wasm/.js/.task filenames must NOT be content-hashed or renamed** — `FilesetResolver` builds resource paths by string concatenation against fixed names (`vision_wasm_internal.{js,wasm}` and the nosimd pair). `vite-plugin-static-copy` copies them from `node_modules/@mediapipe/tasks-vision/wasm/` into `dist/renderer/mp/wasm/` verbatim and copies `src/renderer/audio/pcm-worklet.js` into `dist/renderer/audio/` (the AudioWorkletProcessor is referenced via `new URL('./pcm-worklet.js', import.meta.url)` at runtime — it must NOT be bundled). The `.task` model file is fetched by `scripts/fetch-mediapipe.mjs` (run as the `postinstall` step) into `dist/renderer/mp/` and is also copied by Vite into the production build output.

**Main + preload — esbuild (TypeScript → Node CJS).** Both bundles target Node and use `platform: 'node'`, `format: 'cjs'`, `external: ['electron', '@nut-tree-fork/nut-js', 'smart-whisper', 'koffi']`. Native modules MUST stay external (they are loaded as `.node` bindings from `app.asar.unpacked` at runtime, not bundled). esbuild is fast and side-effect-free, which matters for the watchdog and panic-release wiring — we do not want a bundler to elide `process.on('uncaughtException')` handlers via tree-shaking.

**Packaging — electron-builder, portable Win-x64 .exe.** A single portable `.exe` under `release/`. No installer, no code signing in MVP (DEC-018). The `asarUnpack` glob list is mandatory:

```js
// electron-builder.config.cjs (excerpt — current build uses a CJS config, not YAML)
module.exports = {
  asar: true,
  asarUnpack: [
    "**/node_modules/@nut-tree-fork/**",     // native .node binding (cannot dlopen from asar)
    "**/node_modules/smart-whisper/**",      // native N-API binding + reads model from disk
    "dist/renderer/mp/**",                   // MediaPipe wasm streaming-compile from disk
    "dist/renderer/audio/**",                // AudioWorkletProcessor pcm-worklet.js
    "whisper-models/**",                     // ggml model files
  ],
  win: { target: "portable", arch: ["x64"] },
};
```

Native bindings (`.node`) cannot be `dlopen`'d from inside `app.asar`. WebAssembly streaming compile cannot reliably read from inside `app.asar` either. `smart-whisper` reads the model file via a real on-disk path. `asarUnpack` resolves all three by extracting the listed paths to `resources/app.asar.unpacked/` at install time.

**CSP** is set in BOTH the renderer's `index.html` `<meta>` tag AND the main process's `webRequest.onHeadersReceived` handler (defense in depth, MUST-S-02):

```html
<meta http-equiv="Content-Security-Policy"
      content="default-src 'self';
               script-src 'self' 'wasm-unsafe-eval';
               worker-src 'self' blob:;
               img-src 'self' data: blob:;
               media-src 'self' blob:;
               connect-src 'self';">
```

`'wasm-unsafe-eval'` (Chromium ≥97) is the precise grant WebAssembly compilation needs. We do NOT use `'unsafe-eval'` — it is strictly broader. `connect-src 'self'` enforces the offline-only invariant: any accidental CDN fetch is blocked and observable.

---

## 4. Module Responsibilities

The 18 components from PRD §11 are the spine of the codebase. Every task in `docs/TASK_PLAN.md` ties back to one of these. Cross-reference column points to the PRD §11.X subsection that owns the spec.

| § | Component | File | Responsibility | Owner agent |
|---|---|---|---|---|
| 11.1 | CameraCapture | `src/renderer/capture/CameraCapture.ts` | `getUserMedia` 1280×720 30 fps, `<video>` element ready for HandLandmarker | frontend-dev |
| 11.2 | HandTracker | `src/renderer/tracking/HandTracker.ts` | MediaPipe `HandLandmarker.detectForVideo` per frame, GPU→CPU fallback | frontend-dev |
| 11.3 | GestureClassifier | `src/renderer/tracking/GestureClassifier.ts` | Pure landmark→GestureFrame mapping (pinch/open/fist/swipe) | frontend-dev |
| 11.4 | OneEuroFilter | `src/renderer/filter/OneEuroFilter.ts` | Inline ~30 LOC adaptive low-pass, two instances (X, Y) | frontend-dev |
| 11.5 | OverlayRenderer | `src/renderer/ui/OverlayRenderer.ts` | Canvas 2D neon HUD + Web Audio click sounds + cheatsheet panel | frontend-dev |
| 11.6 | IntentEmitter | `src/renderer/intents/IntentEmitter.ts` | Renderer advisory FSM; emits Intents on `window.handcontrol.*` | frontend-dev |
| 11.7 | PreloadBridge | `src/preload/index.ts` | `contextBridge.exposeInMainWorld('handcontrol', …)`; no raw ipcRenderer | backend-dev |
| 11.8 | IPCBridge | `src/main/ipc/IPCBridge.ts` | zod-validate every Intent, dispatch to FSMReducer, emit reverse events | backend-dev |
| 11.9 | FSMReducer | `src/main/fsm/FSMReducer.ts` | Authoritative state machine, cooldowns, mode invariants | backend-dev |
| 11.10 | OSController | `src/main/os/OSController.ts` | **Only importer of `@nut-tree-fork/nut-js`**; `panicReleaseAll`, paste, shortcuts | backend-dev |
| 11.11 | STTService | `src/main/stt/STTService.ts` | **Only importer of `smart-whisper`**; SHA-256 model verify; transcribe | backend-dev |
| 11.12 | PasswordFieldGuard | `src/main/safety/PasswordFieldGuard.ts` | Win32 `GetClassNameW` + `GWL_STYLE & ES_PASSWORD` heuristic | backend-dev |
| 11.13 | Watchdog | `src/main/safety/Watchdog.ts` | `setInterval(500)`; held-modifier > 2 s ⇒ panicReleaseAll | backend-dev |
| 11.14 | ShortcutGuard | `src/main/safety/ShortcutGuard.ts` | `globalShortcut.register('Escape', panicExit)` | backend-dev |
| 11.15 | SettingsStore | `src/main/settings/SettingsStore.ts` | `electron-store` JSON, schema-versioned, zod-validated writes | backend-dev |
| 11.16 | TrayController | `src/main/tray/TrayController.ts` | Tray icon variants per FSM state; right-click menu | backend-dev |
| 11.17 | AppShell | `src/main/index.ts` | Electron lifecycle, BrowserWindow, panic-release hooks, CSP header | backend-dev |
| 11.18 | Renderer AppRoot | `src/renderer/index.tsx` | Wires CameraCapture → HandTracker → GestureClassifier → IntentEmitter → OverlayRenderer | frontend-dev |

---

## 5. Intent Boundary (the contract)

The Intent boundary is the contract between renderer and main. It is locked by `src/shared/intents.ts` and mirrored verbatim here. **Invariant:** the renderer never imports `nut-js` and never sees keyboard state; the main process never sees raw landmarks, pixels, or PCM beyond an opaque `ArrayBuffer`. The Intent boundary IS the contract.

### Table A — Forward channels (renderer → main, 10 Intents)

| Intent type | Channel | Payload schema (zod) | Emitted by | Consumed by |
|---|---|---|---|---|
| `MOVE_CURSOR` | `intent:move-cursor` | `{ type: 'MOVE_CURSOR', x: number ∈ [0,1], y: number ∈ [0,1] }` | `IntentEmitter.ts` (per filtered fingertip frame) | `IPCBridge.ts` → `FSMReducer.ts` → `OSController.moveCursor` |
| `CLICK` | `intent:click` | `{ type: 'CLICK', button: 'LEFT' \| 'RIGHT' }` | `IntentEmitter.ts` (pinch hold ≥150 ms then release before 400 ms) | `IPCBridge.ts` → `FSMReducer.ts` → `OSController.click` |
| `DRAG_START` | `intent:drag-start` | `{ type: 'DRAG_START', x: number ∈ [0,1], y: number ∈ [0,1] }` | `IntentEmitter.ts` (pinch hold ≥400 ms) | `IPCBridge.ts` → `FSMReducer.ts` → `OSController.pressMouse(LEFT)` |
| `DRAG_END` | `intent:drag-end` | `{ type: 'DRAG_END', x: number ∈ [0,1], y: number ∈ [0,1] }` | `IntentEmitter.ts` (pinch released after DRAG_START) | `IPCBridge.ts` → `FSMReducer.ts` → `OSController.releaseMouse(LEFT)` |
| `SHORTCUT` | `intent:shortcut` | `{ type: 'SHORTCUT', kind: 'alt+tab' \| 'alt+shift+tab' \| 'ctrl+tab' \| 'ctrl+c' \| 'ctrl+v' }` | `IntentEmitter.ts` (left swipe / scissors / palm flick) | `IPCBridge.ts` → `FSMReducer.ts` → `OSController.shortcut` |
| `DICTATE_START` | `intent:dictate-start` | `{ type: 'DICTATE_START' }` | `IntentEmitter.ts` (left fist hold ≥250 ms) | `IPCBridge.ts` → `FSMReducer.ts` → `STTService` buffer init |
| `DICTATE_AUDIO_CHUNK` | `intent:dictate-audio-chunk` | `{ type: 'DICTATE_AUDIO_CHUNK', pcm: ArrayBuffer, sampleRate: 16000, channels: 1 }` | `MicCapture.ts` via `IntentEmitter.ts` (per AudioWorklet chunk) | `IPCBridge.ts` → `FSMReducer.ts` → `STTService.appendAudio` |
| `DICTATE_STOP` | `intent:dictate-stop` | `{ type: 'DICTATE_STOP' }` | `IntentEmitter.ts` (left fist released) | `IPCBridge.ts` → `FSMReducer.ts` → `STTService.transcribe` → `OSController.pasteText` |
| `PAUSE_TOGGLE` | `intent:pause-toggle` | `{ type: 'PAUSE_TOGGLE' }` | `IntentEmitter.ts` (both palms open ≥1500 ms) | `IPCBridge.ts` → `FSMReducer.ts` (toggle PAUSED ↔ previous) |
| `PANIC_EXIT` | `intent:panic-exit` | `{ type: 'PANIC_EXIT' }` | `IntentEmitter.ts` (gesture or kbd shortcut) and `ShortcutGuard.ts` (Escape) | `IPCBridge.ts` → `FSMReducer.ts` → `panicReleaseAll` + `app.quit` |

Every handler returns `IntentAck`: `{ ok: true }` on accept, `{ ok: false, reason: 'invalid_payload' \| 'cooldown' \| 'mode_invariant' \| 'paused' }` on reject. Handlers NEVER throw — `safeParse` failures are logged and dropped silently with the `invalid_payload` ack.

### Table B — Reverse channels (main → renderer, 4 events)

| Event type | Direction | Emitted by (file) | Consumed by (file) | Required fields (name: type) |
|---|---|---|---|---|
| `fsm:state` | server→client | `src/main/ipc/IPCBridge.ts` (every reducer transition) | `src/renderer/index.tsx` → `OverlayRenderer.setFsmState` | `state: 'IDLE'\|'CURSOR'\|'CLICKING'\|'DRAGGING'\|'DICTATING'\|'PAUSED'`, `previous: 'IDLE'\|'CURSOR'\|'CLICKING'\|'DRAGGING'\|'DICTATING'\|'PAUSED'`, `reason: string` |
| `toast:show` | server→client | `src/main/index.ts` (AppShell), `src/main/stt/STTService.ts`, `src/main/safety/Watchdog.ts`, `src/main/safety/ShortcutGuard.ts` | `src/renderer/index.tsx` → `OverlayRenderer.showToast` | `level: 'info'\|'warn'\|'error'`, `message: string`, `durationMs?: number` (positive int, default 4000) |
| `dictate:result` | server→client | `src/main/stt/STTService.ts` (after transcribe + paste) | `src/renderer/intents/IntentEmitter.ts` (clears "transcribing…" indicator) and `OverlayRenderer.ts` | `success: boolean`, `error?: string` (category only — NEVER transcript text per MUST-S-05/DEC-016) |
| `settings:updated` | server→client | `src/main/settings/SettingsStore.ts` (after persisted change) | `src/renderer/index.tsx` (re-reads filter params, re-instantiates `xFilter`/`yFilter`) | `settings: Settings` (full object per `src/shared/settings.ts`) |

All four reverse events MUST be emitted via a single typed dispatcher (e.g. `mainEvents.emit(channel, payload)`) and consumed via the typed `window.handcontrol.on*` preload bindings. No raw `ipcRenderer.on` calls in renderer code.

### Table C — Bidirectional RPC channels (settings + model download)

| Channel | Caller | Handler | Notes |
|---|---|---|---|
| `settings:get` | renderer settings UI | `SettingsStore.ts` | Returns full `Settings` object |
| `settings:set` | renderer settings UI | `SettingsStore.ts` | zod-validated; emits `settings:updated` after persist |
| `model:download` | renderer (post-install upgrade flow) | main downloader (TASK #14 area) | Streams progress over `model:download:progress` |
| `model:download:progress` | (event push) | renderer | `{ bytesReceived: number, total: number, status: 'in_progress'\|'verifying'\|'done'\|'error' }` |

---

## 6. FSM Specification

Six modes, mutually exclusive. PAUSED is reachable from any state. Renderer maintains an **advisory** FSM in `IntentEmitter.ts` to drive HUD state and provide defense-in-depth debounce; main maintains the **authoritative** FSM in `FSMReducer.ts` and is the single source of truth for actuation.

### 6.1 States (PRD §7.1)

| State | Meaning |
|---|---|
| `IDLE` | No hands tracked, or app starting up. Cursor frozen at last position. |
| `CURSOR` | Right hand visible, cursor follows filtered index fingertip. |
| `CLICKING` | Right thumb-index pinch held briefly (<400 ms). Discrete click event. |
| `DRAGGING` | Right thumb-index pinch held ≥400 ms. Mouse button down. |
| `DICTATING` | Left fist held. Capturing 16 kHz mono PCM; streaming chunks to main. |
| `PAUSED` | User paused. Tracking continues, no actuation, clipboard untouched. |

### 6.2 Allowed transitions (mirrored in `src/shared/fsm.ts`)

```
IDLE      -> CURSOR | PAUSED | DICTATING
CURSOR    -> IDLE | CLICKING | DRAGGING | PAUSED | DICTATING
CLICKING  -> CURSOR | IDLE | PAUSED
DRAGGING  -> CURSOR | IDLE | PAUSED
DICTATING -> IDLE | CURSOR | PAUSED
PAUSED    -> IDLE
```

Safety paths (panic, hand-lost) override the matrix — main FSM may force `* -> PAUSED` or `* -> IDLE` on `PANIC_EXIT` or 500 ms hand-lost grace expiry.

### 6.3 Hold thresholds and cooldowns (`src/shared/fsm.ts`)

| Constant | Value | Purpose |
|---|---|---|
| `HOLD_THRESHOLDS_MS.CLICK_PINCH` | 150 ms | Pinch must hold ≥150 ms before CLICK fires |
| `HOLD_THRESHOLDS_MS.DRAG_TRIGGER` | 400 ms | Pinch hold ≥400 ms enters DRAGGING |
| `HOLD_THRESHOLDS_MS.PAUSE_GESTURE` | 1500 ms | Both palms open ≥1500 ms toggles PAUSED |
| `HOLD_THRESHOLDS_MS.PTT_GESTURE` | 250 ms | Left fist closed ≥250 ms triggers DICTATE_START |
| `HOLD_THRESHOLDS_MS.HAND_LOST_GRACE` | 500 ms | Grace before treating hand as lost |
| `COOLDOWNS_MS.CLICK` | 300 ms | After a CLICK, ignore further CLICK Intents |
| `COOLDOWNS_MS.SHORTCUT` | 500 ms | After a SHORTCUT, ignore further SHORTCUT Intents |
| `COOLDOWNS_MS.DICTATE` | 800 ms | After DICTATE_STOP, ignore further DICTATE_START |
| `COOLDOWNS_MS.PAUSE` | 1500 ms | After PAUSE_TOGGLE, ignore further PAUSE_TOGGLE |

All values in milliseconds (DEC-008). No frame counters anywhere.

### 6.4 Authoritative side effects (FSMReducer)

- **Entry to PAUSED**: `panicReleaseAll()`; if `mouseButtonDown`, `OSController.releaseMouse(LEFT)`; if previously `DICTATING`, drop the audio buffer (FR-V-10).
- **Entry to IDLE from DRAGGING**: `OSController.releaseMouse(LEFT)`.
- **Exit from DICTATING**: `STTService.transcribe()` → `PasswordFieldGuard.check()` → `OSController.pasteText(transcript)` (only if not password field). Transcript released for GC immediately after paste.
- **Exit from any state to anywhere**, when prior state was DICTATING/DRAGGING/PAUSED: belt-and-braces `panicReleaseAll()`.

---

## 7. Security Enforcement Map (12 MUST-S → file)

Every requirement from PRD §9 is testable and bound to a specific module. This table is the audit checklist used by the security agent and the qa-tester TEST GATEs.

| MUST | Requirement | Enforced in |
|---|---|---|
| MUST-S-01 | Electron hardening: `contextIsolation`, `sandbox`, `nodeIntegration: false`, `webSecurity: true` | `src/main/index.ts` (BrowserWindow `webPreferences`) |
| MUST-S-02 | CSP exact policy in `<meta>` AND `webRequest.onHeadersReceived` | `src/renderer/index.html` (`<meta>`) + `src/main/index.ts` (`session.defaultSession.webRequest.onHeadersReceived`) |
| MUST-S-03 | Preload + contextBridge only; no raw ipcRenderer | `src/preload/index.ts` |
| MUST-S-04 | IPC zod validation at every Intent; coords clamped to [0,1]; enums strict | `src/main/ipc/IPCBridge.ts` (every handler runs `Schema.safeParse`) |
| MUST-S-05 | Transcripts NEVER persisted, NEVER logged, NEVER echoed in IPC beyond success/error | `src/main/stt/STTService.ts` + `src/main/os/OSController.pasteText` (transcript exists only in stack frames); reverse `dictate:result` schema in `src/shared/intents.ts` enforces no transcript field |
| MUST-S-06 | Dictation password-field guard (Win32 `GetClassNameW` + `GWL_STYLE & ES_PASSWORD`) | `src/main/safety/PasswordFieldGuard.ts`, called by `FSMReducer.ts` before `OSController.pasteText` |
| MUST-S-07 | Camera/mic indicators in tray (camera dot in CURSOR/CLICKING/DRAGGING, mic dot in DICTATING) | `src/main/tray/TrayController.ts` (subscribes to `fsm:state` event) |
| MUST-S-08 | Modifier watchdog + 5-callsite panic release | `src/main/os/OSController.ts` (`panicReleaseAll`) + `src/main/safety/Watchdog.ts` (interval) + `src/main/index.ts` (`before-quit`, `uncaughtException`, `SIGINT`) + `src/main/fsm/FSMReducer.ts` (FSM-transition belt-and-braces) |
| MUST-S-09 | Whisper model SHA-256 verification on load | `src/main/stt/STTService.ts` (`init()`: hash file, compare to pinned constant) |
| MUST-S-10 | MediaPipe vendored locally; zero CDN at runtime | Vite config copies wasm + .task into `dist/renderer/mp/`; CSP `connect-src 'self'` enforces no-egress |
| MUST-S-11 | `npm audit` gate in `prepackage` script | `package.json` `scripts.prepackage = "npm audit --audit-level=high"` |
| MUST-S-12 | Settings unencrypted, documented; nothing sensitive stored | `src/main/settings/SettingsStore.ts` + `src/shared/settings.ts` (Settings schema lists exactly the permitted fields) |

(MUST-S-13 — code-signing — is Phase-2 distribution. SmartScreen warning is accepted for unsigned MVP build per DEC-018.)

---

## 8. Lint Boundary Rules

The two import-restriction rules below are the difference between "design intent" and "enforced architecture". Both are checked by ESLint on every commit and again in CI.

### 8.1 `no-restricted-imports` — `@nut-tree-fork/nut-js`

```jsonc
// .eslintrc.cjs (excerpt)
{
  "rules": {
    "no-restricted-imports": ["error", {
      "paths": [
        {
          "name": "@nut-tree-fork/nut-js",
          "message": "nut-js may ONLY be imported in src/main/os/OSController.ts. Add OS actuation by calling OSController."
        }
      ]
    }]
  },
  "overrides": [
    {
      "files": ["src/main/os/OSController.ts"],
      "rules": { "no-restricted-imports": "off" }
    }
  ]
}
```

**Target file (allowed):** `src/main/os/OSController.ts`
**All other files (denied):** every other `.ts`/`.tsx` under `src/`.

### 8.2 `no-restricted-imports` — `smart-whisper`

```jsonc
// .eslintrc.cjs (additional rule entry)
{
  "name": "smart-whisper",
  "message": "smart-whisper may ONLY be imported in src/main/stt/STTService.ts."
}
```

**Target file (allowed):** `src/main/stt/STTService.ts`
**All other files (denied):** every other `.ts`/`.tsx` under `src/`.

### 8.3 `no-restricted-syntax` — forbid logging of sensitive payloads

```jsonc
// .eslintrc.cjs (excerpt)
{
  "rules": {
    "no-restricted-syntax": [
      "error",
      {
        "selector": "CallExpression[callee.object.name='console'][callee.property.name=/^(log|info|debug|warn|error)$/] > Identifier[name=/^(transcript|pcm|audio)$/]",
        "message": "Do not console.* a payload named transcript, pcm, or audio (MUST-S-05 / DEC-016)."
      }
    ]
  }
}
```

This rule statically forbids `console.log(transcript)`, `console.warn(pcm)`, etc. for any identifier named `transcript`, `pcm`, or `audio`. It is a coarse net (it does not catch indirect aliasing) but it catches the trivial mistakes that account for nearly all real-world incidents. The privacy invariant is also enforced at the schema level: `DictateResultEvent` has no transcript field.

---

## 9. Asset Packaging Gotchas

These three concerns regularly bite Electron projects that bundle native code or wasm. All three are mitigated by `asarUnpack` plus build-time discipline.

1. **MediaPipe wasm filenames must be preserved.** `FilesetResolver.forVisionTasks(wasmDir)` builds resource paths by string concatenation (`${wasmDir}/vision_wasm_internal.js`). Hashing or renaming breaks loading silently in production. Vite's `assetFileNames` for `dist/renderer/mp/**` MUST produce the original `vision_wasm_internal.{js,wasm}` and `vision_wasm_nosimd_internal.{js,wasm}` filenames. Ship BOTH SIMD and nosimd pairs — `FilesetResolver` HEAD-checks both at runtime.

2. **Whisper model SHA-256 verification at startup.** `STTService.init()` reads the model file from `whisper-models/ggml-{base,small}.bin`, computes SHA-256, compares to a pinned constant in source. Mismatch → refuse to load, surface HUD error via `toast:show`. Pinned hashes live next to the consuming code, not in a separate config file (so a drive-by edit cannot disable verification).

3. **Native `.node` modules require `asarUnpack`.** `@nut-tree-fork/nut-js` and `smart-whisper` ship native Windows bindings that cannot be `dlopen`'d from inside `app.asar`. The `asarUnpack` glob in `electron-builder.yml` extracts them to `resources/app.asar.unpacked/node_modules/...` at install time. Dev mode hides this issue — the smoke test on a fresh Windows 11 box (TASK #62) is the one that catches packaging regressions.

---

## 10. Phase-2 Architectural Debt

The 2-day MVP scope (DEC-009) deliberately defers the following. Each item is documented here so future work is not surprised.

- **Multi-monitor coordinate math (DEC-010).** MVP clamps cursor to the primary display. Multi-monitor adds DPI-scaling, active-monitor-tracking, and virtual-display unification — a multi-day effort. Revisit only when the user explicitly asks.
- **Code-signing (MUST-S-13).** Unsigned portable .exe triggers SmartScreen warnings on download. Acceptable for personal daily-driver use. Phase-2 distribution requires a signing certificate and either NSIS or MSIX target.
- **Settings encryption via Windows DPAPI (MUST-S-12 follow-up).** Current `electron-store` JSON is plain. No sensitive data is persisted by design, but if Phase-2 adds anything sensitive (custom gesture mappings tied to user identity, e.g.), the SettingsStore must move to `safeStorage` (Electron's DPAPI wrapper).
- **Gesture trainer plug-in API (DEC-015).** MVP onboarding is a static cheatsheet HUD (F1). A trainer that lets the user record their own gesture variants is a separate multi-week project — would require landmark recording, similarity scoring, and a calibration UI.
- **Italian WER A/B verification.** TASK #50 schedules a real-sample A/B between `base` and `small` models. If `base` is unusable for Italian, the MVP default flips to `small` and the installer grows by ~330 MB.
- **Renderer-side audio capture trade-off (DEC-005).** PCM crosses IPC as opaque ArrayBuffer; renderer is sandboxed with no network egress under CSP. Documented as accepted boundary change from the original "main owns mic exclusively" rule. Revisit only if a renderer-side leak is discovered or CSP is relaxed.

---

## 11. Implementation Order (cross-reference to TASK_PLAN.md)

The task plan sequences these 18 components into 8 areas with TEST GATEs between each. Architectural critical path:

1. **Foundation (AREA 1, TASKs #1–#14):** this doc + scaffolding + Vite/esbuild + electron-builder + lint rules. Locks the contract before any feature work.
2. **Capture & tracking (AREA 2, TASKs #15–#22):** CameraCapture → HandTracker → GestureClassifier → OneEuroFilter. Unblocks all renderer logic.
3. **Renderer UX (AREA 3, TASKs #23–#26):** OverlayRenderer + IntentEmitter. The renderer is now standalone (Intents fire into a stub bridge).
4. **IPC boundary (AREA 4, TASKs #27–#30):** PreloadBridge + IPCBridge. Connects renderer to main with zod validation.
5. **Main authoritative layer (AREA 5, TASKs #31–#46):** OSController FIRST (panic-release infra), then FSMReducer, then Watchdog/ShortcutGuard/PasswordFieldGuard, then SettingsStore/TrayController/AppShell.
6. **Voice dictation (AREA 6, TASKs #47–#52):** MicCapture (renderer) + STTService (main). Last because it is the highest-risk install (smart-whisper Windows toolchain).
7. **Renderer AppRoot integration (AREA 7, TASKs #53–#56):** wires everything in `src/renderer/AppRoot.ts`.
8. **QA & release (AREA 8, TASKs #57–#66):** E2E suite, packaged .exe smoke on fresh Windows 11 box, security audit, documenter.

---

## 12. Test Coverage Summary

`vitest run` executes 190 cases across 18 spec files. The numbers below are it-block counts grouped by module; the suite is green at v0.1.0.

**Renderer (sandboxed) — 91 cases / 9 files**

| Module | Spec | Cases | Notes |
|---|---|---|---|
| OneEuroFilter | `src/renderer/__tests__/OneEuroFilter.test.ts` | 7 | Casiez 2012 reference values, default params locked |
| CameraCapture | `src/renderer/__tests__/CameraCapture.test.ts` | 8 | Stubbed `navigator.mediaDevices`; 3 typed error kinds |
| HandTracker | `src/renderer/__tests__/HandTracker.test.ts` | 14 | `vi.mock('@mediapipe/tasks-vision')`; GPU→CPU fallback |
| GestureClassifier | `src/renderer/__tests__/GestureClassifier.test.ts` | 12 | 8 gesture labels × synthetic 21-landmark fixtures |
| OverlayRenderer | `src/renderer/__tests__/OverlayRenderer.test.ts` | 10 | DPR scaling, toast auto-dismiss with `performance.now` mock |
| IntentEmitter | `src/renderer/__tests__/IntentEmitter.test.ts` | 10 | Cooldowns, drag promotion, dictation suppression, swipe edge |
| MicCapture | `src/renderer/__tests__/MicCapture.test.ts` | 11 | AudioWorklet path + ScriptProcessor fallback, idempotent stop |
| AppRoot | `src/renderer/__tests__/AppRoot.test.ts` | 14 | Reverse-channel privacy guard rejecting forbidden dictate fields |
| SettingsPanel | `src/renderer/__tests__/SettingsPanel.test.ts` | 5 | Idempotent toggle, Save patches via `setSettings`, live refresh |

**Main (trust boundary) — 99 cases / 9 files**

| Module | Spec | Cases | Notes |
|---|---|---|---|
| IPCBridge | `src/main/__tests__/IPCBridge.test.ts` | 16 | All 10 channels register; privacy sniff on `dictate:result` |
| OSController | `src/main/__tests__/OSController.test.ts` | 18 | `vi.hoisted` nut-js mock; atomic `keyboard.type` for chords |
| FSMReducer | `src/main/__tests__/FSMReducer.test.ts` | 20 | Table-style across 10 Intents × all 6 starting states |
| Watchdog | `src/main/__tests__/Watchdog.test.ts` | 6 | Synced `performance.now` spy + fake timers |
| ShortcutGuard | `src/main/__tests__/ShortcutGuard.test.ts` | 7 | Throwing emitter does not crash global accelerator |
| PasswordFieldGuard | `src/main/__tests__/PasswordFieldGuard.test.ts` | 9 | Edit+ES_PASSWORD, browser title hints (en+it), null-bindings |
| SettingsStore | `src/main/__tests__/SettingsStore.test.ts` | 9 | Deep-merge defaults, listener-throw isolation |
| TrayController | `src/main/__tests__/TrayController.test.ts` | 16 | State variants, idempotent dispose |
| STTService | `src/main/__tests__/STTService.test.ts` | 26 | Hash-mismatch refusal, 2 privacy assertions (no transcript in `console.*` or `onResult`) |

**Coverage gaps deliberately deferred to AREA 8 hardware tests:**
- Cursor-latency p95 < 80 ms is measured against real `nut-js` actuation, not in unit tests.
- ≥ 30 fps tracking requires the user's i7 box and a real webcam.
- Italian/English STT round-trip < 1.5 s is measured with real PCM samples.
- Packaged-`.exe` smoke (TASK #62) verifies asarUnpack of native `.node` bindings — only catchable on a fresh Windows 11 box.

`tsc --noEmit -p .` is clean. `eslint --quiet` is clean (the two `no-restricted-imports` boundaries and the `no-restricted-syntax` transcript/pcm/audio rule are all satisfied).

---

## 13. v0.2.0 Additions (Fase 1 v2)

v0.2.0 keeps the v1 contract frozen (the 10 Intents in `src/shared/intents.ts` are unchanged) and adds five user-facing capabilities through new modules and new IPC channels. This section is the canonical pointer; the per-area component specs are in `docs/TASK_PLAN_v2.md`.

### 13.1 New folders / files

```
src/main/
├── actions/
│   ├── ActionExecutor.ts            # routes ActionDescriptor → OSController / shell.openExternal / child_process.spawn
│   └── ActionLogger.ts              # privacy-safe execution log (kind + result only — no transcript / no path strings)
├── feedback/
│   └── GlobalCursorFeedbackWindow.ts # transparent, click-through, always-on-top BrowserWindow over the primary display
└── ghost/
    ├── GhostOverlayWindow.ts        # tiny always-on-top BrowserWindow that survives main-HUD close
    └── background-policy.ts         # AppShell minimize-vs-hide policy when backgroundMode toggles

src/renderer/
├── bindings/
│   └── BindingDispatcher.ts         # consumes recognized GestureFrame → looks up active profile → invokes ActionExecutor RPC
├── calibration/
│   └── CalibrationWizard.ts         # 5-step wizard: rectangle, pinch, palm radius, dominant hand, reference distance
├── feedback/
│   ├── feedback.html                # minimal HTML hosting the feedback canvas
│   └── feedback-renderer.ts         # paints ring/trail/aura/ripple/flash, no Node access
├── ghost/
│   ├── ghost.html
│   └── ghost-renderer.ts            # consumes ghost:frame / ghost:state / ghost:config; landmarks only
└── settings/
    ├── BindingsTab.ts               # Gesti tab: profiles + binding list + add/edit/delete + import/export
    └── ActionEditor.ts              # per-kind form for the 9 ActionDescriptor variants

src/shared/
├── bindings.ts                      # ActionDescriptor (9-kind discriminated union) + GestureBinding + BindingProfile + zod
├── gestures.ts                      # canonical GestureLabel union extracted from GestureClassifier (consumed by bindings.ts)
└── settings-v2.ts                   # full v0.2.0 Settings shape + DEFAULT_SETTINGS_V2 + migrateSettings(v1 → v2)
```

These modules are wired into the existing AppShell / AppRoot. No v1 file was deleted; `src/renderer/intents/IntentEmitter.ts` was extended (not replaced) to consult `BindingDispatcher` before falling back to the legacy hard-coded mapping.

### 13.2 ActionDescriptor 9-kind discriminated union

`src/shared/bindings.ts` defines `ActionDescriptor` as a tagged union with exactly nine `kind` values: `click | shortcut | launch_app | open_url | type_text | macro | pause_toggle | ptt | system`. Every binding in every profile resolves to one of these. The lint boundary is preserved: only `OSController` may import `@nut-tree-fork/nut-js`, and only `STTService` may import `smart-whisper`. `ActionExecutor` does NOT import nut-js directly — it composes `OSController` methods. `launch_app` uses `child_process.spawn` (main-only); `open_url` uses `shell.openExternal` (main-only); both are wrapped in `ActionExecutor` so the renderer never gets a path or a URL into a system shell. `ActionLogger` records `{ kind, success, error?, durationMs }` per execution — never the user's typed text, the launched path, or the URL.

A zod runtime schema for the union sits next to the TS type. Every binding crossing the import/export boundary or the `EXECUTE_ACTION` IPC is `safeParse`'d before dispatch.

### 13.3 New IPC channels (registry update — see also `src/shared/ipc-channels.ts`)

The forward Intent table in §5 is unchanged. The reverse-event and RPC tables grow as follows:

| Channel | Direction | Defined in | Purpose |
|---|---|---|---|
| `lifecycle:background-mode-entered` | main → renderer | `IPC_EVENT_CHANNELS` | AppShell fires when minimize hides main window with `backgroundMode=true` |
| `lifecycle:background-mode-exited`  | main → renderer | `IPC_EVENT_CHANNELS` | AppShell fires on restore |
| `ghost:frame-update-from-renderer`  | main-renderer → main | `IPC_GHOST_CHANNELS` | Throttled landmark frames (≤10 fps, **no pixels**) for the ghost window |
| `ghost:frame`                       | main → ghost-renderer | `IPC_GHOST_CHANNELS` | Forwarded landmark frame |
| `ghost:config`                      | main → ghost-renderer | `IPC_GHOST_CHANNELS` | `showCamera / showSkeleton / showStateLabel` toggles |
| `ghost:state`                       | main → ghost-renderer | `IPC_GHOST_CHANNELS` | Latest FSM state for the ghost label |
| `cursor-feedback:cursor-at`         | main → feedback-renderer | `IPC_FEEDBACK_CHANNELS` | Throttled cursor pixel coordinates |
| `cursor-feedback:action-fired`      | main → feedback-renderer | `IPC_FEEDBACK_CHANNELS` | `{ kind: LEFT/RIGHT/DRAG/COPY/PASTE, xPx, yPx }` for ripple/flash |
| `cursor-feedback:config`            | main → feedback-renderer | `IPC_FEEDBACK_CHANNELS` | Full `CursorFeedbackConfig` |
| `app:set-background-mode`           | renderer ⇄ main (RPC) | `IPC_RPC_CHANNELS.SET_BACKGROUND_MODE` | Confirm-dialog gated toggle |
| `app:set-auto-launch`               | renderer ⇄ main (RPC) | `IPC_RPC_CHANNELS.SET_AUTO_LAUNCH` | Toggle Windows auto-launch at login |
| `action:execute`                    | renderer ⇄ main (RPC) | `IPC_RPC_CHANNELS.EXECUTE_ACTION` | BindingDispatcher → ActionExecutor; zod-validated `ActionDescriptor` |
| `profile:set-active`                | renderer ⇄ main (RPC) | `IPC_RPC_CHANNELS.SET_ACTIVE_PROFILE` | Tray menu profile switch |
| `dialog:pick-file`                  | renderer ⇄ main (RPC) | `IPC_RPC_CHANNELS.PICK_FILE` | ActionEditor `launch_app` form opens native file picker |

**RPCs vs forward channels.** Every entry above marked `(RPC)` uses `ipcMain.handle` / `ipcRenderer.invoke`, returning a typed response. Forward channels (the v1 Intents) and reverse events use `ipcMain.on` / `webContents.send`. Mixing the two paths is a lint-ish discipline, not a hard rule; reviewers should reject PRs that cross the convention.

**Privacy invariants reinforced in v0.2.0.** Neither the ghost overlay nor the cursor feedback window ever receives raw video frames, audio, or transcripts. Ghost gets landmarks only (DEC-024). Cursor feedback gets pixel coordinates and an action-kind enum only. Both auxiliary windows have their own preload script, their own `contextIsolation: true` sandbox, and no access to `nut-js` or `smart-whisper`.

### 13.4 Schema migration

`src/shared/settings-v2.ts` exports a `migrateSettings(prev: unknown): SettingsV2` helper. The migration is keyed on a numeric `schemaVersion` field. v0.1.0 stores omit it; the migrator interprets that as schemaVersion 1 and applies the additive defaults (`calibration: null`, `calibrationCompleted: false`, `backgroundMode: false`, `autoLaunchAtLogin: false`, `ghostOverlay: { … }`, `cursorFeedback: { … }`, `bindingProfiles: [DEFAULT_PROFILE]`, `activeProfileId: DEFAULT_PROFILE.id`). The v1 fields are preserved verbatim. SettingsStore writes the migrated object back atomically on first read.

### 13.5 Whisper init is lazy

For startup performance, `STTService.init()` no longer loads the whisper model at app boot. The model is loaded on the first `DICTATE_START` Intent (left fist held ≥ 250 ms). SHA-256 verification (MUST-S-09) still runs — it now runs on first dictate, not on app launch. If anyone debugs "why nothing whisper-related happens at boot", this is why. The trade-off is a one-time ~1 s pause on the first PTT in a session.

---

_End of ARCHITECTURE.md._
