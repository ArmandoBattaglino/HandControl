# HandControl

## Project Overview
HandControl is a Windows 11 Electron desktop application that turns a single USB 1080p webcam into a full-control surface for the operating system. The user controls the cursor, clicks, drags, copy/paste, and window switching with hand gestures, and dictates Italian or English text via a push-to-talk hand gesture that triggers offline Whisper transcription. The aesthetic borrows from the open-source HandConnect project (neon skeleton overlay, particle effects, Web Audio click sounds), but the input layer is real (`@nut-tree-fork/nut-js` driving Win32 `SendInput`), not simulated.

## Running the Project

```bash
# Install dependencies (Node 20+, Windows x64)
npm install

# Development — Vite renderer + tsc/esbuild main, with HMR
npm run dev

# Type-check only
npm run typecheck

# Lint (eslint with strict TypeScript + custom no-restricted-imports rule for nut-js)
npm run lint

# Tests (unit + integration)
npm run test

# Build renderer + main to ./dist
npm run build

# Package portable Win-x64 .exe with electron-builder (asarUnpack handles native + wasm)
npm run package
```

The packaged artifact is a single portable `.exe` under `release/`. No installer, no code signing in MVP — SmartScreen warning is accepted.

## Code Conventions

- **TypeScript strict** (`"strict": true` in `tsconfig.json`). No `any` without an explicit `// @ts-expect-error` and a comment explaining why.
- **OS input isolation**: ONLY `OSController` may import from `@nut-tree-fork/nut-js`. An eslint `no-restricted-imports` rule enforces this. Any other module that needs to actuate input does so by calling OSController.
- **IPC validation**: every `ipcMain.handle` callback validates its incoming payload against a `zod` schema before doing anything. Renderer is treated as untrusted.
- **No inline secrets, no API keys**: HandControl is fully offline. There are no credentials anywhere in the source or env.
- **No `console.log` of transcribed text or PCM audio**: privacy MUST. Logs may include success/error booleans and Intent kinds, never transcript content.
- **Time-based FSM holds**: hold thresholds and cooldowns are in milliseconds (`performance.now()`), never in frame counts.
- **Inline OneEuroFilter** (~30 LOC) — no npm dependency for the smoothing filter.
- **Filenames preserved**: MediaPipe wasm files (`vision_wasm_internal.wasm/.js` and the nosimd pair) and the model file (`hand_landmarker.task`) MUST keep their original filenames — do NOT hash or rename in the build.
- **Single source of truth for the Intent contract**: `src/shared/intent.ts` (or equivalent) exports both the TypeScript types and the zod schemas. The renderer imports `type`-only; the main imports the full schemas.

## Environment Variables

**None required for MVP.** HandControl is fully offline: no telemetry, no cloud, no API keys, no configuration outside the in-app settings panel.

For development convenience, the build may read these optional vars:
- `HANDCONTROL_DEV_TOOLS=1` — open Chromium DevTools on launch in dev.
- `HANDCONTROL_LOG_LEVEL=debug|info|warn|error` — main-process log verbosity. Default `info`.

### Model and asset layout (in the packaged .exe)
- MediaPipe assets: `resources/app.asar.unpacked/dist/renderer/mp/` (wasm + `hand_landmarker.task`).
- Whisper model: `resources/app.asar.unpacked/whisper-models/ggml-base.bin` (default); `ggml-small.bin` if user opts into the post-install upgrade.
- Native bindings: `resources/app.asar.unpacked/node_modules/@nut-tree-fork/**` and `resources/app.asar.unpacked/node_modules/smart-whisper/**`.

asarUnpack globs are configured in `electron-builder.yml`. WebAssembly streaming-compile and native `.node` loading both require real on-disk paths — they cannot read from inside `app.asar`.

## Memory Location

Project memory lives in `docs/memory/`. Start with `docs/memory/knowledge/INDEX.md` for research findings, `docs/memory/DECISIONS.md` for architecture/product decisions (DEC-001..DEC-018), `docs/memory/PROJECT.md` for the project identity, and `docs/memory/CONTEXT.md` for the current session focus.

The PRD is at `docs/PRD.md` (v1.0, locked 2026-05-04). The task plan is at `docs/TASK_PLAN.md`.

## Current State

**v0.1.0 — MVP feature-complete.** All 18 PRD §11 components are implemented under `src/main/**`, `src/preload/**`, `src/renderer/**`, `src/shared/**`. `npm test` passes 190 vitest cases across 18 spec files. `npm run typecheck` is clean. `npm run lint` is clean (the two `no-restricted-imports` boundaries — nut-js to OSController, smart-whisper to STTService — are enforced by ESLint). User-facing docs are at `README.md`, `docs/ARCHITECTURE.md`, and `docs/GESTURE_CHEATSHEET.md`. Open AREA 8 work is the on-hardware NFR run, packaged-.exe smoke on a fresh Windows 11 box, and the final 12 MUST-S security audit.

