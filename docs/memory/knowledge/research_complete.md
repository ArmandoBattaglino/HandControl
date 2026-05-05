---
name: HandControl Master Research Brief
topic: full-research-synthesis
source: 4 parallel topic researchers + supervisor synthesis
relevant_to: prd-writer, architect, backend-dev, frontend-dev, qa-tester, security
date: 2026-05-04
---

# Full Research Brief: HandControl
_Supervisor synthesis · 2026-05-04_
_Coverage: 4 topics from Researchers + 0 gaps filled by Supervisor_

This document synthesizes findings from four parallel topic investigations:
- **Researcher A** — Whisper Italian STT in Electron
- **Researcher B** — MediaPipe vendoring for offline portable .exe
- **Researcher C** — `@nut-tree-fork/nut-js` modifier-key safety on Windows 11
- **Researcher D** — One-Euro filter parameters + gesture FSM patterns

All four returned high-confidence recommendations. One day-1 verification flag remains (Italian WER `base` vs `small` not directly measured) — see Open Risks.

---

## Tech Stack — Final Recommendations

| Layer | Chosen | Version | Why | Alternatives considered & rejected |
|---|---|---|---|---|
| App shell | Electron | latest stable (≥30.x) | Mature Windows packaging, Chromium WebRTC mic stack, asar/asarUnpack ecosystem | Tauri (no Node-native nut.js compat path in 2-day window); native Win32 (out of scope) |
| Language | TypeScript | ^5.x | Type-checked Intent contracts, better refactor safety; default Electron template | Plain JS (rejected — Intent boundary deserves zod+types) |
| Hand tracking | `@mediapipe/tasks-vision` (HandLandmarker) | ^0.10.35 (2026-04-27) | Actively maintained (~2.87M weekly DL), Promise/TS API, GPU delegate, last release 1 week before research | `@mediapipe/hands` (LEGACY, last release Feb 2023, 19.7K weekly DL — REJECTED); `@tensorflow-models/hand-pose-detection` (rebundles legacy MediaPipe under MediaPipe runtime — REJECTED) |
| STT engine wrapper | `smart-whisper` | ^0.8.x | Native N-API binding, persistent in-memory model (no cold-load per PTT), parallel inferences, Windows prebuilds | `nodejs-whisper` (CLI shell-out, model reloads per call — FALLBACK only if smart-whisper fails to install); `whisper-node` (~2 years stale — REJECTED); `naudiodon` capture (native rebuild pain — REJECTED); SoX CLI bundling (packaging pain — REJECTED) |
| Whisper model | ggml multilingual | `base` default (~140 MB) shipping; `small` (~466 MB) optional via settings | Italian-first but 2-day MVP must keep installer reasonable; user can upgrade to `small` post-install | `base.en` (English-only — REJECTED, user is Italian); `large` (~3 GB — out of scope for portable .exe) |
| OS input synthesis | `@nut-tree-fork/nut-js` | latest fork | API-compatible with upstream nut.js, libnut native binding, the only credible Node path to `SendInput` | `robotjs` (escalation only if stuck-key incidents persist); direct N-API to SendInput (out of scope for 2-day MVP) |
| Smoothing filter | inline OneEuroFilter (~30 lines) | n/a | npm packages all unmaintained ports of same algorithm; supply-chain hygiene wins; algorithm is stable since 2012 | `1eurofilter`, `@webarkit/oneeurofilter-ts`, `@david18284/one-euro-filter` (all rejected — zero maintenance, zero value over copy-paste) |
| IPC validation | `zod` | latest | Runtime schema enforcement for Intent boundary; main process never trusts renderer payloads | `io-ts` (heavier API, less idiomatic); hand-rolled guards (drift risk) |
| Packager | `electron-builder` | latest | `asarUnpack` glob support, portable .exe target, Windows code-signing path for P1 | `electron-forge` (no advantage here); raw `electron-packager` (no asarUnpack ergonomics) |
| Overlay rendering | Canvas 2D + Web Audio | n/a | Matches HandConnect aesthetic reference; no extra deps; renderer-only | WebGL (overkill for skeleton overlay); SVG (worse perf at 30fps) |

---

## Architecture Deep Dive

**Process split.** Two Electron processes plus the preload bridge.

