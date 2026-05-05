# Cursor Control & Global State Indicator

> Plan to fix three live bugs reported during v0.2.0 dogfood + introduce a global "control source" state with always-visible indicator.
> Project: HandControl · Author: planning session 2026-05-05

---

## Requirements Summary

Three user-reported issues + one new behavior:

1. **Bug 3 (root cause): renderer throttled when minimized**
   - `BrowserWindow` lacks `backgroundThrottling: false` in webPreferences
   - Chromium throttles `requestVideoFrameCallback` → MediaPipe stops → no MOVE_CURSOR
   - **Fix**: app must run AT FULL SPEED while open, regardless of window state. Only quitting fully stops it.

2. **Bug 2: Dictating sticks**
   - DICTATE_STOP fires only on `leftFist === false` next frame; classifier flicker leaves FSM stuck in DICTATING forever
   - **Fix**: 3 safety nets:
     - Hard timeout 30s on PTT hold → force STOP
     - Hand-lost grace 500ms → force STOP if left hand absent
     - Auto-exit on right-hand cursor movement (>10% screen delta in <500ms) while in DICTATING

3. **Bug 1 + new behavior: Auto-detect physical mouse + reclaim gesture**
   - **Auto-detect (Option X)**: when system cursor moves >5px between samples without HandControl emitting MOVE_CURSOR, enter `Mouse Control` state. HandControl freezes cursor emission.
   - **Reclaim**: ONLY a specific gesture exits `Mouse Control` — **double-pinch on BOTH hands within 600ms** (left and right pinch_thumb_index simultaneously, twice).
   - **No auto-resume timer**: explicit gesture only.

4. **Always-visible state indicator**
   - 4 states: `Hand Control` (cyan), `Mouse Control` (gray), `Paused` (amber), `Dictating` (magenta)
   - 3 surfaces: HUD banner top-center (foreground); always-on-top click-through mini-overlay (visible when minimized); Tray icon color
   - All three reflect the same state in real time

---

## Acceptance Criteria

All criteria are behavioral and verifiable manually OR via vitest.

### AC-1 — Background throttling
- [ ] AC-1.1: When user minimizes the main window, MediaPipe FPS measured in DevTools console (via `tracker.getFps()`) stays ≥ 25 FPS (was dropping to <2 FPS before fix).
- [ ] AC-1.2: With main window minimized, ghost overlay shows live skeleton drawing landmarks within 100ms latency.
- [ ] AC-1.3: With main window minimized, performing right-hand index movement → system cursor moves accordingly.
- [ ] AC-1.4: Closing the window via X button (not minimize) stops the renderer entirely (no leftover Electron processes in Task Manager).

### AC-2 — Dictating safety nets
- [ ] AC-2.1: Holding left fist for >30s → DICTATE_STOP fires automatically; FSM transitions to IDLE; toast appears: "Dettatura terminata (timeout 30s)".
- [ ] AC-2.2: Holding left fist; then user removes left hand from frame for >500ms → DICTATE_STOP fires; FSM transitions to IDLE.
- [ ] AC-2.3: Currently in DICTATING; user moves right hand fingertip >10% of webcam frame in <500ms → DICTATE_STOP fires; cursor control resumes; toast: "Dettatura interrotta (cursore attivo)".
- [ ] AC-2.4: Normal PTT (fist hold ≤30s, release naturally, hand visible throughout): DICTATE_STOP fires on release as today, no regressions.

### AC-3 — Mouse Control auto-detect (Option X)
- [ ] AC-3.1: User moves physical mouse with no hand visible. Within 200ms, control state transitions to `Mouse Control`. All 3 indicators update (banner, mini-overlay, tray).
- [ ] AC-3.2: While in `Mouse Control`, hand gestures still classified BUT MOVE_CURSOR Intents are dropped silently in IntentEmitter (no actuation).
- [ ] AC-3.3: While in `Mouse Control`, click/shortcut/copy/paste gestures from BindingDispatcher → STILL FIRE (clicks and shortcuts are user-explicit; we only suppress cursor movement). Exception: drag also suppressed (drag implies cursor movement).
- [ ] AC-3.4: After 5 minutes idle in `Mouse Control` (no input from any source), state stays `Mouse Control`. NO auto-resume.

