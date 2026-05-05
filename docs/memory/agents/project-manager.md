# project-manager — Project Memory
_Initialized by memory-keeper on 2026-05-04._

## Pinned for next session
- v0.1.0 MVP shipped (191 vitest cases, 18 PRD §11 components, 12 MUST-S verified — 1 PARTIAL on whisper hash bake).
- v0.2.0 plan in `docs/TASK_PLAN_v2.md` — 95 tasks, 9 areas, 24 component+gate pairs, 1 RELEASE GATE.
- v2 contract is locked: `src/shared/bindings.ts` (DEC-027). v1 Intent contract is FROZEN — new actions flow through new RPC `actions:execute` (DEC-027).
- Order of execution (do NOT re-order without DEC):
  1. AREA v2-1 Foundation (architect locks bindings.ts as TASK #v2.1)
  2. AREA v2-2 Mirror — fixes the dogfood pain first (small)
  3. AREA v2-3 Calibration — so rest uses calibrated thresholds
  4. AREA v2-4 Background+Ghost
  5. AREA v2-5 Feedback
  6. AREA v2-6 Action Engine (backend)
  7. AREA v2-7 Binding Engine (renderer dispatcher)
  8. AREA v2-8 Editor UI (per-kind forms)
  9. AREA v2-9 Migration+QA+Release (RELEASE GATE at #v2.95)
- Highest-risk modules need claude-opus-4-6: bindings.ts, CalibrationWizard, GhostOverlayWindow+renderer, GlobalCursorFeedbackWindow+renderer, ActionExecutor, BindingDispatcher, ActionEditor.
- Security gates: TASK #v2.59 (pre-AREA-v2-7 audit on Action Engine attack surface), TASK #v2.91 (final v0.2.0 audit), TASK #v2.95 (RELEASE GATE).
- Out of scope for v0.2.0 (Fase 2 backlog): ML-trained custom gestures, foreground-window auto-detect for profile switching, arbitrary script/exe action, multi-user calibration, multi-monitor cursor mapping, webcam-change auto-recalibration.

---

## Session 2026-05-04 — Author TASK_PLAN_v2.md (Fase 1 v0.2.0)
**Goal:** Build the follow-up task plan after the v0.1.0 dogfood revealed 4 needs (cursor mirror, calibration wizard, background+ghost, gesture customization) plus 1 (cursor+click feedback). User had already gone through detailed planning and confirmed every design decision; plan must encode their choices verbatim — no re-asking.

**Inputs read:**
- `docs/TASK_PLAN.md` (v1, 66 tasks COMPLETED/PARTIAL — used as structural mirror).
- `docs/memory/CONTEXT.md`, `DECISIONS.md` (DEC-001..DEC-020), `ACTIVITY_LOG.md`, `PROGRESS.md` (current state of v1).
- `CLAUDE.md` (project-root — v0.1.0 baseline notes).
- The user's verbatim Fase 1 design: Feature 1 mirror behavior, Feature 2 5-step wizard, Feature 3 background+ghost+autolaunch, Feature 3-bis effects+colors+per-action-color, Feature 4 9-kind action model + composite + named profiles + import/export + reset + high-risk dialog.

**Output:**
- `docs/TASK_PLAN_v2.md` — 95 tasks, 9 macro areas. Every component task paired with HARD TEST GATE; every area ends with AREA CHECKPOINT; final RELEASE GATE at #v2.95.
- 8 new DECs DEC-021..DEC-028 in `docs/memory/DECISIONS.md`.
- `docs/memory/CONTEXT.md` focus updated.
- Activity log entry.

**Macro Areas (in execution order):**
1. v2-1 Foundation v2 (#v2.1-#v2.4) — architect locks `src/shared/bindings.ts` (ActionDescriptor + GestureBinding + BindingProfile + zod), backend extends SettingsStore + writes migrate.ts.
2. v2-2 Cursor Mirroring (#v2.5-#v2.8) — small, ships first.
3. v2-3 Calibration Wizard (#v2.9-#v2.20) — 5-step state machine on existing Canvas.
4. v2-4 Background + Ghost (#v2.21-#v2.34) — new GhostOverlayWindow + auto-launch + lifecycle events.
5. v2-5 Cursor Feedback (#v2.35-#v2.50) — new GlobalCursorFeedbackWindow + 5 effects + per-kind colors + sound.
6. v2-6 Action Engine (#v2.51-#v2.60) — OSController extensions + ActionExecutor + ActionLogger + SECURITY GATE.
7. v2-7 Binding Engine (#v2.61-#v2.70) — BindingDispatcher replaces hardcoded IntentEmitter switch; tray profile switcher.
8. v2-8 Editor UI (#v2.71-#v2.85) — Settings "Gesti" tab + ActionEditor (9 per-kind forms) + test mode + high-risk dialog + import/export + reset.
9. v2-9 Migration+QA+Release (#v2.86-#v2.95) — migration dogfood, full E2E suite, packaged .exe, security re-audit, docs, RELEASE GATE.

**Critical-path estimate:** ~13 agent-days serial; 6-8 days calendar with 2-3 parallel tracks.

**Notes for next runs:**
- Check that `src/shared/gestures.ts` extraction in TASK #v2.1 doesn't break the existing GestureClassifier import chain — it's a refactor, low-risk but verify in TEST GATE #v2.2.
- Panic-callsite count (DEC-007 = 5) must hold; if AppShell adds new shutdown paths in v2 (autoLaunch, ghost dispose, feedback dispose), verify count stays at 5 or open a DEC-029.
- DEC-016 transcript privacy is unchanged — no v2 module should log transcripts; verify in TASK #v2.91.
- whisper hash bake (MUST-S-09) is still PENDING from v0.1.0; if user runs fetch-whisper before v0.2.0 release, fold into TASK #v2.91 audit.

---

## Session 2026-05-04 — Author TASK_PLAN.md
**Goal**: Produce the complete `docs/TASK_PLAN.md` per Stage 6 / Component-First protocol with macro areas, single-component tasks, mandatory TEST GATEs, AREA CHECKPOINTs, and full IPC contract coverage (Tables A & B).

**Inputs read**:
- `docs/PRD.md` (full, all 1125 lines, §11 18 components incl. specs)
- `docs/memory/knowledge/research_complete.md`
- IPC Tables A (Renderer→Main, 10 Intents) + B (Main→Renderer, 4 reverse events) from user prompt

**Output**:
- `docs/TASK_PLAN.md` — 66 tasks across 8 macro areas, 33 TEST GATEs (component + sub-area), 8 AREA CHECKPOINTs.

**Macro Areas** (in execution order):
1. Project Foundation (#1-#14): architect, electron+ts, vite/esbuild, mediapipe vendoring, electron-builder portable .exe, CSP, lint boundaries.
2. Capture & Tracking (#15-#22): CameraCapture, HandTracker, GestureClassifier, OneEuroFilter.
3. Renderer UX (#23-#26): OverlayRenderer, IntentEmitter.
4. IPC Boundary (#27-#30): PreloadBridge, IPCBridge.
5. Main Authoritative Layer (#31-#46): OSController FIRST, then FSMReducer, Watchdog, ShortcutGuard, PasswordFieldGuard, SettingsStore, TrayController, AppShell.
6. Voice Dictation (#47-#52): MicCapture, STTService, model download.
7. Renderer AppRoot integration (#53-#56): AppRoot wiring + Settings UI.
8. QA & Release (#57-#66): AC suite, NFR suite, packaged .exe smoke, docs, security audit.

**Key sequencing decisions**:
- **OSController BEFORE FSMReducer**: stuck-modifier risk is highest; verify panicReleaseAll + the 5 callsites in isolation before reducer wires it.
- **PasswordFieldGuard BEFORE STTService integration**: ensures every paste path is guarded before any transcript exists in memory.
- **MicCapture in AREA 6** (not earlier): only meaningful once IPC boundary is up.
- **Italian WER A/B inside TASK #50** (TEST GATE for STTService): aligned with PRD NFR-V-11 day-1 verification.
- **Packaged .exe smoke deferred to AREA 8 (TASK #61)**: dev mode hides asar issues; smoke must be on a fresh box.

**IPC contract coverage**:
- Table A (10 Intents) appears as acceptance criteria in BOTH IntentEmitter (TASK #25), MicCapture (TASK #47, for DICTATE_AUDIO_CHUNK), AND IPCBridge (TASK #29) + FSMReducer (TASK #33).
- Table B (4 reverse events) appears in main emitters (IPCBridge fsm:state, STTService dictate:result, SettingsStore settings:updated, AppShell/Watchdog toast:show) AND renderer consumer AppRoot (TASK #53).
- Every TEST GATE checks the listed fields explicitly.

**Risks flagged in plan**:
- R-01 smart-whisper install: TASK #49 includes nodejs-whisper fallback path.
- R-02 stuck modifier: covered by OSController + Watchdog + ShortcutGuard each with their own TEST GATE.
- R-03 Italian WER: TASK #50 NFR-V-11 verification.
- R-04 packaged .exe: TASK #61 fresh-box smoke.
- R-05 false-positive clicks: AC-2 in TASK #57.

**Next agent**: architect — pick up TASK #1 (ARCHITECTURE.md + Intent zod schema + FSM types).

**Status**: COMPLETED.

---

## Session — 2026-05-04 — FUTURE_IMPLEMENTATIONS.md (Fase 2 backlog)

**Task**: Author the Fase 2 backlog document capturing all features deferred during the v0.2.0 planning conversation.

**Output**: `docs/FUTURE_IMPLEMENTATIONS.md` — 15 backlog tickets organized into 4 priority tiers.

**Tier breakdown**:
- **Tier A (4 tickets)** — likely-next-after-Fase 1, high-value/moderate-effort: A1 auto-switch profiles by foreground app, A2 voice dictation reliability, A3 multi-user calibration profiles, A4 hand-size auto-recalibration.
- **Tier B (4 tickets)** — strategic, high effort or high risk: B1 custom gesture training (ML), B2 marketplace for binding profiles, B3 execute_script ActionDescriptor, B4 scenario modes (presentations / DJ / kitchen).
- **Tier C (4 tickets)** — distribution / production-readiness: C1 macOS+Linux support, C2 code-signing + auto-update, C3 opt-in telemetry, C4 accessibility / large-text mode.
- **Tier D (3 tickets)** — nice-to-have polish: D1 stuck-modifier diagnostics overlay, D2 per-app manual labels, D3 webcam-change re-prompt.

**Each ticket includes**: Why Deferred (traces back to a DECISIONS.md decision), Scope (concrete deliverables), Acceptance Sketch (3–5 bullets), Effort Estimate, Dependencies on Fase 1 components, Risks.

**Cross-reference table** added at end mapping every ticket to the Fase 1 components it builds on (BindingProfile storage, BindingProfileEditor, IPC active-profile channel, Calibration storage, ModifierState manager, etc.) — gives the future-self a quick "what must be solid before I touch this".

**Closing recommendation** baked into the doc: re-read DECISIONS.md → dogfood Fase 1 ≥1 week → default order A1→A2→A3→A4 → write a TASK_PLAN_v3.md with the same area/component/TEST GATE/checkpoint structure as v2.

**Tone**: not a wishlist — every entry is a ready-to-pick-up backlog ticket with concrete scope and success criteria.

**Status**: COMPLETED.

**Next agent**: none from this task. The backlog now waits for Fase 1 to ship + dogfood week to complete; then project-manager picks up A1 and writes TASK_PLAN_v3.md.