- **Renderer** owns: `getUserMedia` camera capture, MediaPipe HandLandmarker (WASM + WebGL2 delegate), per-frame landmark stream, `OneEuroFilter` (X + Y instances), `GestureClassifier` (pure functions on landmark frames), the FSM-input layer that emits `Intent` messages, the Canvas 2D / Web Audio neon overlay HUD, and `MediaRecorder` for PTT audio capture. The renderer is sandboxed (`contextIsolation: true`, `nodeIntegration: false`); it has no Node access and no network reachability under CSP.
- **Main** owns: the authoritative FSM reducer (single source of truth for mode), `OSController` (the only module that imports `@nut-tree-fork/nut-js`), `STTService` (smart-whisper model resident in memory), `ShortcutGuard` (global ESC + 2 s modifier watchdog), `SettingsStore` (electron-store JSON, unencrypted, documented), `IPCBridge` with zod validation at the boundary, and lifecycle hooks for panic-release.
- **Preload** exposes a strictly typed `window.handcontrol` surface via `contextBridge.exposeInMainWorld`. No raw `ipcRenderer` leak. Methods are 1:1 with the Intent enum.

**The Intent boundary is the contract.** The renderer never calls `nut-js` and never sees keyboard state; the main process never sees raw landmarks, never sees pixels, never sees PCM beyond a `Buffer` it transcribes. Every renderer→main message is one of: `MOVE_CURSOR{x,y}`, `CLICK{button}`, `DRAG_START{x,y}` / `DRAG_END{x,y}`, `SHORTCUT{kind: 'alt+tab'|'alt+shift+tab'|'ctrl+tab'|'ctrl+c'|'ctrl+v'}`, `DICTATE_START`, `DICTATE_AUDIO_CHUNK{pcm: ArrayBuffer}`, `DICTATE_STOP`, `PAUSE_TOGGLE`, `PANIC_EXIT`. Each is zod-validated on arrival. The main FSM reducer is the only place that translates Intents to actuator calls, applies cooldowns (CLICK 300 ms, SHORTCUT 500 ms, DICTATE 800 ms, PAUSE 1500 ms), and rejects Intents that violate mode invariants (e.g. `MOVE_CURSOR` while `DICTATING` is dropped, not actuated).

**Audio capture path (revised from CLAUDE.md original).** Renderer-side `MediaRecorder` (or raw `AudioContext` + `ScriptProcessorNode`/`AudioWorkletNode` for PCM) captures 16 kHz mono on `DICTATE_START`, streams PCM chunks to main over IPC as transferable `ArrayBuffer`s, accumulates in a main-side ring buffer until `DICTATE_STOP`, then hands the full buffer to `smart-whisper.transcribe()`. The transcript text is held in memory only, fed through the password-field guard (Win32 `GetForegroundWindow` + class-name heuristic), then routed to the clipboard-preserving paste path: save current clipboard → set clipboard text → `keyboard.type(Key.LeftControl, Key.V)` → restore previous clipboard after a brief delay. The transcript is NEVER persisted to disk, NEVER logged.

**Asset packaging.** electron-builder ships everything in `app.asar` by default, but three asset trees MUST be `asarUnpack`'d: (1) the MediaPipe wasm + .task model under `dist/renderer/mp/**` (WebAssembly streaming compile cannot reliably read from inside asar), (2) the `@nut-tree-fork/nut-js` native binding under `**/node_modules/@nut-tree-fork/**` (`.node` cannot be `dlopen`'d from asar), (3) the whisper model file (`smart-whisper` reads from disk path). Smoke-test the packaged .exe — dev mode hides asar issues entirely.

**Panic-release callsites (5 total).** `OSController` constructor → run `panicReleaseAll()` once at startup before any input is sent (cleans up state from prior crashes). `app.on('before-quit')` → synchronous panic release. `process.on('uncaughtException')` → panic release then re-throw. `process.on('SIGINT')` → panic release then exit(130). Watchdog `setInterval(500ms)` → if `heldModifiers.size > 0 && Date.now() - lastActivity > 2000` then panic release. Plus belt-and-braces release on every FSM transition (entering any state from `DICTATING`, `DRAGGING`, or `PAUSED`).

---

## Implementation Patterns

### Hand tracking with `@mediapipe/tasks-vision` (HandLandmarker)

**Vendor at build time** (Vite `viteStaticCopy` or webpack `CopyPlugin`):
- `node_modules/@mediapipe/tasks-vision/wasm/{vision_wasm_internal,vision_wasm_nosimd_internal}.{js,wasm}` → `dist/renderer/mp/wasm/`. **Both SIMD and nosimd pairs must ship** (FilesetResolver HEAD-checks both at runtime). Total ~22 MB on disk; ~11 MB SIMD pair is the one that runs.
- `hand_landmarker.task` (float16, ~7.46 MB, fetched once from `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task` and committed to repo) → `dist/renderer/mp/`.

**Critical packaging gotcha**: do NOT rename or content-hash the wasm files. `FilesetResolver` builds paths by string concatenation against fixed filenames. Exclude `dist/renderer/mp/` from any asset-hashing bundler step.

