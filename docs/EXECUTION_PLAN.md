# EXECUTION PLAN — HandControl Build Phase

Orchestrator-level plan for the build phase. Maps the 18 components in PRD §11 (plus AREA 1 foundation, AREA 6 voice extras, and AREA 8 final QA/docs/security) into parallelizable phases, names the critical path, allocates the agent roster, and flags the highest-risk tasks.

This file is the orchestration counterpart to `docs/TASK_PLAN.md` (authored by the Project Manager). Where TASK_PLAN.md enumerates atomic tasks, this document enumerates **phases**, **lanes**, and **dependencies**.

---

## 1. Phase Diagram

Phases run top-to-bottom. Within each phase, lanes (`|`) execute in parallel. Each phase ends at an explicit synchronization barrier (CHECKPOINT) before the next phase begins.

```
                          PHASE 1 — FOUNDATION (sequential bottleneck)
                          +---------------------------------------+
                          | AREA 1: project scaffold              |
                          |   - Electron + Vite + TS workspace    |
                          |   - main / preload / renderer split   |
                          |   - eslint, prettier, vitest, zod     |
                          |   - electron-builder skeleton         |
                          |   - shared types/ + schemas/ packages |
                          +---------------------------------------+
                                          |
                                          v
        PHASE 2 — PURE FOUNDATIONS (parallel, no I/O, fully unit-testable)
        +-------------------+  +-----------------------+  +----------------------+
        | 11.4 OneEuroFilter|  | 11.3 GestureClassifier|  | shared zod schemas   |
        | (pure fn + tests) |  | (pure fn + tests)     |  | (Intent, FSM events) |
        +-------------------+  +-----------------------+  +----------------------+
                                          |
                                          v   TEST GATE: pure-fn unit tests green
                                          |
        PHASE 3 — TRACKING PIPELINE  ||  MAIN PROCESS SCAFFOLD
        +------------------------------+  +----------------------------------+
        | RENDERER LANE                |  | MAIN LANE                        |
        |  11.1 CameraCapture          |  |  11.7 PreloadBridge (contextIso) |
        |   -> 11.2 HandTracker        |  |  11.8 IPCBridge (zod validation) |
        |       (MediaPipe vendor!)    |  |  11.9 FSMReducer skeleton        |
        |   -> 11.6 IntentEmitter      |  |     (advisory, no actuation yet) |
        |       (advisory FSM wiring)  |  |  11.15 SettingsStore (electron-  |
        |                              |  |     store, defaults)             |
        +------------------------------+  +----------------------------------+
                                          |
                                          v   AREA CHECKPOINT A:
                                          |   Intents flow camera -> renderer FSM
                                          |   -> IPC -> main FSM (logs only).
                                          |
        PHASE 4 — ACTUATION  ||  RENDERER UX
        +------------------------------+  +----------------------------------+
        | MAIN LANE (actuation)        |  | RENDERER LANE (UX)               |
        |  11.10 OSController (nut-js) |  |  11.5 OverlayRenderer            |
        |  11.13 Watchdog (2s mod      |  |     (Canvas2D + WebAudio +       |
        |        release)              |  |      cheatsheet)                 |
        |  11.14 ShortcutGuard (ESC    |  |                                  |
        |        globalShortcut)       |  |                                  |
        +------------------------------+  +----------------------------------+
                                          |
                                          v   AREA CHECKPOINT B (AC-1):
                                          |   Pinch + move actually drives the
                                          |   OS cursor. Panic-release works.
                                          |
        PHASE 5 — VOICE  ||  SHELL INTEGRATION
        +------------------------------+  +----------------------------------+
        | VOICE LANE                   |  | SHELL LANE                       |
        |  MicCapture (renderer)       |  |  11.16 TrayController            |
        |  11.11 STTService            |  |  11.17 AppShell (electron entry, |
        |     (smart-whisper, model    |  |     window mgmt, lifecycle)      |
        |      integrity)              |  |                                  |
        |  11.12 PasswordFieldGuard    |  |  electron-builder packaging      |
        |     (koffi + Win32)          |  |     (asarUnpack rules)           |
        |  clipboard-preserve paste    |  |                                  |
        +------------------------------+  +----------------------------------+
                                          |
                                          v   AREA CHECKPOINT C:
                                          |   Voice -> text in focused field;
                                          |   tray menu live; .exe boots.
                                          |
                          PHASE 6 — INTEGRATION (sequential)
                          +---------------------------------------+
                          | 11.18 Renderer AppRoot                |
                          |   wires: Camera/Tracker/Classifier/   |
                          |   Filter/IntentEmitter/Overlay/Mic    |
                          |   to PreloadBridge.                   |
                          | End-to-end pipeline live.             |
                          +---------------------------------------+
                                          |
                                          v   AREA CHECKPOINT D:
                                          |   Full E2E flow, all ACs reachable.
                                          |
        PHASE 7 — HARDENING (parallel, run by specialists)
        +------------------+  +------------------+  +-----------------------+
        | qa-tester        |  | documenter       |  | security              |
        |  AC suite, perf, |  | README, SECURITY,|  | preload audit, IPC    |
        |  watchdog drills |  | troubleshooting  |  | schema audit, signing |
        +------------------+  +------------------+  +-----------------------+
                                          |
                                          v   FINAL CHECKPOINT: ship
```

