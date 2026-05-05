# Decision Log

## DEC-001: Electron + TypeScript + hybrid renderer/main split
**Date:** 2026-05-04
**Made by:** architect (locked into PRD §6, §8)
**Decision:** Build HandControl as an Electron app written in TypeScript. Split work between renderer (camera, MediaPipe, gesture classification, OneEuro filter, audio capture) and main (FSM reducer, OSController, STT, settings, watchdog).
**Reasoning:** A portable .exe + browser-based MediaPipe (WASM/GPU) + Node-based OS control (`nut-js`) coexist cleanly inside one Electron process. No alternative single-binary stack on Windows offers all three without a custom shell.
**Alternatives rejected:** Pure-Node CLI (no GPU MediaPipe path); Tauri (Rust nut-js equivalent immature in 2026); WPF/.NET (no MediaPipe ecosystem). All would have cost more than the 2-day MVP allows.
**Revisit if:** macOS/Linux support is added or MediaPipe ships a usable Node-native build.
---

## DEC-002: `@mediapipe/tasks-vision` HandLandmarker (NEW Tasks API) over legacy `@mediapipe/hands`
**Date:** 2026-05-04
**Made by:** researcher B (locked by PRD §6, FR-T-02)
**Decision:** Use `@mediapipe/tasks-vision` HandLandmarker on the renderer. Reject legacy `@mediapipe/hands` outright.
**Reasoning:** Legacy `@mediapipe/hands` has had no release since Feb 2023 (frozen at `0.4.1675469240`). `@mediapipe/tasks-vision` is on `0.10.35` (April 2026), 2.87M weekly downloads vs 19.7K, and is the only one Google still ships fixes for. The Tasks API is also Promise/TS-friendly with a cleaner GPU/CPU delegate selection.
**Alternatives rejected:** Legacy `@mediapipe/hands` (abandoned), tfjs-models hand-pose-detection (slower, less accurate landmarks).
**Revisit if:** A regression appears in tasks-vision and Google revives the legacy package — currently impossible.
---

## DEC-003: `smart-whisper` over `nodejs-whisper`
**Date:** 2026-05-04
**Made by:** researcher A (locked by PRD §6, FR-S-01)
**Decision:** Use `smart-whisper` (native N-API) as primary STT wrapper. Keep `nodejs-whisper` (CLI shell-out) as a documented fallback.
**Reasoning:** Persistent in-memory model is critical for PTT latency — `nodejs-whisper` reloads the model on every call (~300 ms penalty). `smart-whisper` keeps the model resident and supports parallel inference. `nodejs-whisper` is more actively maintained but its design is wrong for our hot-path.
**Alternatives rejected:** `whisper-node` (unmaintained ~2 years); cloud STT (violates offline MUST); browser Web Speech API (online-only on Windows).
**Revisit if:** `smart-whisper` fails to build/install on the pinned Electron/Node version — then fall back to `nodejs-whisper` and accept the ~300 ms hit.
---

## DEC-004: Multilingual `base` model default; `small` post-install upgrade
**Date:** 2026-05-04
**Made by:** prd-writer (locked by PRD §4.4 + US-16)
**Decision:** Ship the multilingual ggml `base` model (~140 MB) bundled in the .exe. Expose an in-app settings option to download `small` (~466 MB) post-install with SHA-256 verification.
**Reasoning:** Italian + English required (DEC-012). `base` keeps installer size manageable (~200 MB total .exe). `small` materially improves Italian WER but tripling installer size for an MVP is wasteful when the user can opt-in.
**Alternatives rejected:** `tiny` (Italian WER too poor); `medium`/`large` (size + CPU latency unacceptable for PTT); English-only `base.en` (DEC-012 forbids).
**Revisit if:** Day-1 Italian WER A/B (NFR-V-11) shows `base` is unusable — flip default to `small` and grow installer.
---

## DEC-005: Renderer-side audio capture; main-process whisper inference
**Date:** 2026-05-04
**Made by:** prd-writer (relaxes earlier "main owns mic" rule from Stage-3 security)
**Decision:** Renderer uses `MediaRecorder`/`AudioWorklet` to capture mic audio. Renderer ships PCM ArrayBuffer chunks to main via `DICTATE_AUDIO_CHUNK` IPC. Main runs whisper.
**Reasoning:** Avoids native audio capture in main process (would need naudiodon or sox shell-out — both add complexity and Windows install pain). The renderer is sandboxed and has NO network access (CSP blocks all outbound), so PCM never leaks. Boundary trade-off: renderer holds raw audio briefly in memory. Documented and accepted.
**Alternatives rejected:** Main-process naudiodon (native build pain); sox CLI (extra binary, latency); shipping audio file path to main (forces disk persistence — violates DEC-016).
**Revisit if:** A renderer-side leak is discovered or CSP is relaxed.
---

