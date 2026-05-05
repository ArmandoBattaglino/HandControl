# Contributing to HandControl

Thanks for taking the time to look. HandControl is a single-developer personal-use project that is shared publicly for visibility — issues, discussions, and PRs are welcome, but please understand the maintainer is unlikely to merge feature work that doesn't already line up with the [Phase-2 backlog](docs/FUTURE_IMPLEMENTATIONS.md).

This doc covers what you need to know if you do want to contribute or just run the codebase locally.

---

## Setup

Requires **Windows 11 x64** + **Node 20+**. The native dependencies (`@nut-tree-fork/nut-js`, `smart-whisper`, `koffi`) only build on Windows; macOS and Linux are not supported.

```bash
git clone https://github.com/ArmandoBattaglino/HandControl
cd HandControl
npm install
npm run fetch-mediapipe      # ~7.5 MB (also runs on postinstall)
npm run fetch-whisper        # ~140 MB ggml-base.bin (optional — only needed for dictation)
npm run dev                  # Vite renderer + esbuild main with HMR
```

`npm run dev` opens a 1280×720 window with the camera active. First launch auto-runs the calibration wizard. To debug the main process, set `HANDCONTROL_DEV_TOOLS=1` to open Chromium DevTools.

---

## Code style

- **TypeScript strict.** `tsconfig.json` has `"strict": true` and `"exactOptionalPropertyTypes": true`. No `any` without an explicit `// @ts-expect-error` and a comment explaining why.
- **ESLint enforced.** `npm run lint` must be clean before any PR. The 3 pre-existing warnings (2 × `no-explicit-any` in `CameraCapture.test.ts`, 1 × unused `Coord` in `intents.ts`) are tolerated; new warnings are not.
- **Trust-boundary lint rules** (the most important rules in the codebase):
  - `@nut-tree-fork/nut-js` may **only** be imported from `src/main/os/OSController.ts`.
  - `smart-whisper` may **only** be imported from `src/main/stt/STTService.ts`.
  - `ipcRenderer` may **only** be imported from `src/preload/`.
  - The renderer reaches the main process exclusively through `window.handcontrol.*`; `window.require` and direct `ipcRenderer` access are forbidden.
- **No `console.log` of sensitive payloads.** ESLint statically forbids `console.*` of identifiers named `transcript`, `pcm`, or `audio`. Logs may include success / error booleans and Intent kinds; never transcript content, PCM samples, or full file paths.
- **Single source of truth for shared contracts.** Types and zod schemas live together under `src/shared/{intents,bindings,settings-v2,gestures,ipc-channels,fsm}.ts`. The renderer imports `type`-only; the main imports the full schemas for `safeParse`.
- **Time in milliseconds.** Hold thresholds and cooldowns use `performance.now()`, never frame counts. Edit `src/shared/fsm.ts` (`HOLD_THRESHOLDS_MS`, `COOLDOWNS_MS`) when tuning.
- **Inline OneEuroFilter (~30 LOC).** No npm dependency for the smoothing filter — see DEC-005.

---

## Test requirements

- **vitest.** `npm test` runs 695 cases across 39 spec files in ~1.2 s. No skipped tests; no `it.skip`, no `it.todo` left in committed code.
- **No weakened assertions.** If you change behaviour, update the assertion to match the new behaviour exactly. Don't loosen `toBe(5)` to `toBeGreaterThan(0)` to make a test pass.
- **Tests live next to the module they test.** `src/renderer/foo/Bar.ts` → `src/renderer/__tests__/Bar.test.ts`. Same convention for `src/main/__tests__/` and `src/shared/__tests__/`.
- **Privacy invariants are enforceable.** When you change an executor, add a "canary" assertion that scans every emitted log line for the canary string and asserts it never appears (see `ActionExecutor.test.ts` for the pattern).
- **IPC payloads validated in tests.** Every new `ipcMain.handle` handler should have a test that feeds it malformed input and asserts `safeParse` rejects it before any side effect runs.

Run before pushing:

```bash
npm run typecheck        # 0 errors
npm run lint             # 0 errors (3 pre-existing warnings tolerated)
npm test                 # 695 / 695 green
npm run build            # full build must succeed
```