---

## 2. Critical Path

The longest sequential chain (each link blocks the next; any slip slips the ship date 1:1):

1. **AREA 1 scaffold** — Electron + Vite + TS workspace (no upstream).
2. **MediaPipe asset vendoring** — `.task` model + `vision_wasm_internal.{js,wasm}` resolved through Vite, served from disk in dev and from `asarUnpack` in prod. Validate inside a packaged `.exe` early, not at the end.
3. **11.2 HandTracker** — HandLandmarker initialized, 30 fps detections flowing, normalized landmarks emitted.
4. **11.3 GestureClassifier** — pinch / two-finger / fist / palm / thumbs from landmark geometry.
5. **11.6 IntentEmitter** — advisory renderer FSM emits typed `Intent` events with hysteresis + debouncing.
6. **11.8 IPCBridge** — zod-validated channel between renderer and main; rejects malformed payloads.
7. **11.9 FSMReducer** — authoritative state machine in main; deterministic transitions.
8. **11.10 OSController** — nut-js mouse/keyboard actuation, idempotent modifier handling.
9. **AC-1 cursor verification** — pinch-and-move reliably moves the real OS cursor under jitter and at edges.

Everything else (Overlay, Tray, Settings, voice, packaging, docs, security review) hangs off branches that can begin earlier or run in parallel with later links of this chain. If the critical path slips, the project slips. If a parallel lane slips, the project does not slip until that lane's CHECKPOINT.

---

## 3. Agent Roster

Counts and primary assignments. A specialist can be re-tasked across phases; the count below is the minimum simultaneous capacity needed to keep the critical path unblocked.

| Agent          | Count | Primary scope                                                                                                                           |
| -------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------- |
| architect      | 1     | One up-front design pass: confirm component contracts, IPC schema shape, packaging strategy. Does not return after Phase 1.             |
| backend-dev    | ~10   | Main-process tasks: 11.7 Preload, 11.8 IPC, 11.9 FSM, 11.10 OSController, 11.11 STT, 11.12 PasswordGuard, 11.13 Watchdog, 11.14 ShortcutGuard, 11.15 Settings, 11.16 Tray, 11.17 AppShell. |
| frontend-dev   | ~8    | Renderer tasks: 11.1 Camera, 11.2 HandTracker, 11.3 Classifier, 11.4 Filter, 11.5 Overlay, 11.6 IntentEmitter, MicCapture, 11.18 AppRoot. |
| devops         | 1     | electron-builder config, asarUnpack rules for nut-js / smart-whisper / koffi / wasm / tflite, code signing, packaged-exe smoke test.    |
| qa-tester      | 1     | TEST GATEs after pure-fn phase, AREA CHECKPOINTs A/B/C/D, final AC-1 through AC-N suite, watchdog and panic-release drills.             |
| documenter     | 1     | One pass at the end: README, SECURITY.md, troubleshooting (camera permission, mic permission, password-field UX, model file path).      |
| security       | 1     | One pass at the end: preload contextIsolation audit, IPC schema fuzz, native-module surface audit, signed-binary verification.          |

---

## 4. Risk Flags

Tasks most likely to block the critical path or require rework. Schedule each one's first viable smoke test as **early** as possible — do not let any of these sit until the end.

- **11.2 HandTracker — MediaPipe asset vendoring (HIGHEST).** The HandLandmarker `.task` model and the `vision_wasm_internal.{js,wasm}` runtime do not survive a naive Vite build. They must be resolved through Vite in dev *and* unpacked from asar in prod. **Mitigation:** ship a packaged `.exe` that loads HandLandmarker successfully at the end of Phase 3 — before adding any other complexity. This is the canary for the entire packaging story.

- **11.11 STTService — smart-whisper native compile + model integrity + audio path.** Native module rebuild against Electron's Node ABI, ggml model SHA verification, 16 kHz mono PCM piping from renderer MicCapture. Any one of these can derail the voice lane. **Mitigation:** validate the prebuilt binary against the target Electron version *before* writing service code; gate on a 3-second canned-audio transcribe test.

- **11.10 OSController + 11.13 Watchdog — panic-release machinery.** This is the load-bearing piece for daily-driver feel. A stuck Ctrl/Shift/Alt is worse than no app. **Mitigation:** write the Watchdog drill (force a stuck modifier, assert release within 2 s) at the same time as the OSController, not after.

- **11.12 PasswordFieldGuard — koffi + Win32 GetForegroundWindow / EM_GETPASSWORDCHAR.** Niche FFI surface, edge cases in browser password fields vs native Win32. **Mitigation:** acceptance test against Chrome, Edge, Windows credential prompt, and a native Win32 dialog before declaring done.

- **electron-builder packaging — asarUnpack of native modules + wasm + tflite.** Historically the most painful integration step. Each native module (nut-js, smart-whisper, koffi) plus each non-JS asset (wasm, tflite, ggml) needs an explicit unpack rule. **Mitigation:** devops owns this from Phase 3 onward and re-runs a packaged smoke test at the end of every phase, not just at the end of the project.

---

Critical path estimated at 9 sequential bottleneck tasks across 7 phases.