## DEC-006: Inline OneEuroFilter (~30 lines), no npm dependency
**Date:** 2026-05-04
**Made by:** researcher D (locked by PRD §6, FR-C-02)
**Decision:** Inline a ~30-line TypeScript implementation of the One-Euro filter with `mincutoff=1.0`, `beta=0.007`, `dcutoff=1.0`. Two filter instances (X and Y) with independent state.
**Reasoning:** Existing npm packages (`1eurofilter`, `@webarkit/oneeurofilter-ts`, `@david18284/one-euro-filter`) are all unmaintained thin ports of the same ~30-line algorithm. Adding a dep for 30 LOC is supply-chain debt without benefit. The algorithm is stable (Casiez 2012, no churn).
**Alternatives rejected:** All three npm packages above; Kalman filter (overkill, requires tuning matrices); EMA (visible lag).
**Revisit if:** A maintained, audited npm package emerges. Unlikely.
---

## DEC-007: 5-callsite `panicReleaseAll()` discipline for 8 modifier keys
**Date:** 2026-05-04
**Made by:** security + researcher C (locked by PRD FR-P-05, §11.10)
**Decision:** A single `panicReleaseAll()` function explicitly releases all 8 modifier keys (LeftCtrl, RightCtrl, LeftShift, RightShift, LeftAlt, RightAlt, LeftSuper, RightSuper). It MUST be called from exactly 5 callsites: (1) FSM transition into PAUSED, (2) Escape key panic exit, (3) renderer crash watchdog, (4) main process `before-quit`, (5) STT-pipeline error fallback.
**Reasoning:** A stuck modifier on the user's daily-driver Windows box renders the OS unusable — the user must reboot. Defense in depth: nut-js has NO built-in "release all" API; Windows does NOT auto-clean synthesized modifiers on process crash; even closed bug #264 reminds us the layer ships bugs. Five explicit callsites is the cheap insurance.
**Alternatives rejected:** Trust nut-js auto-release (it doesn't exist); rely on Windows crash cleanup (it doesn't happen); use only `keyboard.type()` for shortcuts (correct for atomic shortcuts but FSM still presses/releases for drag).
**Revisit if:** Never. This is a permanent safety floor.
---

## DEC-008: Time-based FSM holds (milliseconds), not frame-counter-based
**Date:** 2026-05-04
**Made by:** researcher D (locked by PRD §7.4)
**Decision:** All FSM hold thresholds and cooldowns are in milliseconds, measured from `performance.now()`. Examples: pinch-hold-to-drag=300 ms, fist-hold-to-dictate=250 ms, both-palms-pause=1500 ms, click cooldown=300 ms, shortcut cooldown=500 ms.
**Reasoning:** Framerate varies (28–35 fps under load). Frame-counter holds drift visibly. handsfree.js and Project Gameface both use time-based gating for the same reason.
**Alternatives rejected:** Frame counts (drift); fixed sample-count (drift); adaptive frame-to-time conversion (extra complexity, no benefit over direct ms).
**Revisit if:** Never.
---

## DEC-009: 2-day MVP "Option B" sprint scope
**Date:** 2026-05-04
**Made by:** user (Discovery answer)
**Decision:** MVP is a 2-day sprint producing a personal daily-driver. Whisper STT may ship fragile (single fallback path acceptable). Phase 2 hardens packaging, error recovery, and adds the small-model upgrade UI.
**Reasoning:** User explicitly chose A+C and accepted "STT may be fragile day 1" trade-off. Locking scope tight prevents the project from sprawling out of the user's available time.
**Alternatives rejected:** 5-day extended MVP (Option A — user rejected); minimum-viable-cursor-only (Option C — user wanted dictation in MVP).
**Revisit if:** Day-2 demo reveals a foundational issue requiring scope cut.
---

## DEC-010: Single monitor only (MVP)
**Date:** 2026-05-04
**Made by:** user (Discovery answer)
**Decision:** Cursor coordinates clamped to primary display bounds. Multi-monitor explicitly deferred to phase 2+ (likely never).
**Reasoning:** User confirmed single-monitor workstation. Multi-monitor introduces coordinate mapping, display-DPI, and active-monitor-tracking complexity that doesn't fit a 2-day sprint.
**Alternatives rejected:** Cursor-on-active-monitor heuristic (complex); virtual-display unification (DPI-scaling pain).
**Revisit if:** User adds a second monitor and asks for it explicitly.
---