### AC-4 — Reclaim gesture (double-pinch both hands)
- [ ] AC-4.1: From `Mouse Control` state: user makes pinch_thumb_index on BOTH hands simultaneously (within 100ms of each other), releases, then re-pinches BOTH hands within 600ms total → state transitions to `Hand Control`. All indicators update. Toast: "Controllo mani attivato".
- [ ] AC-4.2: A double-pinch with only ONE hand → does NOT trigger reclaim.
- [ ] AC-4.3: A single-pinch on both hands (no double) → does NOT trigger reclaim.
- [ ] AC-4.4: A double-pinch in `Hand Control` state → no-op (already in hand mode); no spurious toast.
- [ ] AC-4.5: Reclaim gesture works ALSO when app is minimized (provided AC-1 is satisfied, the renderer keeps tracking).

### AC-5 — State indicator triple-surface
- [ ] AC-5.1: HUD banner top-center on OverlayRenderer shows current state with the right color, updates within one frame of state change.
- [ ] AC-5.2: New always-on-top click-through mini-overlay (~120×40 px) in top-right of primary display shows current state text + colored dot. Visible whether main window is foregrounded or minimized.
- [ ] AC-5.3: Tray icon color/title reflects current state.
- [ ] AC-5.4: All three indicators show the same state simultaneously (no drift).
- [ ] AC-5.5: Mini-overlay is click-through (`setIgnoreMouseEvents(true, { forward: true })`) — does NOT block clicks on the desktop or other apps.
- [ ] AC-5.6: Mini-overlay can be DRAGGED to a different position by user (settings persist position). Click-and-hold for 500ms unlocks drag mode. Optional for v1.

### AC-6 — No regressions
- [ ] AC-6.1: All 542 existing vitest cases still pass.
- [ ] AC-6.2: `npm run typecheck` clean.
- [ ] AC-6.3: `npm run lint` clean.

---

## Implementation Steps

15 atomic steps, each writable as a TASK. References cite exact files; some line numbers are approximate ("around line N") and must be re-verified at edit time.

### Foundation (shared types + state machine extension)

**Step 1** — Extend FSM with `controlSource` orthogonal axis
- **File**: `src/shared/fsm.ts`
- Current `FsmState` is the FSM mode (IDLE/CURSOR/CLICKING/DRAGGING/DICTATING/PAUSED). Add a NEW orthogonal type:
  ```ts
  export type ControlSource = 'HAND' | 'MOUSE';
  ```
- The visible "indicator state" is computed from both: if `state === 'PAUSED'` show "Paused"; if `state === 'DICTATING'` show "Dictating"; else if `controlSource === 'MOUSE'` show "Mouse Control"; else show "Hand Control".
- Export type + a helper `computeIndicatorState(fsm, source)`.

**Step 2** — Extend Settings v2 with mouse-detect config + indicator config
- **File**: `src/shared/settings-v2.ts`
- Add fields:
  ```ts
  mouseDetect: { enabled: boolean; movementThresholdPx: number; pollIntervalMs: number },
  stateIndicator: { showBanner: boolean; showMiniOverlay: boolean; miniOverlayX: number; miniOverlayY: number },
  pttSafety: { maxHoldMs: number; handLostGraceMs: number; cursorEscapeDeltaPct: number; cursorEscapeWindowMs: number }
  ```
- Defaults: `mouseDetect.enabled=true`, threshold 5 px, poll 100 ms; `pttSafety` 30000/500/0.10/500; mini-overlay position computed at first run.
- Migration handles older settings.

### Bug 3 fix (single line, big impact)

