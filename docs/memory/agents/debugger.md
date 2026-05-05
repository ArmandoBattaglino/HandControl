# debugger — Project Memory
_Initialized by memory-keeper on 2026-05-04._

## 2026-05-04 — Lag-when-minimized: canvas pipeline ROOT CAUSE fix

**Reported:** v0.2.0 cursor + ghost + feedback overlay all lag heavily when the main window is minimized. DoublePinchReclaimDetector cannot fire (needs 18 frames in 600 ms but gets 3 because pipeline runs at 1–5 FPS).

**Root cause (definitive):** `HandTracker.bindVideo()` drove its inference loop via `video.requestVideoFrameCallback` (with rAF fallback). Chromium PAUSES the video element's frame pipeline AND throttles both rVFC and rAF when `document.visibilityState === 'hidden'`. This is independent of Electron's `webPreferences.backgroundThrottling: false` flag — that flag only protects timer-based callbacks (`setTimeout` / `setInterval`). MediaPipe ended up running `detectForVideo` on stale frames at 1–5 FPS while the BrowserWindow was minimized.

**Fix architecture:**
1. **PRIMARY — HandTracker canvas pipeline.** `bindVideo` now creates an offscreen buffer canvas (640×480 default, resized to video.videoWidth/Height once available, willReadFrequently:true). A `setInterval(tick, 33)` pump draws the latest decoded video frame onto the buffer canvas with `ctx.drawImage(video, 0, 0, w, h)` then passes the CANVAS (not the video) to `landmarker.detectForVideo`. Tasks Vision' detectForVideo signature accepts `HTMLVideoElement | HTMLCanvasElement | ImageBitmap | OffscreenCanvas`, so this is contract-preserving. setInterval IS protected by backgroundThrottling:false → 30 FPS holds while minimized. drawImage reads the latest frame buffer regardless of Chromium's compositing-pause for hidden windows. dispose clears the interval and nulls canvas/ctx. Removed the old rvfcHandle/rafHandle fields.
2. **SECONDARY — Skip drawSkeleton when hidden.** AppRoot.ts: wrapped `overlay.drawSkeleton(result.landmarks, result.handedness)` in `if (typeof document === 'undefined' || !document.hidden)`. Frees ~5 ms/frame of canvas work for MediaPipe inference. Emitter, BindingDispatcher, and ghost-frame fan-out still run unconditionally because they drive functionality (cursor, gestures, ghost overlay), not visuals. OverlayRenderer.draw() also early-returns when document.hidden — the canvas can't be seen anyway, so clearRect + skeleton + HUD chrome + indicator + wizard render all skip.
3. **TERTIARY — Defensive symmetric guard in ghost-renderer.** Added `if (document.hidden) { rAF(tick); return; }` at the top of the ghost RAF tick. Ghost windows STAY visible when the main HUD is minimized (that's their entire purpose), so this branch should rarely trigger. But if the user temporarily closes/hides the ghost window, this saves CPU. Symmetric with OverlayRenderer.draw().
4. **QUATERNARY — DoublePinchReclaimDetector default tolerance.** windowMs 600→900, syncToleranceMs 100→180, resetAfterMs 800→1500. Even at 30 FPS the old 100 ms sync tolerance was only ~3 frames of slack — too tight for naturally-paced human pinching where one hand can register pinch a frame or two before the other. 180 ms gives ~5–6 frames. The 1500 ms reset window prevents stranding when the user pauses mid-sequence.

**Files changed:**
- `src/renderer/tracking/HandTracker.ts` — replaced rVFC pump with setInterval+canvas; new private fields (intervalHandle/bufferCanvas/bufferCtx); refactored bindVideo + dispose.
- `src/renderer/AppRoot.ts` — drawSkeleton wrapped in document.hidden guard inside tracker.onFrame.
- `src/renderer/overlay/OverlayRenderer.ts` — draw() early-returns when document.hidden.
- `src/renderer/ghost/ghost-renderer.ts` — defensive document.hidden early-return in RAF tick.
- `src/renderer/gestures/DoublePinchReclaimDetector.ts` — default windowMs/syncToleranceMs/resetAfterMs loosened to 900/180/1500 with explanatory comment.
- Tests: `HandTracker.test.ts` (+6 cases), `AppRoot.test.ts` (+2 cases), `DoublePinchReclaimDetector.test.ts` (+3 cases under new "G: low-FPS tolerance" describe).

**Tests:** typecheck clean; lint 0 errors (3 pre-existing warnings unchanged); `npx vitest run` **685 → 695 green (+10 net new)**. No tests weakened. rebuild `rm -rf dist && npm run build` produced clean dist/main + dist/renderer artifacts.

**Lesson:** In Electron, `backgroundThrottling: false` is NECESSARY but NOT SUFFICIENT. It protects timers, but rVFC/rAF are tied to the VISIBILITY state of the BrowserWindow's compositing tree. For any background-mode pipeline that consumes a video element you MUST use timer-based pumping (setInterval) and you MUST manually drawImage onto a canvas before handing pixels to downstream consumers — Chromium will not give you a fresh video frame on demand when the window is hidden, but a canvas drawImage call still gets the latest available frame from the MediaStream's video track.

---
_Earlier sessions remain below._


## Pinned for next session
- Stuck-modifier on Windows = OS unusable. If you encounter one during repro, run `panicReleaseAll()` first or send manual KEYUP for all 8 modifiers (LeftCtrl/RightCtrl/LeftShift/RightShift/LeftAlt/RightAlt/LeftSuper/RightSuper) before debugging further.
- WASM streaming-compile failures usually mean asarUnpack glob is missing the wasm dir.
- Native `.node` binding crashes usually mean ABI mismatch — verify Electron version vs prebuilt.

## 2026-05-04 — Minimize Control Fix (5-step plan)

**Reported (`docs/plans/minimize-control-fix.md`):** "Quando minimizzo, le mani sono riconosciute ma niente funziona / va in pausa da solo". Three concurrent root causes — open_palm threshold too permissive; SystemCursorMonitor false positives during HAND mode; PAUSED indicator too subtle.

**Implementation:**
1. `OPEN_PALM_RADIUS` 0.45 → 0.55 in `GestureClassifier.ts`. Refactored `IntentEmitter.handlePauseHold` to a frame-streak debounce: the streak resets immediately on any single discordant frame so naturally-shown hands cannot accidentally pause.
2. Added `CursorMonitorHandle` opt dep to `FSMReducer` constructor + `OSController.getLastCursorPx()`. After every successful MOVE_CURSOR the reducer calls `cursorMonitor.noteHandControlMove(xPx, yPx)` non-throttled. Removed the throttled `os.onAction` → `noteHandControlMove` path in AppShell that previously raced with this.
3. Added `mouseDetect.handModeThresholdPx` (default 30, 10–100) to settings-v2. `SystemCursorMonitor` got `setActiveSource('HAND'|'MOUSE')` and an asymmetric threshold inside `tick()` (30 px in HAND, 5 px in MOUSE). AppShell pushes the source on every `controlState.on('change')` plus a seed call right after construction.
4. `StateIndicatorWindow.setState('Paused')` now resizes the BrowserWindow to 280×80 with a top-right reposition; non-Paused states return to 140×44. Indicator HTML/CSS adds a `.paused` class with a 0.5s alternating-opacity pulse animation + larger font; renderer toggles the class on each state push and uses the explicit Italian label "⏸ PAUSA — doppio pinch per riprendere". AppShell wraps `bridge.emitFsmState` to fire a one-shot warn toast on the transition INTO `Paused`.
5. New tests:
   - GestureClassifier: 0.50× ratio → not open_palm; ≥0.60× → open_palm.
   - IntentEmitter: continuous 1500 ms both-open → 1 pauseToggle; broken-streak (1000 ms + 1 discordant + 1000 ms) → 0; 5000 ms not-open → 0.
   - SystemCursorMonitor: HAND@25 px no detection, HAND@35 px detection, MOUSE@6 px detection, default handModeThreshold = 30.
   - FSMReducer: MOVE_CURSOR with mock cursorMonitor calls noteHandControlMove(960,540); back-compat without monitor still passes; rejected MOVE_CURSOR (DICTATING) does NOT anchor.
   - StateIndicatorWindow: setState('Paused') → setSize(280,80) + setPosition(1620,20); back to 'Hand Control' → setSize(140,44); idempotent on repeat.

**Files changed:**
- `src/renderer/tracking/GestureClassifier.ts` — OPEN_PALM_RADIUS 0.45→0.55.
- `src/renderer/intents/IntentEmitter.ts` — `pauseStreakStart` field; rewrote `handlePauseHold`.
- `src/main/os/OSController.ts` — added `getLastCursorPx()`.
- `src/main/fsm/FSMReducer.ts` — `CursorMonitorHandle` interface + optional 6th constructor param + anchor call after MOVE_CURSOR.
- `src/main/AppShell.ts` — moved `cursorMonitor` construction earlier (block 5c); passed to FSMReducer; removed throttled `os.onAction` anchor; added `setActiveSource` seed + on `controlState.on('change')`; toast on transition into `Paused`.
- `src/shared/settings-v2.ts` — `MouseDetectConfig.handModeThresholdPx`.
- `src/main/cursor/SystemCursorMonitor.ts` — `handModeThresholdPx` opt + `setActiveSource` + asymmetric threshold in `tick`.
- `src/main/indicator/StateIndicatorWindow.ts` — `currentSizeState` + `applySizeForState` + reposition.
- `src/renderer/indicator/indicator.html` — `.paused` class + `@keyframes indicator-pulse`.
- `src/renderer/indicator/indicator-renderer.ts` — explicit Italian Paused label + body.classList toggle.
- Tests: `IntentEmitter.test.ts`, `GestureClassifier.test.ts` (fixture tweaked + new AC-1.3 cases), `SystemCursorMonitor.test.ts`, `FSMReducer.test.ts`, `StateIndicatorWindow.test.ts`.

**Tests:** typecheck clean; lint clean (3 pre-existing warnings unchanged); vitest 661/661 baseline → 677/677 after (+16 new). No tests weakened.

**Deviation note:** the openPalm fixture in GestureClassifier.test.ts had to be tightened (pinky/ring tip y values) so it still satisfies the new 0.55 threshold — the OLD fixture's pinky tip ratio sat at 0.50, just below the new bar. Plan explicitly acknowledged this risk; we did not weaken the assertions, only adjusted the input pose to represent a more clearly-open palm consistent with the stricter threshold.

**Lesson:** when tightening a classifier threshold, the synthetic test fixtures that lived in the slack between old/new bounds will fail. Read the failure carefully — if the *fixture* is now ambiguous under the new contract, fix the fixture (not the threshold). And keep the assertion-side strict so we don't accidentally re-weaken the live boundary.

## 2026-05-04 — v0.2.0 smoke: Ricalibra mani button + minimize tip toast

**Reported:** (Bug 1) "Ricalibra mani" button in Settings panel did nothing. (Bug 2) Minimizing the window paused tracking with no user-visible explanation.

**Root cause (Bug 1):** `wizard` was a closure-captured `let` in `bootstrap()`. The `tracker.onFrame` callback registered ONCE at boot read `wizard` from its closure. When `startCalibrationWizard()` reassigned `wizard = new CalibrationWizard(...)`, the per-frame closure still observed the old value (often `null`) — so `wizard.render(tMs)` never fired, and the panel-button click reassignment was effectively invisible to the render loop. Same staleness affected the F2 handler. `let`-then-reassign with a long-lived consumer closure is the classic JS bug.

**Root cause (Bug 2):** by design, `backgroundMode` defaults to `false` (DEC-023, security). Minimize → synthetic PAUSE_TOGGLE. No toast was emitted, so the user thought the app froze. We left the default as-is (security) and added a one-shot per-session tip explaining where to enable background mode.

**Fixes:**
- `src/renderer/AppRoot.ts`: replaced module-style `let wizard: CalibrationWizard | null = null` with a holder `const wizardRef: { current: CalibrationWizard | null } = { current: null }`. Updated all writers (`startCalibrationWizard`, `onComplete`, `onSkip`, F2 handler) to write `wizardRef.current = ...`, and all readers (`onFrame`, F2, `isCalibrationWizardActive`) to read `wizardRef.current`. Closure captures the stable `wizardRef` object; `current` reflects the live value on every frame.
- `src/main/AppShell.ts`: added module-scope `let pauseTipShown = false` (resets at process exit). On the first `decideMinimizeAction === 'pause_toggle'` per session, emit an info toast (6 s) telling the user how to switch to background mode via F2 → Sfondo & Ghost.
- `SettingsPanel.ts`: verified — the "Modalità background" toggle in the Sfondo tab already calls `deps.setBackgroundMode(want)` (the dedicated RPC with the confirm dialog) and reverts on `{ok:false}`. No change needed.

**Files changed:**
- `src/renderer/AppRoot.ts` — lines ~144-175 (holder pattern + writers), ~221-223 (frame reader), ~358-361 (F2 reader), ~430 (`isCalibrationWizardActive`).
- `src/main/AppShell.ts` — lines ~60-69 (module-scope `pauseTipShown`), ~616-635 (toast on first pause-on-minimize).

**Tests:** typecheck clean; lint clean (3 pre-existing warnings unchanged); `npx vitest run` 534/534 green. No test changes needed — existing AppRoot tests use the boot-handle's `startCalibrationWizard()` and `isCalibrationWizardActive()`, both of which still work via the new holder.

**Lesson:** ANY `let` that gets reassigned but is also read from a long-lived closure (frame pump, event handler, IPC subscriber) is a bug waiting to happen. Use a `{current}` holder OR a getter function. The React `useRef` pattern is just this — and it's not React-specific.

---

## 2026-05-04 — v0.2.0 smoke: F2 Settings + late skeleton

**Reported:** (Bug 1) F2 doesn't open Settings panel. (Bug 2) Hand skeleton takes much longer to appear than v0.1.0.

**Root cause:** `CalibrationWizard` auto-started at `AppRoot.ts:184` BEFORE `tracker.bindVideo()` at line 201, AND the per-frame branch routed exclusively to `wizard.render(tMs)` while skipping `overlay.drawSkeleton`. Result: user saw a 62%-black wizard scrim with no landmarks for >1s before any skeleton drew, AND the canvas overlay (z-index 999) visually competed with the settings panel (z-index 1000 — too close).

**Fixes:**
- `AppRoot.ts`: removed inline auto-launch on line 184; added `setTimeout(()=>startCalibrationWizard(),0)` AFTER tracker.bindVideo block — first frame renders live skeleton before wizard mounts.
- `AppRoot.ts` frame handler: skeleton now drawn unconditionally; `wizard.render(tMs)` overlays on top. Gestures still suppressed when `wizard.isRunning()`.
- `AppRoot.ts` F2 handler: cancels a running wizard first (`wizard.skip(); wizard=null;`), then opens Settings. Added `.catch()` toast on toggleSettingsPanel.
- `settings.css`: `#hc-settings-backdrop` z-index 1000→9999; `.hc-action-editor-backdrop` 1100→10000.
- `CalibrationWizard.ts`: no keydown listener exists (verified via grep) — no F2/ESC capture to fix.

**Tests:** typecheck clean; lint clean (3 pre-existing warnings); `npx vitest run` 534/534 green. One existing AppRoot test needed a `await new Promise(r=>setTimeout(r,0))` flush after bootstrap to observe the deferred wizard launch.

**Lesson:** When a modal owns the same canvas as a live render path, ALWAYS layer (draw base + overlay modal on top) instead of branching (modal-or-base). Branching means the user sees the modal with stale/empty data.

---

## 2026-05-04 — OverlayRenderer toast auto-dismiss tests (no fix needed)

**Reported:** 2 toast auto-dismiss tests in `src/renderer/__tests__/OverlayRenderer.test.ts` allegedly fail (`_activeToastCount()` returning 1 instead of 0).

**Investigation:**
- Ran `npx vitest run src/renderer/__tests__/OverlayRenderer.test.ts` → 10/10 pass.
- Ran `npx vitest run` → 70/70 pass.
- Ran `npm run typecheck` → clean.
- Read implementation: `OverlayRenderer.showToast()` (line 176) and `OverlayRenderer.drawToasts()` (line 449) both read `performance.now()`. Tests use `vi.spyOn(performance, 'now')` (not fake timers), and the spy intercepts both reads correctly. Toasts inserted at virtual time 1000ms with durationMs=500 expire at 1500ms, and `_drawOnce()` at virtual time 1600ms prunes them as expected.

**Verdict:** No bug present. The earlier failure (whatever it was) had already been fixed by the time this debugger session ran. No code change applied. The tests use `vi.spyOn` on `performance.now`, NOT `vi.useFakeTimers()`, which is why the suspected "fake timers don't mock performance.now" theory is moot.

**Lesson logged:** When the report and the live test result disagree, trust the live result and read the implementation to confirm — don't apply a "fix" to working code.

## 2026-05-04 — Wizard render fix (Option A): clearRect race eliminated

**Reported:** CalibrationWizard panel + prompts invisible at runtime even though `wizard.start()` ran and `wizard.render(tMs)` was called every frame from `tracker.onFrame`.

**Root cause:** OverlayRenderer ran a self-driven RAF loop whose `draw()` started with `ctx.clearRect(0,0,w,h)`. AppRoot's `tracker.onFrame` callback fired on a DIFFERENT clock (camera/MediaPipe frame cadence) and called `wizard.render(tMs)` from there. Whichever pixels the wizard painted between two RAF ticks were wiped by OverlayRenderer's next `clearRect` before the user ever saw them. Classic two-loop overlay race — render order non-deterministic w.r.t. clearRect.

**Fix (Option A):** wizard rendering now lives INSIDE OverlayRenderer's draw() pass. New minimal interface `CanvasOverlayContent { isRunning(): boolean; render(tMs: number): void }` exported from `OverlayRenderer.ts` (avoids circular import on CalibrationWizard). New `setWizard(content | null)` setter; `private overlayContent` field. At end of `draw()` (after skeleton + HUD chrome + banner — wizard painted LAST so it sits on top), if `overlayContent && overlayContent.isRunning()` then `overlayContent.render(performance.now())` runs in the same frame as the clearRect. AppRoot now: (a) calls `overlay.setWizard(wizardRef.current)` immediately before `wizardRef.current.start()`; (b) calls `overlay.setWizard(null)` in both onComplete and onSkip callbacks AND in the F2 skip path; (c) NO LONGER calls `wizard.render(tMs)` from `tracker.onFrame` — only the wizard-running gate (suppressing `emitter.process` / `dispatcher.process`) remains.

**Files changed:**
- `src/renderer/overlay/OverlayRenderer.ts` — interface export, field, setter, draw() invocation.
- `src/renderer/AppRoot.ts` — setWizard calls; removed `liveWizard.render(tMs)` from onFrame.
- `src/renderer/__tests__/OverlayRenderer.test.ts` — 4 new tests (calls when running, no-op when null, no-op when not running, render-after-skeleton ordering).
- `src/renderer/__tests__/AppRoot.test.ts` — added `setWizard` mock, 4 new tests (wired on start, cleared on complete, cleared on skip, NOT called from onFrame).

**Verification:** `npm run typecheck` clean. `npm run lint` 0 errors (3 pre-existing warnings unrelated). `npx vitest run` 542/542 green (was 534; +8 new tests).

**Lesson logged:** Two RAF/animation loops sharing a canvas = race city. The owner of `clearRect` must own ALL the layers, or no layer is safe. Dependency-injection via a tiny interface (`CanvasOverlayContent`) on the rendering side keeps the seam testable without circular imports.

## 2026-05-04 — v0.2.0 dogfood: DoublePinchReclaim invisibility (Bug A) + ghost overlay lag (Bug B)

**Reported:** (A) Double-pinch reclaim flipped to HAND but the SystemCursorMonitor immediately re-flipped to MOUSE within ~200 ms — making the reclaim invisible. (B) Ghost overlay window was visibly laggy during dogfood.

**Root cause (A):** After `controlState.setSource('HAND','rpc')` fires from the SET_CONTROL_SOURCE handler, the cursor monitor's next `tick()` (~100 ms later) sees the stale `lastSampledPos` (last value snapped during MOUSE control) vs the current OS cursor and emits `mouse-detected` → flips back to MOUSE. The default `settleMs` (50 ms) is far too short to cover the gap between the RPC firing and the user moving their hand to produce a real `cursor-moved` event from OSController.

**Root cause (B):** `ghost-renderer.ts`'s RAF tick called `draw()` every frame (60–144 Hz) regardless of whether new landmarks/config/state had arrived (10 Hz max from AppRoot). All those redundant paints + IPC serialization overhead at 100 ms cadence dominated renderer CPU.

**Fixes:**
- `src/main/cursor/SystemCursorMonitor.ts`: added `oneShotExtendedSettleUntil: number = 0` field, public `extendSettleOnce(extraMs)` method that sets `Date.now() + extraMs` deadline. `tick()` now treats `inSettle = inRegularSettle || inExtendedSettle`; clears the deadline once expired. Idempotent and a no-op after `dispose()`.
- `src/main/AppShell.ts`: imported `screen` from electron; in the `SET_CONTROL_SOURCE` IPC handler, captured `previousSource = controlState.getSource()` BEFORE `setSource`; on `changed && source==='HAND' && previousSource==='MOUSE'`: read `screen.getCursorScreenPoint()`, call `cursorMonitor.noteHandControlMove(cur.x, cur.y)` (snap baseline) AND `cursorMonitor.extendSettleOnce(1500)`. The catch-block ensures the extended-settle still arms even if `screen` throws.
- `src/renderer/ghost/ghost-renderer.ts`: added module-scope `currentFrameId`/`lastRenderedFrameId` counters. Bumped on each external mutation (frame, config, state, resize, DPR change inside RAF tick). RAF tick calls `draw()` only when `currentFrameId !== lastRenderedFrameId`; updates `lastRenderedFrameId` after. RAF stays scheduled.
- `src/renderer/AppRoot.ts`: bumped ghost-frame throttle from 100 ms to 150 ms (~6.7 Hz) — comment updated to reference Bug B.

**Files changed:**
- `src/main/cursor/SystemCursorMonitor.ts` — added oneShotExtendedSettleUntil field (~lines 88–101), `extendSettleOnce` method (~lines 130–141), tick() inSettle logic (~lines 219–229).
- `src/main/AppShell.ts` — `screen` import (line 37); SET_CONTROL_SOURCE handler (~lines 672–702).
- `src/renderer/ghost/ghost-renderer.ts` — currentFrameId/lastRenderedFrameId fields (~lines 84–94), bridge callbacks bump counter (~lines 184–203), RAF tick guard (~lines 215–227).
- `src/renderer/AppRoot.ts` — ghost throttle 100 → 150 (~lines 297–311).
- `src/main/__tests__/SystemCursorMonitor.test.ts` — 3 new cases (suppress at +500 ms, fire after +1600 ms, no-op after dispose).
- `src/main/__tests__/AppShell-action-rpc.test.ts` — 5 new cases for the SET_CONTROL_SOURCE handler (MOUSE→HAND triggers both monitor calls; HAND→HAND idempotent; HAND→MOUSE no monitor calls; invalid source no monitor calls; getCursor throws still extends settle).
- `src/renderer/__tests__/ghost-renderer.test.ts` (NEW) — 3 cases: no-input ticks skip draw; config update triggers single redraw; state update triggers single redraw. Uses the same pure-node DOM-stub pattern as `feedback-renderer.test.ts` with a captured rAF queue.

**Tests:** `npx vitest run` 661/661 green (was 650; +11). `npm run typecheck` clean. `npm run lint` 0 errors (3 pre-existing warnings unchanged).

**Lesson logged:** A polled detector that compares "current" vs "last sampled" needs explicit baseline-resync hooks for EVERY source-of-truth flip — not just self-induced moves. The settle window doubles as a debounce when state transitions happen out-of-band (renderer RPC vs main timer). For animation loops with throttled inputs (10 Hz inputs, 60 Hz RAF), always gate `draw()` on a frame-id counter or you'll spend 80%+ of your render budget repainting identical pixels.

---

## 2026-05-04 — Bug A (ghost lag from setConfig flood) + Bug B (stuck-in-MOUSE after restore)

**Bugs:**
- A: `settingsStore.onChange((s) => ghost.setConfig(s.ghostOverlay))` and the sibling subscribers for `feedback.setConfig` + `indicator.setConfig` fire on EVERY settings mutation. Each `ghost.setConfig` called `setBounds()` (synchronous OS reposition). Dragging an unrelated slider in F2 produced a storm of OS-level window repositions → visible cursor lag.
- B: After `win.minimize()` → `win.restore()`, `SystemCursorMonitor` may have flipped to MOUSE (mouse moved while paused, or settle drift). On restore, no logic forced HAND, so the user had to re-perform the double-pinch reclaim every un-minimize, which often missed.

**Root cause (A):** `setConfig` had no idempotent guard. Even an identical config triggered `setBounds` + `webContents.send`.
**Root cause (B):** `win.on('restore')` dealt with background-mode lifecycle but did not reset cursor-monitor baseline or force `controlState.setSource('HAND', ...)`. There was also no `win.on('focus')` handler — Alt+Tab/taskbar restore had no recovery path either.

**Fixes:**
- `src/main/ghost/GhostOverlayWindow.ts::setConfig` — early-return on shallow-equal of all 9 fields (`enabled`, `x`, `y`, `w`, `h`, `opacity`, `showCamera`, `showSkeleton`, `showStateLabel`).
- `src/main/feedback/GlobalCursorFeedbackWindow.ts::setConfig` — same pattern: early-return on shallow-equal of all 8 booleans + 5 hex color strings.
- `src/main/indicator/StateIndicatorWindow.ts::setConfig` — early-return on shallow-equal of `enabled/x/y`.
- `src/main/AppShell.ts` — extracted `resetForReclaim(reason)` helper inside `bootstrap()`. Wired:
  - `win.on('restore')` calls `resetForReclaim('window-restore')` AFTER the existing background-mode lifecycle branch.
  - `win.on('focus')` with a 500 ms `lastFocusResetAt` debounce calls `resetForReclaim('window-focus')`.
  - `resetForReclaim` does: if `cursorMonitor.isRunning()` → `stop()` + `start()` (re-baseline); `cursorMonitor.extendSettleOnce(2000)` (2 s grace); `controlState.setSource('HAND', reason)`.
- `src/renderer/AppRoot.ts` — added `console.info('[AppRoot] background mode exited')` listener on `onLifecycleBackgroundExited` (debug visibility), with cleanup in `beforeUnload`.

**Tests added:**
- `GhostOverlayWindow.test.ts` (+2): identical setConfig is no-op on `setBounds`/`send`; changed-x setConfig fires once.
- `GlobalCursorFeedbackWindow.test.ts` (+2): identical setConfig is no-op; flipped-bool setConfig fires once.
- `AppShell-background.test.ts` (+4): `resetForReclaim` calls all 4 monitor/state methods; skips stop+start when monitor not running; focus debounce blocks <500 ms repeats; debounce releases after >500 ms.

**Verification:** `npm run typecheck` clean. `npm run lint` 3 pre-existing warnings (no new). `npx vitest run` 685/685 (was 677; +8). `rm -rf dist && npm run build` clean.

**Lesson logged:** A `SettingsStore.onChange` fanout that touches OS-level window primitives (`setBounds`, `setSize`, etc.) needs idempotent guards at every consumer, not just the well-behaved subscribers — because the store fires on EVERY mutation regardless of which slice changed. Defensive shallow-equal at the consumer is the right cut: it survives future settings additions without coupling.