**Renderer init code:**
```ts
import { HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
const wasmDir = new URL('./mp/wasm', import.meta.url).href;
const fileset = await FilesetResolver.forVisionTasks(wasmDir);
const landmarker = await HandLandmarker.createFromOptions(fileset, {
  baseOptions: {
    modelAssetPath: new URL('./mp/hand_landmarker.task', import.meta.url).href,
    delegate: 'GPU',          // fall back to 'CPU' if createFromOptions rejects (locked-down WebGL)
  },
  runningMode: 'VIDEO',
  numHands: 2,                // we need both hands (R = cursor, L = PTT/safety)
  minHandDetectionConfidence: 0.5,
  minTrackingConfidence: 0.5,
});
// per-frame in render loop:
const result = landmarker.detectForVideo(videoEl, performance.now());
```

**electron-builder config:**
```json
"build": {
  "asar": true,
  "asarUnpack": [
    "dist/renderer/mp/**",
    "**/node_modules/@nut-tree-fork/**",
    "**/whisper-models/**"
  ]
}
```

**CSP** (renderer `<meta>`):
```html
<meta http-equiv="Content-Security-Policy"
      content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self';">
```
`'wasm-unsafe-eval'` (Chromium ≥97, all current Electron) is what WASM needs. Do NOT use `'unsafe-eval'` — it is strictly broader than required. `worker-src 'self' blob:` is a forward-compatibility hedge for future MediaPipe pipelines that may spin workers from blob URLs.

### One-Euro filter (inline ~30 lines)

**Starting parameters** for fingertip → screen cursor at 30 fps:
- `mincutoff = 1.0` (Hz)
- `beta = 0.007`
- `dcutoff = 1.0` (Hz)
- `freq` — recompute per sample from timestamps (do NOT hardcode 30; MediaPipe delivers 18–35 fps under real load)

**Coordinate space**: filter in **normalized [0,1] landmark space**, then scale to screen pixels. This keeps `beta` in a small portable range across screen resolutions. If you switch to pixel-space filtering, `beta` must drop by orders of magnitude — pick one and stay.

**Two filter instances** (one for X, one for Y; do NOT share state).

**Tuning recipe** (Casiez):
1. Set `beta=0`, `mincutoff=1.0`. Hold hand still — observe jitter. Lower `mincutoff` (0.5 → 0.3 → 0.1) until jitter is acceptable.
2. Move hand fast. Raise `beta` from 0 by factors of 10 until fast-motion lag disappears. Typical landing zone: `beta ∈ [0.001, 0.1]`.

Expose `mincutoff` and `beta` as user-tunable sliders in settings (P1, not blocking MVP).

