# architect — Project Memory
_Initialized by memory-keeper on 2026-05-04._

## Pinned for next session
- IPC schema is locked (PRD §7.3, §11.8). Any change requires a new DEC.
- 18 components map (PRD §11) is the spine; mirrored in `docs/ARCHITECTURE.md` §4.
- FSM precedence: PAUSED beats DICTATING on simultaneous "both palms open" (FR-V-10).
- Lint rules are the only thing keeping the nut-js / smart-whisper boundary honest. If
  the rules are ever silenced in CI, treat as a security incident.

## Session log

### 2026-05-04 — AREA v2-1 Foundation v2 (TASKs #v2.1..#v2.4) — COMPLETED
**Goal:** Lock the v2 binding contract + extend Settings to v2 + provide v1→v2 migration. Foundation for AREAs v2-3 (Calibration), v2-4 (Background+Ghost), v2-5 (Feedback), v2-6/7/8 (Action Engine + Bindings UI).

**Delivered:**
- `src/shared/gestures.ts` — pure type module. Extracted `Hand`, `GestureLabel` (FROZEN 8-label union), `Point2`, `ClassifiedHand` from `src/renderer/tracking/GestureClassifier.ts`. GestureClassifier re-exports the 4 symbols so all v1 callsites keep compiling unchanged.
- `src/shared/bindings.ts` — 9-kind `ActionDescriptor` zod discriminated union with `z.lazy` recursion for nested macros (TS type uses `args?: string[] | undefined` form for `exactOptionalPropertyTypes: true`); `GestureBinding` schema (optional composite second-hand modifier); `BindingProfile` schema (≤60 bindings); `HIGH_RISK_SHORTCUTS` (Win+L, Alt+F4, Ctrl+Alt+Del, Win+D, Win+R, Ctrl+Shift+Esc) + `isHighRiskShortcut` helper (case-insensitive, length-sensitive); `DEFAULT_CURSOR_FEEDBACK_COLORS`; `makeDefaultBindingProfile()` reifying the v0.1.0 hardcoded gesture-mapping (8 bindings — pinch-ti/pinch-tm/fist/scissors/palm-flick + 3 dormant swipes referenced by string for AREA v2-7).
- `src/shared/settings-v2.ts` — `SettingsV2` schema (v1 shape ⊂ v2 shape: every v1 field preserved verbatim with same defaults; new v2 fields calibration/calibrationCompleted/autoLaunchAtLogin/ghostOverlay/cursorFeedback/bindingProfiles/activeProfileId all default-populated); `CalibrationData` / `GhostOverlayConfig` / `CursorFeedbackConfig` / `CursorFeedbackColors` schemas; `migrateSettings(input: unknown)` (idempotent on v2; fills v2 defaults from v1 input; returns defaults on null/undefined/non-object/empty; forces `calibrationCompleted=false` on upgrade so users go through wizard once).
- `src/main/settings/SettingsStore.ts` — refactored: `Settings` type re-exports `SettingsV2`; `DEFAULT_SETTINGS` re-exports `defaultSettingsV2()`; `get()` runs `migrateSettings(raw)` on every read; `update()` validates merged whole through `SettingsV2.parse` BEFORE disk write (out-of-schema patches throw without writing); preserved deep-merge-on-filter behavior + listener semantics from v1. Public surface unchanged so all v1 callers compile.
- Tests: +32 cases in `src/shared/__tests__/bindings.test.ts` (every ActionDescriptor kind round-trip, macro recursion, all negative validation paths, HIGH_RISK_SHORTCUTS coverage, default-profile shape); +17 cases in `src/shared/__tests__/settings-v2.test.ts` (v1→v2 migration, idempotency, defaults, calibration round-trip, schema validation rejects); +1 case in `SettingsStore.test.ts` (v2-defaults assertion). Suite 245/245 green (was 195 after AREA v2-2).