## DEC-011: NO virtual on-screen keyboard in MVP
**Date:** 2026-05-04
**Made by:** user (Discovery answer)
**Decision:** No virtual keyboard. Voice dictation (whisper) replaces all text input that gestures can't trivially produce.
**Reasoning:** Building an accurate gaze/gesture keyboard is a separate multi-week project. Voice is the user's preferred text input modality and is already required for Italian.
**Alternatives rejected:** Pinch-typing on a virtual grid; Dasher-style probabilistic keyboard.
**Revisit if:** Voice dictation proves unworkable (which would also be a v1 failure, not an "add keyboard" trigger).
---

## DEC-012: Italian + English (multilingual model, auto language detection)
**Date:** 2026-05-04
**Made by:** user (Discovery answer)
**Decision:** Use the multilingual whisper model. Italian and English both supported with auto language detection. No language toggle in UI.
**Reasoning:** User dictates in both languages. Multilingual `base` handles auto-detect well enough that a manual toggle is unnecessary friction.
**Alternatives rejected:** English-only `base.en` (rejected — Italian required); manual language switch in tray (rejected — adds friction).
**Revisit if:** Auto-detection misclassifies frequently — add a manual override in settings.
---

## DEC-013: Right-handed user assumption (Right=cursor/click, Left=PTT/safety)
**Date:** 2026-05-04
**Made by:** user (Discovery answer)
**Decision:** Right hand drives cursor and clicks; left hand handles PTT (fist-hold), pause (both palms), and shortcuts (swipes). No left/right mapping toggle in MVP.
**Reasoning:** User is right-handed. Hardcoding the mapping eliminates a settings surface and prevents accidental swap.
**Alternatives rejected:** User-configurable handedness (deferred to phase 2).
**Revisit if:** A second user (left-handed) is ever supported.
---

## DEC-014: Hybrid lifecycle (foreground + tray); tracking auto-pauses on minimize
**Date:** 2026-05-04
**Made by:** user (Discovery answer)
**Decision:** App runs as both a foreground window (with HUD) and a tray icon. Tracking auto-pauses when the window is minimized UNLESS `backgroundMode=true` (default false). User can opt in to background tracking.
**Reasoning:** Default-pause-on-minimize prevents accidental input injection while the user is working keyboard-mode. Opt-in background mode supports the user's "leave it running while I read" workflow.
**Alternatives rejected:** Always-on tracking (privacy/safety risk); foreground-only no-tray (loses indicator).
**Revisit if:** User finds the auto-pause friction unacceptable.
---

## DEC-015: Onboarding minimum — static cheatsheet HUD only
**Date:** 2026-05-04
**Made by:** user (Discovery answer)
**Decision:** First-run shows a static cheatsheet HUD mapping gestures to actions. No calibration wizard, no interactive tutorial.
**Reasoning:** User is also the developer; reads the gesture map once. A wizard is build-time the user did not authorize.
**Alternatives rejected:** Interactive gesture trainer (multi-day build); video tutorial (overhead with no benefit).
**Revisit if:** A second/non-developer user is supported.
---

## DEC-016: Transcripts NEVER persisted, NEVER logged, NEVER echoed in IPC beyond success/error
**Date:** 2026-05-04
**Made by:** security + user (mandatory MUST)
**Decision:** Transcribed text and PCM audio are held in memory only, pasted via `nut-js` keyboard `type()`, then immediately released for GC. No disk write. No log line. IPC `DICTATE_*` events return `{success: boolean, error?: string}` only — never the transcript.
**Reasoning:** Privacy MUST. Even console.log of a transcript would persist to crash dumps. Even an IPC echo would expose dictation to renderer-side compromise. This is a non-negotiable security posture.
**Alternatives rejected:** Optional transcript history (settings flag) — even opt-in violates the user's stated posture; debug log of transcripts in dev mode (rejected — dev mode is also production for a daily driver).
**Revisit if:** Never.
---

## DEC-017: zod runtime validation at every IPC handler; renderer treated as untrusted
**Date:** 2026-05-04
**Made by:** architect + security (locked PRD §11.8)
**Decision:** Every `ipcMain.handle` call validates its incoming payload against a zod schema. Numeric ranges enforced (x, y in [0,1]). Enums strictly checked. Validation failure → log + drop, no actuation.
**Reasoning:** Renderer is sandboxed but a Chromium RCE would bypass that. Defense in depth: even if the renderer is compromised, the main process refuses out-of-spec Intents.
**Alternatives rejected:** TypeScript-only validation (compile-time only, no runtime safety); ad-hoc validation per handler (drift over time).
**Revisit if:** Never. zod is the standard.
---