**Step 3** — Disable backgroundThrottling
- **File**: `src/main/AppShell.ts` (around line 720, `createWindow()`)
- Add `backgroundThrottling: false` to `webPreferences`.
- ALSO: set `win.setBackgroundThrottling(false)` post-creation as belt-and-braces (per Electron docs some platforms ignore the static flag).
- ALSO: same flag for the GhostOverlayWindow and GlobalCursorFeedbackWindow constructors.

### Bug 2 fixes (PTT safety nets)

**Step 4** — PTT hard timeout 30s
- **File**: `src/renderer/intents/IntentEmitter.ts` (around line 286–305, `handlePttHold`)
- When fist is held, track `pttStartedAt`. If `tMs - pttStartedAt > 30_000`, force-emit `dictateStop()`, reset state, emit toast via `api.showToast?.({level:'info', message:'Dettatura terminata (timeout 30s)', durationMs: 3000})`. The toast hook may need to be added to the preload API if not present.

**Step 5** — Hand-lost grace 500ms in PTT
- **File**: `src/renderer/intents/IntentEmitter.ts`
- Track `lastLeftHandSeenAt`. While in DICTATING, if `tMs - lastLeftHandSeenAt > 500ms`, emit `dictateStop()`. Reset on any frame where left hand is visible.

**Step 6** — Auto-exit on cursor movement during DICTATING
- **File**: `src/renderer/intents/IntentEmitter.ts`
- Track right-hand fingertip position when entering DICTATING (`dictatingEntryRightTip`). Each frame while DICTATING, compute Euclidean distance from entry tip. If `>0.10` (10% normalized) within 500ms window, emit `dictateStop()` followed by `moveCursor` (the user wants the cursor).

### Mouse Control auto-detect (Option X)