Folder shape lives at `src/{main,preload,renderer,shared}` — see `docs/ARCHITECTURE.md` §2 for the full tree. Notable points the architecture doc has been reconciled to: PasswordFieldGuard lives at `src/main/safety/PasswordFieldGuard.ts` (alongside `Watchdog.ts` and `ShortcutGuard.ts` — there is no `src/main/security/` folder); the renderer entry is `src/renderer/AppRoot.ts` (not `index.tsx`); the AudioWorkletProcessor lives at `src/renderer/audio/pcm-worklet.js` and is copied verbatim into `dist/renderer/audio/` by `vite-plugin-static-copy`; the Vite config is `vite.config.mts` and electron-builder uses `electron-builder.config.cjs`.

## Current State (v0.2.0)

**v0.2.0 — Fase 1 features complete.** Five user-facing capabilities shipped on top of the v0.1.0 MVP:

- **Cursor mirroring** — Zoom-style horizontal flip in `IntentEmitter.ts` and `OverlayRenderer.ts`. The 10 v1 Intents are unchanged; only the X coordinate is inverted before emission.
- **Calibration wizard** — `src/renderer/calibration/CalibrationWizard.ts`. 5-step first-launch flow; persists to `Settings.calibration`; re-runnable from F2 → Calibrazione.
- **Background mode + ghost overlay + auto-launch** — `src/main/ghost/GhostOverlayWindow.ts` + `src/renderer/ghost/`. Tracking continues with the main HUD closed; tiny always-on-top window shows skeleton + state. Tray-toggleable Windows auto-launch.
- **Global cursor + click feedback** — `src/main/feedback/GlobalCursorFeedbackWindow.ts` + `src/renderer/feedback/`. Transparent click-through fullscreen overlay paints ring/trail/aura/ripple/flash + optional click sound.
- **Gesture customization with profiles + import/export** — `src/renderer/bindings/BindingDispatcher.ts` consumes named profiles (`BindingProfile[]` in settings); `src/main/actions/ActionExecutor.ts` resolves the 9-kind `ActionDescriptor`. Editor lives at `src/renderer/settings/BindingsTab.ts` + `ActionEditor.ts`. Tray menu switches profile.

**Tests:** `npm test` passes **513/513 vitest cases across 34 spec files**. `tsc --noEmit` and `eslint` clean. Both lint boundaries hold (nut-js → OSController only; smart-whisper → STTService only). `ActionExecutor` does not import nut-js directly; it composes OSController.

**New shared types** (single source of truth, importable by main + renderer + preload):
- `src/shared/bindings.ts` — `ActionDescriptor` 9-kind discriminated union (`click | shortcut | launch_app | open_url | type_text | macro | pause_toggle | ptt | system`), `GestureBinding`, `BindingProfile`, plus zod schemas for all three. Every IPC payload and every JSON import path runs `safeParse` first.
- `src/shared/settings-v2.ts` — full v0.2.0 settings shape + `DEFAULT_SETTINGS_V2` + `migrateSettings(prev) → SettingsV2`. Migration is keyed on `schemaVersion`; v0.1.0 docs are interpreted as version 1 and additively upgraded.
- `src/shared/gestures.ts` — canonical `GestureLabel` union extracted from `GestureClassifier.ts` so `bindings.ts` doesn't have to import from the renderer.

**Whisper init is LAZY in v0.2.0** — `STTService.init()` no longer loads the model at app boot. The model is loaded (and SHA-256 verified) on the FIRST `DICTATE_START` Intent. If you're debugging "why nothing whisper-related happens at boot", this is by design. The trade-off is a one-time ~1 s pause on the first PTT in a session; boot is now snappier.

**v2 plan** is `docs/TASK_PLAN_v2.md`. The v1 Intent contract (`src/shared/intents.ts`) is **frozen**. New behaviors flow through the new IPC channels (see `IPC_GHOST_CHANNELS`, `IPC_FEEDBACK_CHANNELS`, and the v2 entries in `IPC_RPC_CHANNELS`) and through `BindingDispatcher` + `ActionExecutor`, never by mutating the existing 10 Intent kinds.

## Common dev tasks