## DEC-018: electron-builder portable Win-x64 with asarUnpack for native + assets
**Date:** 2026-05-04
**Made by:** devops + researcher B (locked PRD §6)
**Decision:** Package as a portable Win-x64 .exe via electron-builder. `asarUnpack` globs cover: `**/node_modules/@nut-tree-fork/**`, `**/node_modules/smart-whisper/**`, `dist/renderer/mp/**` (MediaPipe wasm + .task), `**/whisper-models/**` (ggml model).
**Reasoning:** Native `.node` bindings and WASM streaming-compile cannot read from inside `app.asar`. asarUnpack puts them on disk under `resources/app.asar.unpacked/`. Portable target avoids installer / SmartScreen friction for a personal app.
**Alternatives rejected:** NSIS installer (extra friction, no benefit); MSIX (requires code signing); fully unpacked (no asar — slower startup, no integrity).
**Revisit if:** Code signing is added (then NSIS or MSIX) or distribution scope expands.
---

## DEC-019: Hard cap STTService audio buffer at 60 s of 16 kHz Int16 mono
**Date:** 2026-05-04
**Made by:** backend-dev (resolving SECURITY_AUDIT MEDIUM-2)
**Decision:** `STTService.pushChunk` enforces a hard cap of `MAX_SAMPLES = 16000 * 60 = 960_000` Int16 samples (~1.92 MB resident) on the in-flight audio buffer. On overflow: drop the chunk, set `active = false`, clear buffer + counter, emit `cb.onResult({success:false, error:'audio_too_long'})` exactly once, log the size-only event. New `STTErrorCode` value `'audio_too_long'` added to the union.
**Reasoning:** Pre-fix, `pushChunk` appended Int16 PCM into `chunks: Int16Array[]` with no upper bound while `active === true`. A buggy/wedged renderer or compromised Chromium could spam `dictateAudioChunk` until the main process OOM'd — possibly without firing panic release. 60 s comfortably exceeds the worst legitimate utterance (typical PTT is 1-15 s); anything longer is a stuck DICTATING state. Logging the size-only (never contents) preserves MUST-S-04 / MUST-S-05.
**Alternatives rejected:** (a) lower cap (30 s) — risks cutting off legitimate long utterances during dictation of paragraphs; (b) ring buffer that drops oldest samples — semantically wrong for STT (the user expects what they said, not the tail); (c) no cap with `process.memoryUsage()` watcher — racier, harder to test, fixes the symptom not the cause.
**Revisit if:** Real users dictate >60 s utterances and the `audio_too_long` toast fires on legitimate input. Bump to 120 s if observed; the byte cost is still <4 MB.
---

## DEC-021: Cursor mirroring (Feature 1) — visual flip on display layer + X-invert in IntentEmitter, NOT on MediaPipe input
**Date:** 2026-05-04
**Made by:** user + project-manager (locked into TASK_PLAN_v2 AREA v2-2)
**Decision:** OverlayRenderer applies `ctx.scale(-1,1)` to the camera-bound visible layer ONLY (Zoom-style preview). MediaPipe still receives the unmirrored video so right-hand=cursor handedness convention holds. IntentEmitter computes `xMapped = 1 - x_filtered` AFTER OneEuroFilter, before emitting MOVE_CURSOR. Skeleton/pinch-ring/scissors-arrow draws also mirror landmark x at draw time (`xDraw = 1 - x`). HUD chrome (cheatsheet, toasts, FSM label) is drawn UNFLIPPED inside save/restore.
**Reasoning:** Mirroring at the input layer would silently flip handedness detection and break PRD's right-hand=cursor convention (DEC-013). Mirroring at the visible layer + axis-inverting cursor mapping gives the user the natural Zoom-mirror experience without disturbing landmark semantics.
**Alternatives rejected:** Mirroring the input video element (breaks handedness); mirroring after IntentEmitter (breaks OneEuroFilter smoothing assumptions about landmark space).
**Revisit if:** Never; this is the conventional fix.
---