**Hand-left-frame lifecycle:**
1. Hand absent for ≥2 frames → **freeze cursor at last filtered position** (don't move). Do NOT reset filter yet.
2. Hand absent for ≥500 ms → transition FSM to `IDLE`, which calls `filter.reset()` on entry.
3. Hand re-enters → filter starts fresh from new sample. Cursor jumps to new hand position (acceptable — user knowingly removed the hand).

The freeze-then-reset pattern avoids both the "ghost sweep" artifact (filter chasing old position) and the "twitchy jump every blink" artifact (resetting too aggressively).

### Gesture FSM with time-based holds

**Modes** (mutually exclusive): `IDLE | CURSOR | CLICKING | DRAGGING | DICTATING | PAUSED`.

**Hold thresholds** (milliseconds, not frame counts — frame rate varies):

| Transition | Hold | Rationale |
|---|---|---|
| `IDLE → CURSOR` (palm shown) | 200 ms | Fast acquire; low cost if false-positive |
| `CURSOR → CLICKING` (pinch start) | 100–150 ms | handsfree.js precedent ~250 ms; tighter for click latency |
| `CLICKING → DRAGGING` (pinch held + spatial threshold) | 300–400 ms | Distinguish tap from press-and-drag |
| `Any → PAUSED` (both hands open) | 500 ms (>1.5 s per user spec, use 1500 ms in HandControl) | Avoid accidental pause; user spec says >1.5 s |
| `Hand lost → IDLE` | 500 ms | Tolerate brief detection dropouts |
| `CURSOR → DICTATING` (left fist held) | 300–500 ms | Mode switches must feel intentional |

**Candidate-transition pattern** — never transition on a single frame's classifier output:
```ts
type StateName = 'IDLE'|'CURSOR'|'CLICKING'|'DRAGGING'|'DICTATING'|'PAUSED';
interface FSM {
  current: StateName;
  enteredAt: number;
  candidate: { to: StateName; since: number } | null;
}
function tick(fsm: FSM, gesture: GestureFrame, now: number) {
  const target = pickTargetState(fsm.current, gesture);
  if (target === fsm.current) { fsm.candidate = null; return; }
  if (fsm.candidate?.to !== target) { fsm.candidate = { to: target, since: now }; return; }
  if (now - fsm.candidate.since >= holdTimeFor(fsm.current, target)) {
    transition(fsm, target, now);
    fsm.candidate = null;
  }
}
```

**State entry/exit hooks own side effects**: filter reset on `IDLE` entry; cursor freeze on `IDLE`/`PAUSED`/`DICTATING` entry; modifier release on entry to any state from `DICTATING` or `DRAGGING`.

### Whisper PTT pipeline

End-to-end flow on left-fist hold:
1. Renderer detects sustained closed fist on left hand → emits `DICTATE_START` Intent → main FSM transitions to `DICTATING`.
2. Renderer starts `MediaRecorder` (or PCM via AudioWorklet) at 16 kHz mono → streams PCM chunks via `ipcRenderer.invoke('dictate:audio', chunk)` as transferable `ArrayBuffer`s. Main accumulates in a ring buffer.
3. Renderer detects fist release → emits `DICTATE_STOP` → main concatenates buffer, calls `smart-whisper.transcribe(pcmBuffer, { language: 'it' })`.
4. Main receives transcript text. **Password-field guard**: call Win32 `GetForegroundWindow` + `GetClassNameW` / `GetWindowTextW`; if class matches password-style heuristic (`Edit` with `ES_PASSWORD` style — read via `GetWindowLongPtr GWL_STYLE` and bitwise `& 0x0020`), refuse to inject and log refusal locally (no transcript logged).
5. **Clipboard-preserving paste**: read current `clipboard.readText()` → `clipboard.writeText(transcript)` → `keyboard.type(Key.LeftControl, Key.V)` → wait ~150 ms → `clipboard.writeText(saved)`. Transcript text exists only in stack frames during this sequence.
6. Transcript is NEVER persisted, NEVER logged, NEVER returned to renderer.

**Latency budget**: ~150–300 ms on `base` for a 5 s utterance on a modern i7; ~600 ms–1.2 s on `small`. Show a "transcribing…" HUD indicator during the gap. Both are within the ≤1.5 s p95 NFR.

**`smart-whisper` keeps the model resident** — no cold-load on each PTT release. This is why we picked it over `nodejs-whisper`. Confirm install on the actual Electron/Node version pinned; if it fails to build, fall back to `nodejs-whisper` and accept the per-call reload cost.

### Modifier safety with `@nut-tree-fork/nut-js`

**Default to `keyboard.type(...)` for atomic chords**:
```ts
await keyboard.type(Key.LeftControl, Key.C);                  // Ctrl+C
await keyboard.type(Key.LeftControl, Key.V);                  // Ctrl+V
await keyboard.type(Key.LeftAlt, Key.Tab);                    // Alt+Tab
await keyboard.type(Key.LeftAlt, Key.LeftShift, Key.Tab);     // Alt+Shift+Tab
await keyboard.type(Key.LeftControl, Key.Tab);                // Ctrl+Tab
```
`type()` is press+release in one atomic call — self-cleaning, eliminates ~80% of stuck-key risk. Use it for every one-shot shortcut.

**Reserve `pressKey`/`releaseKey` for genuinely held modifiers only** (not currently in HandControl's spec, but if added: always wrap in `try/finally` with `releaseKey` in the finally branch).

**`panicReleaseAll()` releases 8 modifier keys** unconditionally:
```ts
const ALL_MODIFIERS = [
  Key.LeftAlt, Key.RightAlt,
  Key.LeftControl, Key.RightControl,
  Key.LeftShift, Key.RightShift,
  Key.LeftSuper, Key.RightSuper,
];
async function panicReleaseAll() {
  for (const k of ALL_MODIFIERS) {
    try { await keyboard.releaseKey(k); } catch { /* no-op */ }
  }
}
```
Releasing a key that isn't pressed is a Windows `KEYEVENTF_KEYUP` no-op — safe. Missing a release is catastrophic (every click becomes Alt+click, desktop unusable).

**Five callsites** (matches Researcher C):
1. `OSController` constructor / startup sweep — before sending any input, clean up state from prior crashed run.
2. `app.on('before-quit')` — synchronous release before exit.
3. `process.on('uncaughtException')` — release then re-throw.
4. `process.on('SIGINT')` — release then `process.exit(130)`.
5. 2 s watchdog interval — if `heldModifiers.size > 0 && now - lastActivity > 2000`, force release. Plus FSM transition release (entry to any state from `DICTATING`, `DRAGGING`, or `PAUSED`).

**Throttle gesture-driven shortcuts to ≥100 ms apart** — Windows can drop chord events while the previous Alt+Tab switcher is still animating. The 500 ms cooldown on `SHORTCUT` Intents already enforces this with margin.

**UIPI/elevation limitation**: an unelevated Electron app cannot inject input into elevated foreground windows (admin PowerShell, Task Manager). Document this clearly. Do NOT add an admin manifest just to "fix" it — that's a much bigger security conversation.

**Asar exclusion**: `@nut-tree-fork/nut-js` ships a `.node` native binding that cannot be `dlopen`'d from inside asar. `asarUnpack: ["**/node_modules/@nut-tree-fork/**"]` is mandatory.

---

## Security & Compliance Requirements

The 12 mandatory requirements from Stage 3 security assessment, with research-grounded additions:

1. **Electron hardening**: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`. CSP set via `<meta>` AND main-process `webRequest.onHeadersReceived` for defense in depth.
2. **CSP exact policy**: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self';`. `connect-src 'self'` enforces the zero-network rule.
3. **Preload + contextBridge only** — typed `window.handcontrol` surface; no raw `ipcRenderer` exposed; no `nodeIntegration`.
4. **IPC zod validation at every Intent** — main process never trusts renderer payload shape; coords clamped to screen bounds; `kind` enums strictly enumerated.
5. **Transcripts NEVER persisted** (CRITICAL — passwords risk). No log files, no telemetry, no debug dumps. Confirm `smart-whisper` does not write debug output.
6. **Dictation password-field guard**: Win32 `GetForegroundWindow` → `GetClassNameW` + `GetWindowLongPtrW(GWL_STYLE) & ES_PASSWORD (0x0020)`. Refuse to inject if matched. Heuristic-grade only; document that browser password fields can't be reliably detected via Win32.
7. **Camera/mic indicators in tray** — when CURSOR active, tray icon shows camera-on dot; when DICTATING, mic-on dot. PAUSED clears both.
8. **Modifier watchdog** + 5-callsite panic release (see Implementation Patterns above).
9. **Whisper model SHA-256 verification on load** — pin the expected hash for ggml `base` and `small` files; refuse to load if mismatched (defense against tampering with the on-disk model).
10. **MediaPipe vendored locally** — wasm + .task committed to repo (or downloaded once during first install with hash-pinned URL). Zero CDN at runtime. CSP `connect-src 'self'` enforces this.
11. **`npm audit` gate** in CI / pre-package script — block `high` or `critical` advisories.
12. **Settings unencrypted** (`electron-store` JSON) — documented limitation; nothing sensitive stored. Only stored fields: gesture sensitivity sliders, model choice (`base`/`small`), `mincutoff`/`beta` filter params, paused-by-default flag. No transcripts, no audio, no telemetry tokens.
13. **Code-signing** — P1 for distribution, P3 for personal daily-driver use. Without it the .exe will trigger SmartScreen warnings on download.

**Asset packaging security implications**: `asarUnpack` exposes the wasm/`.node`/.task files as plain readable files in `app.asar.unpacked/`. This is OK — they are not secrets. Just be aware that any "tamper-resistance" claim about packaged assets is theatre.

---

## Reference Implementations

- **HandConnect** (neon aesthetic source): https://github.com/Axshatt/HandConnect — Canvas 2D + Web Audio neon overlay aesthetic. **Caveat**: uses LEGACY `@mediapipe/hands` API; landmark output structure differs slightly from the new Tasks Vision API. Adapt the rendering callbacks, do not copy verbatim.
- **handsfree.js**: https://handsfreejs.netlify.app/ — pinch state machine reference, ~250 ms transition debounce, per-finger event model. Closest analog to HandControl's gesture FSM.
- **Project Gameface** (Google) — gesture confidence + hold-time gating pattern for accessibility-grade gesture control. Defaults not publicly documented; use as architectural reference.
- **TalonVoice** — voice + eye tracking FSM with stack-based contexts. Out of scope for HandControl's flat enum FSM but useful if mode complexity grows.
- **DEV.to "Gesture Control with ElectronJS, MediaPipe and Nut.js"** by anuragdeore — only public Electron + MediaPipe + nut-js walkthrough found. **Treat as proof of feasibility, NOT as production template** — uses CDN loading and has no try/finally on modifier presses.
- **Casiez OneEuroFilter reference**: https://gery.casiez.net/1euro/ — author's tuning recipe.
- **MediaPipe one_euro_filter.cc**: https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/util/filtering/one_euro_filter.cc — Google's canonical C++ port; confirms the filter is the right choice.
- **Tollander de Balsch — Noise Filtering Using 1€ Filter**: https://jaantollander.com/post/noise-filtering-using-one-euro-filter/ — clearest tutorial with copy-paste code.

---

## Per-Agent Guidance

### → For Architect
- Lock the Intent enum and zod schemas FIRST — every other module depends on the contract. Treat any change to it as a schema-version bump.
- Single-state FSM in main process; renderer FSM is advisory (drives HUD/overlay only) and must not be trusted by main.
- Audio capture path is **renderer-side**, not main-side. This relaxes the original CLAUDE.md "main owns mic exclusively" rule. Document explicitly: renderer captures PCM (sandboxed, no network), main holds exclusive transcription rights.
- The `OSController` is the only module that imports `@nut-tree-fork/nut-js`. Enforce via lint rule if possible.
- Cooldown table belongs in main FSM reducer, not in the renderer IntentEmitter (defense in depth — both can debounce).
- Filter coordinate space decision is load-bearing — pick normalized [0,1] and document in the architecture doc so frontend-dev doesn't accidentally tune in pixel space.

### → For Backend Dev
- Install `smart-whisper` first; if it fails on Windows toolchain, fall back to `nodejs-whisper` (note the per-call model reload cost — may push p95 latency above 1.5 s).
- **Day-1 verification task**: A/B test `base` vs `small` on a real 5–10 s Italian sample. Lock default model based on actual WER, not community consensus.
- Implement `panicReleaseAll()` BEFORE wiring any `keyboard.pressKey` / `keyboard.type` calls. Test the startup sweep first (kill process mid-`pressKey`, restart, verify no stuck modifier).
- `keyboard.type(...)` for ALL atomic chords (Ctrl+C, Ctrl+V, Alt+Tab, Alt+Shift+Tab, Ctrl+Tab). No `pressKey`/`releaseKey` for these.
- Clipboard-preserving paste: save → set → Ctrl+V → 150 ms wait → restore. Use `electron.clipboard`.
- Password-field guard via `ffi-napi` or `win32-api` to call `GetForegroundWindow` + `GetClassNameW` + `GetWindowLongPtrW`. Heuristic only — log refusals locally to dev console (not to disk in prod).
- 2 s watchdog `setInterval(500)`; condition `heldModifiers.size > 0 && now - lastActivity > 2000`.
- Whisper model SHA-256 check: read file → compute hash → compare to pinned constant → refuse load on mismatch.

### → For Frontend Dev
- HandLandmarker init code is in Implementation Patterns above — copy verbatim, adjust paths to match Vite/webpack output structure.
- Inline OneEuroFilter (~30 lines) — see Researcher D's reference implementation. Two instances (X, Y), do not share state.
- HandConnect rendering uses LEGACY MediaPipe — landmark output is `results.multiHandLandmarks[h][i].{x,y,z}`; new Tasks Vision API is `result.landmarks[h][i].{x,y,z}` (different shape, same coordinate convention). Adapt the canvas-draw callbacks; reuse the neon palette and Web Audio click sounds wholesale.
- HUD overlay shows: current FSM state, hand presence indicators (L/R), filter params (when settings open), tray-mirrored camera/mic dots. Static cheatsheet panel toggleable with a hotkey.
- Filter timestamps from `performance.now()` — feed to `OneEuroFilter.filter(value, timestamp)` so `freq` recomputes per sample. Do not assume 30 fps.
- Render loop: `requestVideoFrameCallback` if available (more accurate than `requestAnimationFrame` for video sources), fall back to `rAF`.
- Show a "transcribing…" indicator the moment `DICTATE_STOP` Intent fires — main may take 150 ms ( `base`) to 1.2 s (`small`) before paste.

### → For QA Tester
- **Stuck-modifier kill switch test** (CRITICAL): kill the Electron process while a synthesized Alt is held → verify next process startup releases it via the startup sweep. Also kill mid-DRAGGING → verify mouse button is released (separate concern from modifiers; nut-js mouse held state).
- **Hand-leaves-frame matrix**: leave during CURSOR / CLICKING / DRAGGING / DICTATING / PAUSED; for each, verify expected behavior (cursor freeze, drag end, dictate cancel-or-finish, pause hold).
- **Both-hands-open during DICTATING** edge case: which wins, pause toggle or continued dictation? Confirm with PRD; test the chosen path.
- **Italian dictation sample test**: ship a known-good 30 s Italian audio sample, transcribe with `base` and `small`, compare WER manually. This is the day-1 verification task.
- **CSP smoke test**: open DevTools, no `'unsafe-eval'` warning, no blocked WASM compilation, MediaPipe loads and runs.
- **Packaged .exe smoke test**: portable .exe on a fresh Windows 11 box; verify wasm loads, model loads, nut-js native binding loads (asarUnpack working). Dev mode hides ALL of these failures.
- **2 s watchdog timing test**: synthesize a held modifier, idle for 2.5 s with no activity → verify panic release fires.
- **Elevation limitation test**: open elevated PowerShell as foreground; gesture Alt+Tab — confirm it does NOT switch (UIPI block) and does not crash.
- **Camera/mic permission denied path**: deny on first-run prompt — verify graceful failure, no crash, clear HUD message.

### → For Security Agent
- Re-verify the 12 requirements list during PRD review.
- Specifically audit: every IPC handler has zod validation, no transcript hits any logger or filesystem, model SHA-256 check is present and tested with a corrupted model, password-field guard is wired into the dictation path before paste.
- CSP must be present in BOTH the `<meta>` tag AND a `webRequest.onHeadersReceived` handler — defense in depth (renderer can be tricked into ignoring meta in some edge cases).
- `npm audit` clean run is a release gate, not a "we'll fix it later" item.
- Code-signing: P1 for distribution timeline; not blocking personal daily-driver use.
- Document the renderer-side audio capture as an explicit boundary change from the original CLAUDE.md spec — security still holds (renderer is sandboxed, CSP `connect-src 'self'` blocks exfil), but the change should be in the threat model.

---

## Open Risks

- **Italian WER `base` vs `small` not directly measured.** Community consensus says `small` is materially better for Italian than English's `base→small` jump suggests, but no published Italian-specific FLEURS/Common Voice number was retrievable in this research round. **Day-1 dogfood verification task** for backend-dev: A/B both models on a real 30 s Italian sample, lock default. Risk if skipped: ship with `base` and discover transcripts are unusable for Italian after day-2 deadline.
- **Whisper model size impacts portable .exe.** `base` adds ~140 MB; `small` adds ~466 MB. Decision: **ship `base` as default in MVP**, expose `small` as a one-click upgrade in settings (downloaded post-install with SHA-256 check). Revisit if day-1 WER test shows `base` is unusable in Italian — in which case ship `small` and accept the larger installer.
- **Renderer-side MediaRecorder relaxes the original "main owns mic exclusively" rule.** Security still holds because (a) PCM crosses IPC as opaque ArrayBuffer, (b) renderer is sandboxed with `nodeIntegration: false`, (c) CSP `connect-src 'self'` blocks any exfil attempt. **But document this boundary change explicitly** in the architecture doc and threat model. Original rule was over-conservative.
- **`@mediapipe/tasks-vision` is the new API; HandConnect uses LEGACY `@mediapipe/hands`.** Landmark output structure differs (`results.multiHandLandmarks[h][i]` vs `result.landmarks[h][i]`) and lifecycle/init differs (`Hands` constructor + `setOptions`/`onResults` vs `HandLandmarker.createFromOptions` + `detectForVideo`). **Adapt** the HandConnect rendering code; don't copy verbatim. Frontend-dev should budget ~30 min to translate the rendering callbacks.
- **`smart-whisper` last npm publish ~12 months old.** Stable but unverified against the exact pinned Electron/Node version. If it fails to install, fall back to `nodejs-whisper` and accept ~300 ms additional latency per PTT (model reload).
- **MediaPipe issue #5961** (stable wasm bundling API) is open. If Google ships a first-class `import { wasmFileset } from '@mediapipe/tasks-vision/fileset'` API in a future minor release, switch to it — it removes the manual copy step. Re-check on every minor version bump.
- **WebGL2 GPU delegate may be blocklisted on locked-down corporate Windows boxes.** Have a CPU fallback wired (`createFromOptions` rejection → retry with `delegate: 'CPU'`). MVP user (single-monitor personal i7) is unlikely to hit this, but worth ~5 lines of try/catch.
- **2-day MVP budget remains tight.** STT integration is the single largest risk — if `smart-whisper` install fails on Windows on day 1, the fallback (`nodejs-whisper` shell-out + per-call model reload) is functional but worse UX. Critical-path order: shell → camera capture → MediaPipe landmarks → OneEuroFilter → cursor movement (nut-js mouse). Voice/dictation is the most cuttable item if time pressure becomes acute — leave it as the last branch on the critical path.

---

## All Sources

### Whisper / STT
- https://www.npmjs.com/package/nodejs-whisper
- https://github.com/ChetanXpro/nodejs-whisper
- https://www.npmjs.com/package/smart-whisper
- https://github.com/JacobLinCool/smart-whisper
- https://www.npmjs.com/package/whisper-node
- https://openbenchmarking.org/performance/test/pts/whisper-cpp/bba40be5b54aebfa2f7be27b6d5384dadef5d6d0
- https://github.com/ggml-org/whisper.cpp/issues/89
- https://medium.com/@dzianisv/new-to-ai-whisper-cpp-benchmarking-on-my-hardware-3fdf1c967516
- https://openwhispr.com/blog/whisper-model-sizes-explained
- https://www.speechly.com/blog/analyzing-open-ais-whisper-asr-models-word-error-rates-across-languages
- https://novascribe.ai/how-accurate-is-whisper
- https://www.getvoibe.com/resources/best-local-whisper-model-superwhisper/
- https://github.com/openai/whisper/blob/main/README.md
- https://www.electronjs.org/docs/latest/tutorial/ipc
- https://stronglytyped.uk/articles/recording-system-audio-electron-macos-approaches
- https://www.npmjs.com/package/node-microphone
- https://www.npmjs.com/package/node-audiorecorder
- https://www.npmjs.com/package/mic

### MediaPipe / vendoring
- https://www.npmjs.com/package/@mediapipe/tasks-vision
- https://registry.npmjs.org/@mediapipe/tasks-vision
- https://registry.npmjs.org/@mediapipe/hands
- https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker/web_js
- https://ai.google.dev/edge/api/mediapipe/js/tasks-text.filesetresolver
- https://github.com/google-ai-edge/mediapipe/issues/5961
- https://github.com/google-ai-edge/mediapipe/issues/5647
- https://github.com/google/mediapipe/issues/4827
- https://github.com/google-ai-edge/mediapipe/issues/5194
- https://dev.to/anuragdeore/gesture-control-with-electronjs-mediapipe-and-nutjs-creative-coding-fun-4m9b
- https://medium.com/@kiyo07/integrating-mediapipe-tasks-vision-for-hand-landmark-detection-in-react-a2cfb9d543c7
- https://mediapipe.readthedocs.io/en/latest/solutions/hands.html
- https://github.com/WebAssembly/content-security-policy/blob/main/proposals/CSP.md
- https://content-security-policy.com/examples/electron/
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src

### nut-js / modifier safety
- https://nutjs.dev/docs/keyboard
- https://nutjs.dev/docs/apidoc/keyboard
- https://nut-tree.github.io/apidoc/classes/_nut_tree_nut_js.KeyboardClass.html
- https://www.npmjs.com/package/@nut-tree-fork/nut-js
- https://github.com/nut-tree/nut.js/issues/264
- https://github.com/nut-tree/nut.js/issues/157
- https://github.com/nut-tree/nut.js/issues/188
- https://github.com/nut-tree/nut.js/issues/273
- https://github.com/nut-tree/nut.js/issues/525
- https://github.com/nut-tree/nut.js/issues/349
- https://github.com/nut-tree/nut.js/issues/397
- https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput
- https://www.autohotkey.com/boards/viewtopic.php?t=81667&p=356193
- https://www.autohotkey.com/boards/viewtopic.php?t=92740
- https://www.codestudy.net/blog/autohotkey-causing-control-key-to-get-stuck/
- https://nutjs.dev/examples/electron-testing

### One-Euro filter / FSM
- https://gery.casiez.net/1euro/
- https://jaantollander.com/post/noise-filtering-using-one-euro-filter/
- https://github.com/casiez/OneEuroFilter
- https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/util/filtering/one_euro_filter.cc
- https://www.npmjs.com/package/1eurofilter
- https://github.com/webarkit/OneEuroFilter-ts
- https://www.npmjs.com/package/@david18284/one-euro-filter
- https://github.com/dli7319/one-euro-filter-js
- https://handsfreejs.netlify.app/
- https://handsfreejs.netlify.app/ref/model/hands.html
- https://www.stackbuilders.com/insights/how-to-build-a-virtual-camera-with-hand-gesture-detection-in-javascript/
- https://support.apple.com/guide/accessibility-mac/control-the-pointer-using-dwell-mchl437b47b0/mac
- https://support.microsoft.com/en-us/windows/eye-control-basics-in-windows-97d68837-b993-8462-1f9d-3c957117b1cf
- https://learn.microsoft.com/en-us/windows/mixed-reality/design/gaze-and-dwell-eyes
- https://dl.acm.org/doi/10.1145/3448018.3457998
- https://github.com/Mo-Abdalkader/Neural-Hand
- https://github.com/whitehatboy005/Virtual-Mouse

### Project reference / aesthetic
- https://github.com/Axshatt/HandConnect