**To add a new gesture:**
1. Add the new label to the `GestureLabel` union and the classifier branch in `src/renderer/tracking/GestureClassifier.ts` (pure module — no DOM, no `Date.now()`, no Node imports).
2. Wire the handler in `src/renderer/intents/IntentEmitter.ts` — pulse vs hold semantics, cooldown if needed (cooldowns live in `src/shared/fsm.ts` `COOLDOWNS_MS`).
3. If the gesture maps to a new IPC kind, add the Intent type + zod schema to `src/shared/intents.ts`. The renderer imports `type`-only; the main imports the full schema for `safeParse`. Add the channel name to `src/shared/ipc-channels.ts` and the preload surface in `src/preload/index.ts`. Add an `ipcMain.handle` wrapper in `src/main/ipc/IPCBridge.ts` (zod-validate first), then the FSM transition + side effect in `src/main/fsm/FSMReducer.ts` and the actuation in `src/main/os/OSController.ts`.
4. If the gesture only maps to an existing Intent (e.g. a new `SHORTCUT.kind`), extend the `kind` enum in the schema and add the chord case to `OSController.sendShortcut`.
5. Add the gesture to `docs/GESTURE_CHEATSHEET.md`. The HUD cheatsheet content is hard-coded in `OverlayRenderer.ts`; update both.
6. Add a unit test next to the affected module (`src/{renderer,main}/__tests__/`).

**To change a hold threshold or cooldown:**
Edit `src/shared/fsm.ts` (`HOLD_THRESHOLDS_MS`, `COOLDOWNS_MS`). Both the renderer's advisory FSM (in IntentEmitter) and the main's authoritative FSM (in FSMReducer) read from this single file.

**To bump or swap a Whisper model hash:**
Note that `WHISPER_MODEL_HASHES` in `src/main/stt/STTService.ts` and `EXPECTED_SHA256` in `scripts/fetch-whisper.mjs` are pinned to the literal string `__PENDING__` until the dev runs the fetch script once and bakes in the actual observed hash from a known-good download. The two constants must move together — the script and the runtime check share one truth. Until they are pinned, the runtime emits a single startup warning containing the computed hash; the runtime still loads the model in `__PENDING__` mode (so first-run smoke works). After the user copies the printed hash into both files, mismatch → refuse to load.

**To add a new IPC reverse event:**
Add the channel to `src/shared/ipc-channels.ts`, the typed subscriber to `src/preload/index.ts`, the typed emit method to `src/main/ipc/IPCBridge.ts`, and the consumer in `src/renderer/AppRoot.ts`. Renderer code MUST go through `window.handcontrol.*` — no `ipcRenderer` calls and no `window.require`. The AppRoot has a privacy guard that drops `dictate:result` payloads containing any field name in `[transcript, text, pcm, samples, audio, audioData, rawText]`; reuse that pattern for any other event that could carry sensitive content.

**To add a new ActionDescriptor kind (v0.2.0):**
1. Extend the discriminated union in `src/shared/bindings.ts` and the zod schema next to it. Bump test fixtures.
2. Add a per-kind form to `src/renderer/settings/ActionEditor.ts`. The form renders inside the existing kind-switcher; it returns a typed `ActionDescriptor` from its `serialize()` method.
3. Add an executor branch in `src/main/actions/ActionExecutor.ts`. Compose `OSController` for keyboard/mouse output (do NOT import `nut-js` here — the lint boundary still rejects it). Use `child_process.spawn` for processes and `shell.openExternal` for URLs, both wrapped so the renderer never sees a raw path.
4. Cooldowns and per-action delay caps are enforced by the schema; if your new kind needs custom limits, add them to the schema, not the executor.
5. Add a unit test under `src/main/__tests__/ActionExecutor.test.ts` and `src/renderer/__tests__/ActionEditor.test.ts`. The privacy invariant (`ActionLogger` never records the user's typed text or paths) must continue to hold — assert on the log shape.

**To add a new IPC RPC (v0.2.0):**
1. Add the constant to the appropriate group in `src/shared/ipc-channels.ts` (`IPC_RPC_CHANNELS` for request/response with non-empty payloads in both directions).
2. Expose a typed wrapper on `window.handcontrol.*` in `src/preload/index.ts`. RPCs use `ipcRenderer.invoke`, returning a `Promise`.
3. Register the handler in `src/main/AppShell.ts` (or the closest existing module) using `ipcMain.handle` — NOT `ipcMain.on`. zod-validate the payload before any side effect. Return a typed result.
4. Forward channels (Intents) and reverse events still use `ipcMain.on` / `webContents.send` respectively. Mixing handle/on across the same channel will silently drop messages.

**To rebuild after a settings schema change:**
1. Bump `schemaVersion` in `src/shared/settings-v2.ts`.
2. Add a migration branch in `migrateSettings(prev)` that detects the prior version and patches forward to the new shape additively. Defaults come from `DEFAULT_SETTINGS_V2` for any missing field.
3. Write a migration test under `src/shared/__tests__/settings-v2.test.ts` covering: previous version → new version, partial-prior → new with defaults, malformed prior → defaults.
4. The SettingsStore writes the migrated object back to disk on first read, so users will not see "settings reset" messaging unless the migration genuinely cannot recover.