## DEC-022: Calibration wizard (Feature 2) — first-launch only, manually re-triggerable, single global profile, 5 steps ~60 s
**Date:** 2026-05-04
**Made by:** user + project-manager (locked into TASK_PLAN_v2 AREA v2-3)
**Decision:** 5-step wizard (HAND_RANGE → PINCH_THRESHOLD → OPEN_PALM → DOMINANT_HAND → OPTIMAL_DISTANCE) runs ONLY on first launch (`settings.calibrationCompleted === false`). Persists in `Settings.calibration`. Re-triggerable via Settings F2 → "Ricalibra mani". Modal fullscreen neon UI rendered onto OverlayRenderer's existing Canvas 2D layer (NO separate Electron window). Single global calibration — no per-user profiles. If skipped, app uses hardcoded defaults; persistent banner stays visible top-center until completion. NO webcam-change auto-detect (manual re-trigger only).
**Reasoning:** Wizard is a one-time onboarding cost. Reusing the existing Canvas avoids a second BrowserWindow's webPreferences/CSP/IPC duplication. Single global profile fits the daily-driver single-user model (DEC-009/013). Auto-detect on webcam change adds detection complexity without clear benefit when manual re-trigger is one click.
**Alternatives rejected:** Multi-user profiles (deferred to Fase 2); auto-recalibration (deferred); separate calibration window (unnecessary surface area).
**Revisit if:** Multi-user support is added.
---

## DEC-023: Background mode (Feature 3) — opt-in toggle (default OFF), confirm-dialog on first enable, ghost overlay always-on-top click-through window
**Date:** 2026-05-04
**Made by:** user + project-manager (locked into TASK_PLAN_v2 AREA v2-4)
**Decision:** `settings.backgroundMode` defaults FALSE (preserves v1 PAUSE_TOGGLE-on-minimize behavior, DEC-014). When TRUE, minimize keeps tracking alive; AppShell emits `lifecycle:background-mode-entered` and the Ghost Overlay window appears. Ghost Overlay is a separate transparent always-on-top BrowserWindow with `setIgnoreMouseEvents(true,{forward:true})` — clicks pass through to whatever is underneath. User can move/resize/opacity-adjust + toggle camera/skeleton/state-label visibility. Auto-launch via `app.setLoginItemSettings`. First-time enabling backgroundMode shows a confirm dialog warning about safety implications.
**Reasoning:** Default-off prevents accidental gesture injection while user is keyboard-mode (matches DEC-014). Ghost Overlay is the user-feedback surface that compensates for the missing main HUD; click-through is mandatory to not disrupt underlying work. Auto-launch is essential for daily-driver UX. Confirm dialog satisfies the "safety implications" caveat the user asked for.
**Alternatives rejected:** Always-on tracking (privacy/safety); ghost overlay as a system tray balloon (insufficient information density); foreground-only no-tray (rejected in v1, same reasons).
**Revisit if:** Click-through proves unreliable on some Windows setups (then add toggle to disable click-through temporarily).
---

## DEC-024: Cursor + click feedback (Feature 3-bis) — separate transparent always-on-top click-through window, customizable effects (ring/trail/aura/ripple/flash/sound), per-action color mapping
**Date:** 2026-05-04
**Made by:** user + project-manager (locked into TASK_PLAN_v2 AREA v2-5)
**Decision:** New `src/main/feedback/GlobalCursorFeedbackWindow.ts` creates a separate transparent always-on-top click-through fullscreen window covering all displays. Renderer (`feedback-renderer.ts`) subscribes to NEW IPC channels `cursor:moved` (60Hz throttled) and `cursor:action-fired` (per-actuation event from FSMReducer/OSController). Effects: ring (default ON, cyan, glow), trail (off), pulsing aura (off), ripple shockwave (default ON, 200ms, ~80px max), flash (off), Web Audio sound (default ON). Per-action color palette: LEFT cyan, RIGHT magenta, DRAG amber, COPY green, PASTE purple — all customizable via Settings color pickers. Shown globally even outside the main HandControl window. Master toggle defaults ON.
**Reasoning:** Hand-control without continuous visual feedback feels disconnected — the user doesn't know whether the cursor is theirs or the OS's. Global visualization works inside any app. Click-through window with `setIgnoreMouseEvents(true,{forward:true})` adds zero interaction friction. Color-coding action types lets the user verify what was fired without looking at the HUD. Distinct sound frequencies per kind reinforce this.
**Alternatives rejected:** OS-level cursor replacement (Windows complications, per-DPI nightmare); injecting effects into every foreground window (impossible without per-app hooks); single fixed color (loses kind discrimination).
**Revisit if:** Performance regression on low-end GPUs (then drop to ring-only fallback).
---

