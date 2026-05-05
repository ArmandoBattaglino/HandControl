# HandControl

> Control Windows with hand gestures and voice. Webcam-only. 100% offline.

[![tests](https://img.shields.io/badge/tests-695%20passing-brightgreen)](docs/QA_REPORT_V2.md)
[![typecheck](https://img.shields.io/badge/typecheck-clean-brightgreen)](#)
[![lint](https://img.shields.io/badge/lint-clean-brightgreen)](#)
[![platform](https://img.shields.io/badge/platform-Windows%2011-0078D4)](#)
[![electron](https://img.shields.io/badge/made%20with-Electron%2030-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![typescript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![license](https://img.shields.io/badge/license-UNLICENSED-lightgrey)](LICENSE)
[![version](https://img.shields.io/badge/version-v0.2.0-blueviolet)](docs/memory/CHANGELOG.md)

---

## Demo

![HandControl in action](docs/screenshot.png)

> _Screenshot placeholder — TODO: capture v0.2.0 HUD with neon skeleton overlay, the ghost overlay corner thumbnail, and the calibration banner._

What you see when HandControl is running: a 1280×720 window with a live camera feed, a neon-cyan hand skeleton drawn over your hand in real time, an FSM state badge in the top-left, and a small floating cheatsheet you can toggle with **F1**. Pinch your thumb and index finger together to click. Hold a closed left fist to dictate. Press **F2** to open settings, **ESC** for a panic exit that releases every modifier the app has ever pressed.

If background mode is on, closing the main window keeps tracking alive — a tiny always-on-top **ghost overlay** in the corner shows your live skeleton and the current FSM state so you know HandControl is still listening.

---

## What it does

- 🖱️ **Cursor + click control via hand gestures.** Move your hand → cursor follows (Zoom-style mirroring). Pinch thumb-index for left click, thumb-middle for right click. Pinch-and-hold to drag. Drives Win32 `SendInput` through `nut-js` — every gesture goes through the real OS input path, not a simulator.
- 🎤 **Italian / English voice dictation via push-to-talk gesture.** Hold a closed left fist for ~250 ms, speak, release. Offline Whisper transcribes locally and types the result into whatever field has focus. No cloud, no API key, no transcript ever written to disk.
- ⚙️ **Customizable gesture bindings + named profiles + import / export.** Edit the 9-kind `ActionDescriptor` map in F2 → Gesti (click / shortcut / launch_app / open_url / type_text / macro / pause_toggle / ptt / system). Save profiles by name; switch active profile from the system tray; export / import as JSON.
- 👁️ **Background mode with always-on-top mini-overlay.** Close the main HUD and tracking keeps running. A frameless click-through ghost overlay shows your skeleton + FSM state in a corner. Optional auto-launch at Windows login from the tray.
- 🔒 **100% offline. No telemetry. No cloud.** Zero outbound network requests at runtime. CSP `connect-src 'self'` blocks accidental egress. MediaPipe assets vendored, Whisper model SHA-256-verified, Electron hardened (`contextIsolation`, `sandbox`, `nodeIntegration: false`).

---

## Quick start

Requires Windows 11 x64 + Node 20+.

```bash
git clone https://github.com/ArmandoBattaglino/HandControl
cd HandControl
npm install
npm run fetch-mediapipe      # ~7.5 MB MediaPipe HandLandmarker (wasm + .task)
npm run fetch-whisper-tiny   # ~75 MB Whisper tiny multilingual (default)
npm run fetch-whisper-bin    # ~4 MB whisper-cli.exe + DLLs (BUG-03 Round 9 STT engine)
npm run dev                  # Vite renderer + esbuild main, HMR, launches Electron
```

`npm run fetch-mediapipe` runs automatically on `postinstall`. The Whisper model + binary are opt-in but required for dictation. Without them, dictation gestures are recognized but transcription is skipped with a toast.

**STT engine:** dictation runs `bin/whisper-cli.exe` as an OS subprocess (BUG-03 Round 9 — replaced `smart-whisper` after persistent `STATUS_STACK_BUFFER_OVERRUN` crashes on Windows + Electron 30). `npm run fetch-whisper` still works for the larger `base`/`small` models if you want better quality once the engine is verified working.

**First launch** auto-runs the 5-step calibration wizard (active rectangle → pinch threshold → open-palm radius → dominant hand → reference distance). Re-run anytime from **F2 → Calibrazione → Ricalibra**.

### Other useful commands

```bash
npm run build           # production build → dist/
npm start               # run the built app
npm run package         # portable Win-x64 .exe → release/
npm run typecheck       # tsc --noEmit
npm run lint            # eslint with trust-boundary rules
npm test                # vitest run — 695 cases across 39 files
```

---

## System requirements

| | Minimum | Recommended |
|---|---|---|
| OS | Windows 11 x64 | Windows 11 x64 |
| Node (dev only) | 20.x | 20.x LTS |
| Camera | USB 720p webcam | USB 1080p webcam, well-lit |
| Microphone | _(only if you use dictation)_ | USB or laptop mic, quiet room |
| RAM | 4 GB free | 8 GB free |
| GPU | none (CPU MediaPipe + CPU Whisper) | none (no GPU build path) |

---

## Documentation index

The polished entry point for everything else is the **[docs hub](docs/README.md)**. Quick links by audience:

### For users

| Doc | What it covers |
|---|---|
| [docs/GESTURE_CHEATSHEET.md](docs/GESTURE_CHEATSHEET.md) | Every gesture, every action, ASCII reference sketches, calibration walkthrough, customization workflow |
| [docs/QA_REPORT_V2.md](docs/QA_REPORT_V2.md) §5 | The 33 numbered manual smoke tests (USv2-01..USv2-33) you can run after `npm run dev` |

### For developers

| Doc | What it covers |
|---|---|
| [docs/README.md](docs/README.md) | The central documentation hub / index |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Folder tree, modules, IPC contracts, security boundaries, build pipeline |
| [docs/PRD.md](docs/PRD.md) | Product Requirements v1.0 — 12 sections, 18 components |
| [docs/EXECUTION_PLAN.md](docs/EXECUTION_PLAN.md) | Build phase plan + critical path |
| [docs/TASK_PLAN.md](docs/TASK_PLAN.md) | v0.1.0 MVP plan (66 tasks, completed) |
| [docs/TASK_PLAN_v2.md](docs/TASK_PLAN_v2.md) | v0.2.0 Fase 1 plan (95 tasks, completed) |
| [docs/FUTURE_IMPLEMENTATIONS.md](docs/FUTURE_IMPLEMENTATIONS.md) | Phase-2 backlog (15 tickets) |
| [docs/memory/CODE_MAP.md](docs/memory/CODE_MAP.md) | Live module map (auto-updated) |
| [docs/memory/DECISIONS.md](docs/memory/DECISIONS.md) | DEC-001..DEC-032 architectural decisions |

### For contributors

| Doc | What it covers |
|---|---|
| [CONTRIBUTING.md](CONTRIBUTING.md) | Setup, code style, test requirements, privacy invariants, commit conventions |
| [CLAUDE.md](CLAUDE.md) "Common dev tasks" | How to add a new gesture, change a hold threshold, add an `ActionDescriptor` kind, add an IPC RPC |
| [docs/QA_REPORT_V2.md](docs/QA_REPORT_V2.md) §5 | Manual smoke-test script |
| [docs/SECURITY_AUDIT_V2.md](docs/SECURITY_AUDIT_V2.md) | 12 MUST-S security audit (v0.2.0) |

---

## Tech stack

| Layer | Technology |
|---|---|
| Shell | Electron 30 |
| Language | TypeScript 5 (strict) |
| Bundler | Vite 5 (renderer) + esbuild (main / preload) |
| Vision | MediaPipe Tasks Vision (HandLandmarker) |
| STT | smart-whisper (N-API around whisper.cpp), `ggml-base.bin` multilingual |
| OS input | `@nut-tree-fork/nut-js` 4.2.6 → Win32 `SendInput` |
| Validation | zod 3 — every IPC payload validated with `safeParse` |
| Persistence | electron-store (JSON, unencrypted by design) |
| Tests | vitest 1.6 |

Trust-boundary lint rules (enforced by ESLint `no-restricted-imports`):
- `@nut-tree-fork/nut-js` may **only** be imported from `src/main/os/OSController.ts`.
- `smart-whisper` may **only** be imported from `src/main/stt/STTService.ts`.
- `ipcRenderer` may **only** be imported from `src/preload/`.

---

## Roadmap

The full Phase-2 backlog lives in [`docs/FUTURE_IMPLEMENTATIONS.md`](docs/FUTURE_IMPLEMENTATIONS.md). One-line teasers per tier:

- **Tier 1 — UX polish** — per-application binding profiles, gesture training mode, multi-monitor cursor.
- **Tier 2 — Reach** — handedness toggle, on-screen accessibility keyboard, two-handed sequenced chords.
- **Tier 3 — Distribution** — code signing, auto-update channel, signed installer, optional crash reporting (opt-in).
- **Tier 4 — Models** — Italian-fine-tuned Whisper variant, optional GPU MediaPipe path, custom gesture training pipeline.

---

## Privacy & security

- **Fully offline.** Zero outbound network requests at runtime. CSP `connect-src 'self'` blocks any accidental egress and makes a leak observable in DevTools.
- **No telemetry, analytics, or crash reporting.** By design.
- **Transcripts never persisted.** Whisper output exists only in main-process stack frames between transcription and `OSController.pasteWithClipboardRestore`. The `dictate:result` IPC event carries `{success, error?}` only — no transcript text crosses the boundary. ESLint statically forbids `console.*` of identifiers named `transcript`, `pcm`, or `audio` (MUST-S-05 / DEC-016).
- **MediaPipe assets vendored.** `hand_landmarker.task` + the wasm runtime are committed under `assets/` and copied verbatim into the build — no CDN, no runtime download.
- **Whisper model SHA-256-verified.** Both `ggml-base.bin` and the optional `ggml-small.bin` are hashed at startup against `WHISPER_MODEL_HASHES`. Mismatch → the model refuses to load and the HUD raises a toast.
- **Electron hardened.** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`. Preload uses `contextBridge` exclusively; `ipcRenderer` is never leaked to the renderer.
- **Panic-release floor.** A `panicReleaseAll()` function explicitly releases all 8 modifier keys plus any held mouse button. Wired to 5 callsites: FSM→PAUSED, the ESC global shortcut, the modifier watchdog (>2 s held + idle), main `before-quit`, and the STT-pipeline error fallback (DEC-007).

Full mapping: [`docs/SECURITY_AUDIT_V2.md`](docs/SECURITY_AUDIT_V2.md) §3 "12 MUST-S verification".

---

## Status

- **Version:** v0.2.0 (Fase 1 feature-complete)
- **Tests:** 695 / 695 passing (39 vitest files, ~1.2 s)
- **Typecheck:** clean (`tsc --noEmit -p .`)
- **Lint:** clean (3 pre-existing warnings, unchanged since v0.1.0)
- **AC coverage:** 18 of 23 acceptance criteria fully covered by automated tests; 5 deferred to user manual smoke (see [`QA_REPORT_V2.md`](docs/QA_REPORT_V2.md))

---

## License

HandControl is currently **UNLICENSED**. The repository is public for visibility, but no license grant is implied — you may not redistribute or build derivative works without permission. Contact the maintainer for licensing inquiries. See [LICENSE](LICENSE).

---

## Credits

- **[HandConnect](https://github.com/google/mediapipe)** — visual aesthetic inspiration (neon skeleton overlay, particle effects, Web Audio click sounds). HandControl borrows the look; the input layer and architecture are independently built.
- **[MediaPipe Hands](https://developers.google.com/mediapipe/solutions/vision/hand_landmarker)** (`@mediapipe/tasks-vision`) — landmark detection.
- **[smart-whisper](https://github.com/sirleo/smart-whisper)** — N-API wrapper around `whisper.cpp` for persistent in-memory STT.
- **[@nut-tree-fork/nut-js](https://github.com/nut-tree-fork/nut.js)** — Win32 `SendInput` synthesis.
- **[Electron](https://www.electronjs.org/)** — the app shell.
- **[1€ Filter (Casiez et al.)](https://gery.casiez.net/1euro/)** — the inline OneEuroFilter (~30 LOC, no npm dep) that smooths cursor coordinates.