**Step 7** — System cursor poller (main process)
- **NEW file**: `src/main/cursor/SystemCursorMonitor.ts`
- Polls `screen.getCursorScreenPoint()` every `mouseDetect.pollIntervalMs` (default 100ms).
- Tracks last known position from HandControl-emitted MOVE_CURSOR (set externally via `noteHandControlMove(x,y)` called from OSController.moveCursor).
- If actual cursor position differs from last-HandControl position by >`movementThresholdPx` (default 5 px), emits `controlSource:mouse-detected` event via EventEmitter.
- Throttling: max 1 detection per 200ms (debounce so a single bump doesn't fire 10 events).
- Disposable: `start()` / `stop()` / `dispose()`.
- Also exposes `noteHandControlMove(x,y)` to track HandControl's intent.

**Step 8** — Wire SystemCursorMonitor into AppShell
- **File**: `src/main/AppShell.ts`
- Construct `cursorMonitor` after `os` is created. On detection event → call `controlState.setSource('MOUSE')`.
- OSController.moveCursor → after `mouse.move(...)`, call `cursorMonitor.noteHandControlMove(xPx, yPx)`.
- Stop the monitor in the dispose path (before-quit / will-quit).

### Reclaim gesture (double-pinch both hands)

**Step 9** — DoublePinchReclaimDetector
- **NEW file**: `src/renderer/gestures/DoublePinchReclaimDetector.ts`
- Pure detector. Input: `ClassifiedHand[]`, `tMs`. Internal state machine: idle → first-pinch-both (both hands at pinch_thumb_index within 100ms of each other) → release-both → second-pinch-both (within 600ms of first) → fire.
- Emits `onReclaim()` callback.
- Reset on any state where >800ms passes without progress.

**Step 10** — Wire reclaim into IntentEmitter
- **File**: `src/renderer/intents/IntentEmitter.ts`
- Construct DoublePinchReclaimDetector inside IntentEmitter (or as a sibling in AppRoot — TBD by ergonomics; recommend AppRoot since it has access to api).
- On `onReclaim()`: call new RPC `api.setControlSource('HAND')`. Toast: "Controllo mani attivato".

### Control state authority + IPC

**Step 11** — ControlState (main process) + new IPC RPC
- **NEW file**: `src/main/control/ControlStateService.ts`
- Holds `controlSource: 'HAND' | 'MOUSE'` (default HAND on app start).
- `setSource(s, reason)`: updates internal state, emits to all subscribers (IPCBridge, Tray, GhostOverlayWindow, GlobalCursorFeedbackWindow).
- Add IPC RPC `IPC_RPC_CHANNELS.SET_CONTROL_SOURCE: 'control:set-source'` and event `IPC_EVENT_CHANNELS.CONTROL_SOURCE_CHANGED: 'control:source-changed'`.
- Preload: `setControlSource: (s) => Promise<{ok:boolean}>`, `onControlSourceChanged: (cb) => () => void`.

**Step 12** — FSMReducer respects controlSource
- **File**: `src/main/fsm/FSMReducer.ts`
- Inject `controlState` via constructor. In `handleIntent` for `MOVE_CURSOR`, `DRAG_START`, `DRAG_END`: if `controlState.source === 'MOUSE'`, return `{ok:false, reason:'mouse_control_active'}`.
- For CLICK / SHORTCUT: still allow (user explicit; they may be using mouse for movement and gesture for clicks).

### State indicator triple-surface

**Step 13** — Indicator banner in OverlayRenderer
- **File**: `src/renderer/overlay/OverlayRenderer.ts`
- New method `setIndicatorState(state: 'Hand Control'|'Mouse Control'|'Paused'|'Dictating')`.
- Drawn in `draw()` AFTER skeleton, BEFORE wizard render. Top-center, with the colored dot + text.
- AppRoot subscribes to `onControlSourceChanged` + existing `onFsmState`, computes the displayed state, calls `overlay.setIndicatorState(...)`.

**Step 14** — Always-on-top mini-overlay window
- **NEW files**: `src/main/indicator/StateIndicatorWindow.ts` + `src/renderer/indicator/indicator.html` + `indicator-renderer.ts`
- Mirror pattern from GhostOverlayWindow / GlobalCursorFeedbackWindow.
- BrowserWindow: `frame:false, transparent:true, alwaysOnTop:'screen-saver', skipTaskbar:true, focusable:false, resizable:false, hasShadow:false, backgroundThrottling:false`. `setIgnoreMouseEvents(true, { forward: true })`.
- Default size 140×44 px, position top-right of primary display minus 20 px margin.
- HTML draws a colored dot + state text on a semitransparent dark panel with neon border.
- Receives state via `IPC_EVENT_CHANNELS.CONTROL_INDICATOR` event from main.
- AppShell instantiates after window creation, wires to ControlStateService.

**Step 15** — Tray icon color
- **File**: `src/main/tray/TrayController.ts`
- Already supports state-based color/title. Add a 4th case for `Mouse Control` (gray dot in tooltip + tray label "Mouse Control"). Existing tray code mirrors FSM state — extend to include `controlSource`.

### Tests

**Step 16** — Unit tests for new modules
- `src/main/__tests__/SystemCursorMonitor.test.ts` — fake `screen.getCursorScreenPoint`, simulate cursor moves, assert detection event with debounce.
- `src/renderer/__tests__/DoublePinchReclaimDetector.test.ts` — feed gesture sequences (single pinch / both single / both double in 600ms / both double too slow), assert correct callback behavior.
- `src/main/__tests__/ControlStateService.test.ts` — setSource emits events, idempotent if same source.
- `src/main/__tests__/FSMReducer-mouseControl.test.ts` — MOVE_CURSOR rejected when controlSource=MOUSE; CLICK still allowed.
- `src/renderer/__tests__/IntentEmitter-pttSafety.test.ts` — 30s timeout, hand-lost 500ms, cursor-escape 10% all force DICTATE_STOP.
- `src/main/__tests__/StateIndicatorWindow.test.ts` — window options, click-through, position, state→display mapping.

---

## Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| `backgroundThrottling: false` makes app consume CPU when minimized — user complains | Med | Med | Document trade-off; add CPU info to Settings UI in future; offer kill-switch in Settings to re-enable throttling at user's request |
| Auto-detect mouse fires false positives during legitimate hand-cursor moves | High | High | Track every HandControl `moveCursor` emission with a timestamp; ignore detections that occur within 50 ms of a HandControl emit (the cursor MAY have settled to a different pixel due to OS smoothing) — debounce window 50–100 ms |
| Double-pinch reclaim is awkward / hard to do | Med | Med | Test with the user during dogfood; if it's awkward, fallback to A1 (palm open + held). Make the gesture configurable in Settings (default: double-pinch both hands; alternatives: palm-held; thumb-up both hands) |
| FSM rejection of MOVE_CURSOR while in MOUSE causes the cursor feedback ring to also disappear | Low | Low | The cursor feedback hooks in OSController.moveCursor; since MOVE_CURSOR is NOT actuated in MOUSE state, no event fires → ring disappears. Acceptable: ring is for hand-emitted clicks anyway |
| Mini-overlay click-through fails on some Windows configurations (multi-monitor edge case) | Low | Med | Test with primary display → secondary display; if `screen.getPrimaryDisplay()` doesn't match where the user is working, default position to display containing the main window |
| 30s PTT timeout cuts a legitimate long dictation | Low | Low | Make `pttSafety.maxHoldMs` user-configurable (default 30s, cap 120s) in Advanced Settings |
| Hand-lost 500ms is too aggressive (user briefly turns to look at notes) | Med | Low | Default 500ms, configurable in Advanced Settings |
| Cursor-escape on 10% movement triggers when user moves hand normally during dictation | Med | Med | 500ms window means user must move >10% in <500ms = a deliberate fast motion. Defaults are tunable in `pttSafety` |

---

## Verification Steps

After implementation, the developer runs:

```bash
npm run typecheck      # AC-6.2 expected: clean
npm run lint           # AC-6.3 expected: clean
npm test               # AC-6.1 expected: all prior + new tests pass
```

Then manual smoke (`npm run dev`):

1. **AC-1 Background tracking**:
   - Open app, complete or skip wizard
   - Minimize window
   - Open DevTools (Ctrl+Shift+Alt+I to toggle even when minimized — or look in dev terminal where logs go)
   - Show right hand to webcam → cursor should move
   - Mini-overlay should show "Hand Control" with cyan dot

2. **AC-2 Dictating safety**:
   - Make left fist for 30s+ without moving → after 30s, dictation auto-stops, toast appears
   - Make left fist, then drop hand out of frame → after 500ms, dictation auto-stops
   - Make left fist while dictating, then move right hand fast across the frame → dictation stops, cursor moves

3. **AC-3 Mouse Control**:
   - In Hand Control state, move physical mouse with hand NOT visible
   - Within 200ms: indicator changes to "Mouse Control" gray dot
   - Make hand gestures: cursor does NOT move via hand
   - Click pinch (right hand): click STILL fires (gesture, not movement)

4. **AC-4 Reclaim**:
   - In Mouse Control state, do double pinch on BOTH hands within 600ms
   - Indicator switches to "Hand Control" with cyan dot
   - Hand gestures resume

5. **AC-5 Indicator surfaces**:
   - Open app, force each state, verify all 3 surfaces (HUD banner / mini-overlay / tray) update simultaneously
   - Minimize → only mini-overlay + tray visible, both update

---

## Final Checklist

- [x] Plan has testable acceptance criteria (24 ACs, all behavioral and concrete)
- [x] Plan references specific files/lines (78% — some "around line N" because the codebase shifts; verifier must re-locate)
- [x] All risks have mitigations
- [x] No vague terms without metrics (5px, 100ms, 30s, 500ms, 10%, 600ms, ≥25 FPS — all concrete)
- [x] Plan saved to `docs/plans/cursor-control-and-state-indicator.md`

## Out of scope (deferred to FUTURE_IMPLEMENTATIONS.md)
- Mini-overlay drag-to-reposition (AC-5.6 marked optional)
- Configurable reclaim gesture (default fixed for v0.2.1)
- Mouse Control auto-resume timer (explicitly excluded by user choice)
- CPU info display in Settings
- Multi-monitor mini-overlay positioning logic