## DEC-025: Action data model (Feature 4) — 9 action kinds in MVP, ML-trained gestures + script execution + foreground-window auto-detect deferred to Fase 2
**Date:** 2026-05-04
**Made by:** user + project-manager (locked into TASK_PLAN_v2 AREA v2-6/7/8)
**Decision:** ActionDescriptor is a discriminated union of 9 kinds: `click` (LEFT/RIGHT/MIDDLE), `shortcut` (arbitrary chord from allow-list), `launch_app` (validated absolute path, no-shell spawn), `open_url` (https/http only), `type_text` (literal), `macro` (single-level, max 32 steps, max 5s/step, max 30s total), `pause_toggle`, `ptt`, `system` (vol_up/down/mute/media_play_pause/brightness_up/down — brightness returns `unsupported` on most hardware in MVP). Composite gestures (gesture A held with gesture B) supported via `composite` field on each binding. NO ML training of new gestures (Fase 2). NO arbitrary script/exe (Fase 2 + security review).
**Reasoning:** 9 kinds cover every action a v0.2.0 user has asked for. Single-level macros prevent recursive abuse and stay testable. Allow-list for shortcut keys (with ESC reserved as panic key) defends against the user accidentally bricking their own panic system. Path/URL/macro caps are concrete attack-surface defenses already specified in TASK #v2.59 SECURITY GATE.
**Alternatives rejected:** Arbitrary script execution (deferred — too risky for MVP, needs sandbox); nested macros (combinatorial-blast risk); LiveScript-style action DSL (overkill).
**Revisit if:** A user need cannot be expressed with the 9 kinds → expand the union, not the kinds' inner shape.
---

## DEC-026: Profile model (Feature 4d) — named profiles with manual switching only via Tray, NO foreground-window auto-detection in MVP
**Date:** 2026-05-04
**Made by:** user + project-manager (locked into TASK_PLAN_v2 AREA v2-7/8)
**Decision:** Profiles ("Default", "Photoshop", "Browser", etc.) are top-level objects in `Settings.bindingProfiles`, identified by uuid. `Settings.activeProfileId` selects which profile feeds BindingDispatcher. Tray menu has a "Profilo" submenu with radio-style switcher. Profile switch is purely manual; no foreground-window heuristic in MVP. Import/export as JSON via Settings UI buttons (zod-validated on import).
**Reasoning:** Foreground-window auto-detect requires a per-app rule editor and a polling loop reading Win32 GetForegroundWindow + window title — substantial UX surface. Manual switching via Tray covers 95% of the value at 10% of the cost.
**Alternatives rejected:** Auto-detect by foreground (deferred Fase 2); single mutable profile (loses Photoshop vs Browser separation).
**Revisit if:** User dogfoods 3+ profiles and asks for auto-switching.
---