---

## Privacy invariants

These are **non-negotiable** — a PR that breaks one of them is rejected on sight.

- **Transcripts never persisted.** Whisper output exists only in main-process stack frames between transcription and `OSController.pasteWithClipboardRestore`. The `dictate:result` IPC event carries `{success, error?}` only. No disk write. No log line. No IPC echo of transcript text. (MUST-S-05 / DEC-016)
- **No raw frames cross IPC.** The renderer owns the camera and MediaPipe; only landmark coordinates ever cross to the main process — never pixels.
- **No microphone capture without explicit gesture.** Mic is opened only when the FSM enters `DICTATING` after a held closed-fist PTT gesture. It is closed — and the PCM buffers explicitly cleared — the moment the gesture is released or transcription completes.
- **`ActionLogger` never records user text or full paths.** Type-text actions log `len=N` only. Launch-app actions log the basename only. Open-url actions log the hostname only. Macros log the step kinds only.
- **No telemetry.** No analytics SDK. No crash reporter. No remote config. CSP `connect-src 'self'` enforces the offline contract at the network layer.
- **No inline secrets.** There are no API keys, tokens, or credentials anywhere in the source. None should ever be added.

If you need to add a new IPC reverse event that could carry sensitive content, reuse the privacy guard pattern in `src/renderer/AppRoot.ts` that drops payloads with field names in `[transcript, text, pcm, samples, audio, audioData, rawText]`.

---

## Commit conventions

The repo loosely follows [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <short summary>

<body>

<footer>
```

`type` is one of: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `perf`, `build`, `ci`, `style`. `scope` is the closest module name (e.g. `os`, `fsm`, `stt`, `bindings`, `calibration`, `ghost`, `feedback`).

Examples (from the actual git log):

```
feat(bindings): add 9-kind ActionDescriptor + per-kind ActionEditor forms
fix(tracking): replace rVFC pump with setInterval+canvas to survive minimize
refactor(fsm): extract hold thresholds into src/shared/fsm.ts
test(action-executor): add cross-kind privacy canary scan
docs(readme): rewrite for v0.2.0 GitHub push
```

Keep the summary line under 72 characters. The body should explain **why**, not what — the diff already shows what changed.

If your change involves an architectural decision, append a `DEC-NNN` line to `docs/memory/DECISIONS.md` and reference it in the commit footer.

---

## Manual smoke tests

The full automated suite (`npm test`) exercises every piece of pure logic, but four classes of behaviour can only be verified by a human at a webcam:

1. **Cursor latency p95** — run [QA_REPORT_V2.md](docs/QA_REPORT_V2.md) §5 USv2-01..USv2-03.
2. **Calibration convergence** — USv2-04..USv2-08.
3. **Background mode + ghost overlay placement** — USv2-09..USv2-15.
4. **Bindings editor live capture** — USv2-21..USv2-30.

Before tagging any release, run the full USv2-01..USv2-33 script on a fresh Windows 11 box (or at least a clean userData wipe) and update the QA report with results.

---

## What NOT to send a PR for

- **Multi-platform support.** macOS / Linux are explicit non-goals (DEC-001).
- **Online features.** No telemetry, no cloud sync, no remote config — DEC-002 / DEC-016.
- **Replacing the trust boundary.** The lint rules around `nut-js` and `smart-whisper` are load-bearing security boundaries. PRs that loosen them will be closed without discussion.
- **Generic UI polish.** The HUD aesthetic is intentional (HandConnect-inspired neon skeleton). UI overhauls aren't on the roadmap.

For everything else, open an issue first to make sure your idea aligns with the project direction before you sink time into a PR.

---

## Need help?

- Read [`CLAUDE.md`](CLAUDE.md) for the per-task playbooks ("To add a new gesture", "To add a new ActionDescriptor kind", etc.).
- Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the folder tree, IPC contracts, and the 12 MUST-S → file map.
- Browse [`docs/memory/agents/`](docs/memory/agents/) — every specialist agent keeps a session log of every change it made and why. It's the closest thing to a design diary the project has.