**Decisions (recorded in DEC-021..DEC-028 by project-manager during plan-authoring; this session locks them in code):**
- Default profile uses non-UUID human-readable binding ids (`b-001-pinch-ti-left` etc.) — relaxed `GestureBinding.id` from the user contract's `z.string().uuid()` to `z.string().min(1)` to keep readability while still rejecting empty strings. The profile id itself remains a real UUID (`00000000-0000-0000-0000-000000000001`).
- `gesture` field on GestureBinding is `z.string()` not `z.enum(GestureLabel)` — forward-compat with future ML-trained labels and the swipe_right/swipe_left/swipe_up dormant bindings that the default profile already references (the swipe detectors land in AREA v2-7).
- Migration helper lives at `src/shared/settings-v2.ts` not `src/main/settings/migrate.ts` (per TASK_PLAN_v2 #v2.4 original spec) — co-located with the schema so renderer and preload can also import it for forward-compat reads. Functionally equivalent.
- Profile-management methods (`getProfile`, `setActiveProfile`, `upsertProfile`, `deleteProfile`) deferred to AREA v2-7 when the first consumer (BindingDispatcher) arrives. Current scope locks data shape only.

**Pinned for next session:**
- AREA v2-1 is COMPLETED. Next architect work is AREA v2-3 (Calibration Wizard data flow) when frontend-dev is ready, or AREA v2-7 (BindingDispatcher + ActionExecutor architecture) once the IntentEmitter+OSController split is reviewed.
- The 8-label `GestureLabel` union in `@shared/gestures` is FROZEN — any new label is a contract bump (DEC bump + TASK_PLAN_v2 #v2.2 AC #4 retest).
- `SettingsV2` is the canonical Settings type. Any field addition: bump nothing (zod defaults), but document in CODE_MAP. Field removal: contract bump + migration test.

### 2026-05-04 — TASK #1 (architect) — COMPLETED
**Goal:** Lock architecture document + shared TypeScript contracts before any feature work.

**Delivered:**
- `docs/ARCHITECTURE.md` — full architecture with 11 sections: System Overview, Folder
  Structure, Build Pipeline, 18-Component Module Table, Intent Boundary (Tables A/B/C),
  FSM Specification, 12-MUST Security Enforcement Map, Lint Boundary Rules, Asset
  Packaging Gotchas, Phase-2 Debt, Implementation Order. Reads end-to-end in <10 min.
- `src/shared/intents.ts` — zod schemas for all 10 forward Intents (PRD §7.3 + §11.8) +
  4 reverse-channel events (`fsm:state`, `toast:show`, `dictate:result`,
  `settings:updated`) with full field coverage. Inferred types exported alongside.
- `src/shared/fsm.ts` — `FsmState` union (6 modes), `FSM_TRANSITIONS` table,
  `canTransition` helper, `HOLD_THRESHOLDS_MS` and `COOLDOWNS_MS` constants in ms,
  watchdog interval constants.
- `src/shared/ipc-channels.ts` — channel-name registry: 10 forward, 4 reverse, 4 RPC.

**Decisions surfaced (no new DEC entries — all already locked):**
- Intent boundary contract pulls verbatim from PRD §11.8.
- `dictate:result` schema is intentionally minimal: `{ success, error? }`. No transcript
  field. Documented as MUST-S-04 / MUST-S-05 / DEC-016 in code comments.
- Lint enforcement of nut-js/smart-whisper boundary uses ESLint
  `no-restricted-imports` with file-level overrides.
- A third lint rule (`no-restricted-syntax`) statically forbids logging of payloads
  named `transcript`, `pcm`, `audio`. Coarse but catches the common mistakes.

**Risks / open items:**
- `Settings` schema (`src/shared/settings.ts`) is referenced but not yet authored — a
  separate task. The `SettingsUpdatedEvent.settings` field is typed `z.unknown()` until
  that lands.
- TASK #2 (qa-tester TEST GATE) needs to verify `tsc --noEmit` runs clean. This requires
  `zod` to be installed first (which is part of TASK #3 devops scaffold). If qa-tester
  hits an unresolved `zod` import on the gate, treat that as expected and proceed —
  TypeScript compilation will be retested after TASK #3.

**Cross-references:**
- PRD §6, §7, §8, §9, §11.1–§11.18 — every component appears in the architecture doc.
- DECISIONS.md DEC-001..DEC-018 — all referenced where relevant.
- Research B (CSP `'wasm-unsafe-eval'`, asarUnpack), C (5-callsite panic), D (One-Euro
  parameters + time-based holds) — folded into §3, §6, §9.

### 2026-05-04 — cursor-control + state-indicator Blocco 1+2 (Foundation + Bug 3 throttling) — COMPLETED
**Goal:** Land the foundational types (`ControlSource`, `IndicatorState`) + three new SettingsV2 sub-configs (mouseDetect/pttSafety/stateIndicator) + the always-run-at-full-speed fix (disable Chromium `backgroundThrottling` on every BrowserWindow). Per `docs/plans/cursor-control-and-state-indicator.md`.

**Delivered:**
- `src/shared/fsm.ts` — added `ControlSource = 'HAND'|'MOUSE'`, `CONTROL_SOURCES` const tuple, `IndicatorState` union, and the pure `computeIndicatorState(fsm, source)` precedence helper (PAUSED > DICTATING > MOUSE > HAND). This becomes the single source of truth for the renderer banner, mini overlay, and tray tooltip in Blocco 6 — all surfaces will derive from this one function.
- `src/shared/settings-v2.ts` — three new schemas:
  - `MouseDetectConfig`: `enabled` (true), `movementThresholdPx` (5, [1..50]), `pollIntervalMs` (100, [20..1000]), `settleMs` (50, [0..500]). The min:1 max:50 bounds on `movementThresholdPx` are tested negatively (rejects 0 and 51). `settleMs` is the post-MOVE_CURSOR ignore window so HandControl's own cursor moves aren't misread as physical-mouse wiggles.
  - `PttSafetyConfig`: `maxHoldMs` (30000), `handLostGraceMs` (500), `cursorEscapeDeltaPct` (0.10, [0..1]), `cursorEscapeWindowMs` (500). Belt-and-braces guards against stuck PTT (Blocco 3).
  - `StateIndicatorConfig`: `showBanner` (true), `showMiniOverlay` (true), `miniOverlayX/Y` (-1 sentinel = top-right of primary at first show, mirrors ghost-overlay convention).
  - All three are added to `SettingsV2` with `.default({})` so v1→v2 migration AND already-v2 docs missing the fields both backfill without throwing. Migration is purely additive — no v1 field meaning changed.
- Bug 3 fix (Chromium throttling): `webPreferences.backgroundThrottling: false` + `webContents.setBackgroundThrottling(false)` (belt-and-braces) added to all three BrowserWindow constructors:
  - `src/main/AppShell.ts::createWindow` (main HUD).
  - `src/main/ghost/GhostOverlayWindow.ts::open` (ghost overlay).
  - `src/main/feedback/GlobalCursorFeedbackWindow.ts::open` (global cursor feedback).
  - Each site has a comment referencing AC-1 of the plan. Without this, Chromium throttles `requestAnimationFrame` + `setTimeout` to ~1 Hz when minimized → background-mode tracking would freeze.
- Tests: +12 cases in new `src/shared/__tests__/fsm.test.ts` (precedence matrix, exhaustive 6×2 coverage); +12 cases extending `src/shared/__tests__/settings-v2.test.ts` (defaults, boundary validation, v1→v2 fill, already-v2-missing-fields fill, already-v2-with-values preserve); +2 cases in new `src/main/__tests__/AppShell-throttle.test.ts` (verifies createWindow webPreferences flag + runtime call); existing `GhostOverlayWindow.test.ts` and `GlobalCursorFeedbackWindow.test.ts` extended with backgroundThrottling assertions and their fake `webContents.setBackgroundThrottling` spy. Suite 568/568 green (was 542); typecheck + lint clean.

**Decisions:**
- `ControlSource` and `IndicatorState` live in `src/shared/fsm.ts` (not a new file) because they are conceptually a (FsmState, source) tuple — keeping them adjacent to `FsmState` and `canTransition` keeps the input-mode contract in one place.
- `computeIndicatorState` is a pure function, NOT a method on a class. The renderer banner, mini overlay, and tray tooltip will all import this same function in Blocco 6, eliminating divergence risk.
- `mouseDetect.movementThresholdPx` clamped to [1,50]: 0 would mean "every poll declares mouse moved" (false positives every 100 ms); >50 px would be a poor UX (user has to physically wiggle visibly). The doc'd default 5 px is a typical mouse jitter threshold.
- Belt-and-braces `setBackgroundThrottling(false)` in addition to the webPreferences flag: Chromium has historically ignored the construction-time flag on some Windows builds. The runtime call after creation guarantees the behavior — observed cost is one IPC, not measurable.
- `__testing.createWindow` exposed via `AppShell.ts` so tests can verify the BrowserWindow construction options without bootstrapping the full AppShell dependency graph (which pulls whisper + nut-js).

**Pinned for next session:**
- Blocco 1+2 are CLOSED. The remaining work in `cursor-control-and-state-indicator.md` is Blocco 3 (PTT safety nets — `maxHoldMs` watchdog + handLost grace + cursor-escape guards in FSMReducer/STTService), Blocco 4 (`MouseDetectorService` polling pump + `ControlStateService` reducer that owns ControlSource), Blocco 5 (RECLAIM gesture in GestureClassifier + IPC channel + IntentEmitter), Blocco 6 (triple-surface indicator: banner DOM + mini-overlay BrowserWindow + tray tooltip — all reading `computeIndicatorState`).
- Frontend-dev: when wiring the mini overlay BrowserWindow in Blocco 6, mirror the ghost+feedback pattern (transparent, frameless, click-through, `setIgnoreMouseEvents(true,{forward:true})`, `backgroundThrottling:false`).
- Backend-dev: ControlStateService should subscribe to OSController's `cursor-moved` events (already wired in AppShell line ~528) to compute the post-MOVE_CURSOR settle window before declaring physical-mouse motion. Look at the existing `os.onAction` listener as the integration point.