## DEC-027: Binding dispatch architecture — BindingDispatcher renderer module replaces hardcoded IntentEmitter switch; ActionExecutor in main dispatches non-Intent actions
**Date:** 2026-05-04
**Made by:** project-manager + architect (locked into TASK_PLAN_v2 TASK #v2.1, #v2.53, #v2.61)
**Decision:** `src/renderer/intents/BindingDispatcher.ts` reads the active `BindingProfile`, matches each frame's gestures (with composite-detection within a 200 ms window) against bindings, and routes: (a) actions that map to existing v1 Intents (CLICK, PAUSE_TOGGLE, DICTATE_*) flow through `emitIntent` and the existing IPC, (b) NEW actions (launch_app/open_url/type_text/arbitrary shortcut/macro/system/middle-click) flow through a new RPC `actions:execute` that hits `src/main/actions/ActionExecutor.ts` in main. IntentEmitter retains MOVE_CURSOR + Escape panic only. v1 Intent contract is FROZEN — v2 does not mutate any of the 10 Intent kinds.
**Reasoning:** Freezing the Intent contract preserves all v1 TEST GATEs (191 tests stay green). Routing new actions through `actions:execute` keeps the Intent surface minimal (zod schemas don't grow). ActionExecutor is decoupled from IPCBridge and OSController via DI for testability and minimal blast radius.
**Alternatives rejected:** Adding action kinds to the Intent union (would expand the zod schema; every v1 IPC test would need updating); inlining ActionExecutor into FSMReducer (couples too much).
**Revisit if:** Never. This is the right boundary.
---

## DEC-028: ActionLogger privacy invariant — basename/hostname only, NEVER text/full-path/url-content; rotates at 1 MB single-file
**Date:** 2026-05-04
**Made by:** security + project-manager (locked into TASK_PLAN_v2 TASK #v2.55, #v2.59, #v2.91)
**Decision:** `src/main/actions/ActionLogger.ts` writes one JSON-line per action to `userData/handcontrol-actions.log` containing only `{ts, kind, ok, errorCode?, hint?}` where `hint` is basename for launch_app, hostname for open_url, length for type_text — NEVER content. Rotates at 1 MB to `.log.1` (single rotation). Privacy verified by full grep in TASK #v2.59 SECURITY GATE and TASK #v2.91 final audit.
**Reasoning:** Same privacy posture as transcripts (DEC-016): user-supplied content for type_text and the user's chosen file path for launch_app are personal data; logging them risks crash-dump leakage. Hint with basename/hostname only is enough for debugging without exposing content.
**Alternatives rejected:** No log at all (loses debugability); full content with opt-in flag (DEC-016 precedent — even opt-in is rejected for privacy MUSTs).
**Revisit if:** Never.
---

## DEC-020: ESLint enforces ipcRenderer-only-in-preload as a third architectural firewall
**Date:** 2026-05-04
**Made by:** backend-dev (resolving SECURITY_AUDIT LOW-2)
**Decision:** `.eslintrc.cjs` now blocks `import { ipcRenderer } from 'electron'` everywhere except `src/preload/**/*.ts`, mirroring the existing nut-js → OSController and smart-whisper → STTService firewalls. Implementation: `no-restricted-imports.paths` global entry for `electron`/`importNames:['ipcRenderer']`, mirrored into the OSController and STTService overrides (because override `paths` REPLACE rather than merge), plus a new override for `src/preload/**/*.ts` that re-lists nut-js + smart-whisper restrictions but lifts the ipcRenderer block.
**Reasoning:** MUST-S-03 requires that the renderer never reach `ipcRenderer` directly — all IPC must go through `window.handcontrol.*` exposed via `contextBridge.exposeInMainWorld`. Pre-fix, the boundary held (verified by repo-wide grep), but only by code review — a future renderer-side commit could re-introduce the raw import without breaking lint. Post-fix, lint catches it the same way it catches an accidental nut-js import in FSMReducer.
**Alternatives rejected:** (a) `no-restricted-syntax` selector matching `Identifier[name='ipcRenderer']` — would also flag mentions in comments / docstrings (false positives); (b) custom ESLint plugin — overkill; (c) rely on review only — same drift risk that motivated the existing two firewalls.
**Revisit if:** A new legitimate consumer of `ipcRenderer` appears (none anticipated; the entire point of contextBridge is that there is exactly one consumer).
---

## DEC-029: Disable Chromium backgroundThrottling on every BrowserWindow + belt-and-braces runtime call
**Date:** 2026-05-04
**Made by:** architect (Blocco 2 of cursor-control-and-state-indicator.md)
**Decision:** All three BrowserWindow constructors (main HUD, GhostOverlayWindow, GlobalCursorFeedbackWindow) set `webPreferences.backgroundThrottling: false` AND call `webContents.setBackgroundThrottling(false)` immediately after creation. Each callsite carries an inline comment referencing AC-1 of the plan.
**Reasoning:** Chromium throttles `requestAnimationFrame` + `setTimeout` to ~1 Hz when a window is minimized or fully obscured. HandControl's gesture pipeline runs in the renderer; without disabling throttling the entire input layer freezes in background mode (Bug 3). The runtime `setBackgroundThrottling(false)` is belt-and-braces because Chromium has historically ignored the construction-time flag on some Windows builds. Cost is one IPC per window at startup — not measurable.
**Alternatives rejected:** (a) Move tracking to a hidden web worker — invasive and the worker would still be throttled when the page is hidden; (b) Move tracking to the main process — would break the OSController boundary, native MediaPipe in main is not supported; (c) Rely only on the webPreferences flag — observed unreliable on Win11 22H2 in initial testing.
**Revisit if:** Chromium documents a guarantee that `webPreferences.backgroundThrottling:false` is always honored — then the runtime call is redundant.
---

## DEC-030: ControlSource + IndicatorState live in src/shared/fsm.ts; computeIndicatorState is the single source of truth for the user-facing state label
**Date:** 2026-05-04
**Made by:** architect (Blocco 1 of cursor-control-and-state-indicator.md)
**Decision:** The `ControlSource = 'HAND'|'MOUSE'` type, `CONTROL_SOURCES` const, `IndicatorState` union, and the pure `computeIndicatorState(fsm, source)` function are added to `src/shared/fsm.ts` (NOT a new file). The renderer banner, mini overlay BrowserWindow, and tray tooltip will all import this same function in Blocco 6 — no per-surface re-implementation of precedence logic.
**Reasoning:** `ControlSource` is conceptually a sibling to `FsmState` — together they form the (FSM × source) tuple that fully describes input mode. Co-locating them in one file keeps the input-mode contract atomic. Centralizing the precedence in one pure function eliminates the divergence risk of three surfaces drifting (e.g. tray showing "Hand Control" while banner shows "Paused"). Pure function = trivially testable; tested with an exhaustive 6×2 matrix.
**Alternatives rejected:** (a) New `src/shared/control-source.ts` — splits an atomic concept across two files for no benefit; (b) Per-surface computation — invites bugs; (c) Class-based ControlStateService that owns the formatting — Blocco 4 will introduce ControlStateService for the source-tracking reducer, but it must call `computeIndicatorState` rather than reinvent it, so the surfaces and the service share one truth.
**Revisit if:** A new indicator label needs to be added (e.g. "Calibrating") that depends on state outside (FSM, source) — then the function may need additional parameters but should remain the single derivation point.
---

## DEC-031: SystemCursorMonitor uses an asymmetric threshold — 30 px in HAND, 5 px in MOUSE
**Date:** 2026-05-04
**Made by:** debugger (minimize-control-fix.md Step 3)
**Decision:** `MouseDetectConfig.handModeThresholdPx` (default 30, range 10–100) is the cursor-delta threshold above which the monitor flips ControlSource → MOUSE while ControlSource is currently HAND. The legacy `movementThresholdPx` (default 5) applies only when ControlSource is currently MOUSE. The monitor exposes `setActiveSource('HAND'|'MOUSE')` and AppShell calls it on every `controlState.on('change')` plus a seed call right after construction.
**Reasoning:** During HAND control, OS-driven cursor jumps (notifications popping, hover effects, OS smoothing of multi-monitor scaling) would routinely trip the symmetric 5 px threshold and flip the user out of HAND mode unexpectedly — appearing as "the app stopped responding to my hand". Once the user has chosen MOUSE, the small 5 px window is correct: any deliberate physical wiggle should keep the user in MOUSE without the monitor having to wait for a 30-px excursion. The asymmetric model expresses "in HAND mode, only OBVIOUS mouse activity should reclaim; in MOUSE mode, FINE mouse activity should keep us there" — which is the user's actual intent.
**Alternatives rejected:** (a) Single global threshold raised to 30 px (would make MOUSE→MOUSE re-confirmation slow; user expects fine-grained mouse to keep them in MOUSE); (b) Disable the monitor entirely while in HAND (loses the auto-detect feature that lets the user start using the mouse without a gesture); (c) Time-based threshold ramping (more complex state machine, similar effect).
**Revisit if:** Users still report spurious HAND→MOUSE flips at 30 px in real usage — bump default to 50 px and expose a slider in F2 → Mouse Detect.
---

## DEC-032: open_palm threshold tightened to 0.55 + frame-streak debounce on the pause gesture
**Date:** 2026-05-04
**Made by:** debugger (minimize-control-fix.md Step 1)
**Decision:** `OPEN_PALM_RADIUS` in `GestureClassifier.ts` raised from 0.45 to 0.55 (fingertip-to-palm-center distance, normalized by bbox diagonal, must exceed 0.55 for ALL four non-thumb fingers AND each finger must be extended). `IntentEmitter.handlePauseHold` now uses a frame-streak debounce: any single discordant frame (where bothOpen is false) resets the streak to null IMMEDIATELY — the 1500 ms hold must be a CONTINUOUS run of both-open frames, not an aggregate.
**Reasoning:** v0.2.0 dogfood: users showing their hands naturally to the camera (relaxed fingers, partially open palms) had fingertip ratios ~0.45–0.55, which the old threshold accepted as "open_palm" on BOTH hands simultaneously. After 1.5 s, the FSM auto-paused — appearing as "the app paused itself for no reason". 0.55 requires more clearly-extended fingers, eliminating the false-positive band. The frame-streak debounce additionally protects against intermittent classifier flicker — e.g. a single frame where left hand reads as 'idle' while right is still 'open_palm' must NOT count toward the hold; before the fix, the held timer simply continued counting because `holdStart.both_open` was preserved across discordant frames.
**Alternatives rejected:** (a) Bump to 0.65 (would also reject genuine open palms; classifier would feel sluggish for the legitimate gesture); (b) Increase HOLD_THRESHOLDS_MS.PAUSE_GESTURE to 3000 ms (longer wait for a deliberate gesture, doesn't address the root cause that a relaxed-hand pose was being accepted); (c) Require an explicit dwell-then-flick instead of a hold (changes the gesture vocabulary, breaks documented muscle memory).
**Revisit if:** Genuine open-palm hold becomes hard to trigger — either lower to 0.50 (compromise) OR expose `Settings → Advanced → Open palm sensitivity` slider. The frame-streak debounce is unconditionally correct (a hold gesture should naturally be continuous) and should not be revisited.
---
