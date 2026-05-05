# Current Context
**Session date:** 2026-05-04
**Focus:** Fase 1 v2 features (4+1) — v0.2.0 planning complete. TASK_PLAN_v2.md authored: 95 tasks across 9 macro areas (Foundation v2 → Cursor Mirror → Calibration Wizard → Background+Ghost → Cursor Feedback → Action Engine → Binding Engine → Bindings Editor UI → Migration+QA+Release). Current task: TASK #v2.1 (architect locks `src/shared/bindings.ts` — ActionDescriptor + GestureBinding + BindingProfile + zod schemas). 8 new design decisions DEC-021..DEC-028 recorded.
**Prior baseline:** v0.1.0 MVP shipped — 191 vitest cases green, 18 PRD §11 components present, 12 MUST-S all hold (1 PARTIAL on whisper hash bake). v1 plan `docs/TASK_PLAN.md` is COMPLETED/PARTIAL; v2 plan in `docs/TASK_PLAN_v2.md` extends without regressing v1 gates.

## Active Threads
- AREA 1 build/CSP/asset pipeline is wired end-to-end. `npm install → fetch-mediapipe → build:renderer → build:main` is green; `npm run package` not yet exercised (deferred to AREA 8).
- TASK_PLAN statuses for #4..#13 updated. Three deferred items (TASK #4 live window, TASK #10 packaging, TASK #12 CSP behavioral) are documented as "user smoke-test" and "AREA 8".
- 18 components from PRD §11 must each map to at least one task; OSController, FSMReducer, STTService, and Watchdog are the highest-risk integrations.
- Italian WER A/B (NFR-V-11) is the highest-priority day-1 verification — it determines whether `base` ships as default or `small` does.

## Open Questions
- Will `smart-whisper` build cleanly against the chosen Electron/Node ABI? Decision deferred to first install run.
- What is the empirical pinch-distance threshold for the user's hand at 30–60 cm? Calibration on day 1.
- Default cheatsheet visibility on subsequent runs (FR-U-01) — currently assumed "persisted-hidden after first ack." Confirm with user during dogfood.

## Notes for Specific Agents

### For architect:
- IPC schema is locked in PRD §7.3 + §11.8 — any change requires a new DEC entry.
- FSM states are mutually exclusive (PRD §7.1). PAUSED wins over DICTATING on simultaneous "both hands open" (FR-V-10, ASSUMED).

### For backend-dev:
- OSController is the SINGLE allowed importer of `nut-js`. Plan an eslint rule (`no-restricted-imports`) early.
- `panicReleaseAll()` MUST be wired into 5 callsites — see DEC-007.
- `smart-whisper` first; `nodejs-whisper` documented fallback if the native build fails.
- All STT IPC events return `{success, error?}` only — NEVER the transcript text (DEC-016).

### For frontend-dev:
- Vendor MediaPipe wasm (SIMD pair only at runtime, ~11 MB) + `hand_landmarker.task` model under `dist/renderer/mp/`.
- `FilesetResolver.forVisionTasks(<local URL>)` — filenames must NOT be renamed/hashed.
- Inline OneEuroFilter (~30 lines), no npm dep. mincutoff=1.0, beta=0.007, dcutoff=1.0.
- GPU delegate first, CPU fallback on `createFromOptions` reject.
- HandConnect aesthetic: neon skeleton, particle effects, Web Audio click sounds.

### For qa-tester:
- Day-1 critical: Italian WER A/B `base` vs `small` over 50 utterances mixed IT/EN.
- Stuck-modifier monitor script (AHK) MUST run during 4 h dogfood — zero tolerance.
- 5 MVP shortcuts at >= 98 % reliability (50 attempts each).
- 64x64 click target hit rate >= 95 % at 30 cm.
- False-positive clicks <= 1 per 10 minutes.

### For security:
- 12 mandatory MUSTs from Stage-3 are encoded in PRD §11. Treat each as a verification gate.
- Renderer has NO network access (CSP). Only `'wasm-unsafe-eval'` is added to `script-src`.
- zod-validate every IPC handler. Renderer is untrusted.
- Password-field guard via `koffi` Win32 calls (`GetForegroundWindow`, `GetClassNameW`, `GetWindowLongPtrW`).

### For devops:
- electron-builder portable Win-x64 target. asarUnpack: nut-js native, smart-whisper native, MediaPipe wasm/.task, whisper-models.
- No code signing in MVP. SmartScreen warning accepted.
- Zero outbound network in production build — verified via netstat in dogfood.

### For documenter:
- HandConnect aesthetic references should be cited but the project is NOT a fork — it borrows visuals only. Make this distinction clear in any user-facing doc.
- Cheatsheet HUD content lives in code; do not duplicate in markdown.

### For code-mapper:
- 18 components in PRD §11 are the spine of the dependency graph. Map them as the first session.
- Single allowed importer of `nut-js` is OSController — flag any other import as a violation.

### For integration-validator:
- IPC Intent contract is the canonical interface. Validate every renderer emit against the zod schema in §11.8.
- panicReleaseAll() callsite count (5) is testable — count import sites in CI.

### Session focus 2026-05-04 — AREA v2-7 Gesture Binding Engine (dispatch layer)
- DELIVERED: BindingDispatcher (renderer), `action:execute` + `profile:set-active` IPC RPCs, Tray "Profilo gesti" radio submenu, AppRoot wiring, 49 new unit tests; 474/474 green; typecheck + lint clean.
- DESIGN PRINCIPLE confirmed in code: PTT / PAUSE_TOGGLE / MOVE_CURSOR / DRAG_* / CLICK stay on the IntentEmitter → FSMReducer path (safety-critical, not user-rebindable). Everything else flows through BindingDispatcher → ActionExecutor.
- Renderer NEVER imports `electron` or `@nut-tree-fork/nut-js`. The dispatcher's only external surface is `deps.executeAction(action)` which goes through the preload bridge.
- Fase 1 limitation: rebinding pinch_thumb_index R / pinch_thumb_middle R to a non-click action fires BOTH the FSM click and the new action. v2-8 editor must warn the user. The dispatcher's default-profile click-dedup prevents the easier case (default profile → double-click).

### Pinned for AREA v2-8 (Bindings Editor UI)
- Editor uses `window.handcontrol.setActiveProfile(id)` (NOT settings:set patch) — server-side validates id and emits `settings:updated` which the dispatcher consumes within 1 frame.
- Editor MUST gate save on `highRiskAcknowledged: true` for bindings whose action is a shortcut matching `HIGH_RISK_SHORTCUTS` in `@shared/bindings` — the dispatcher does NOT enforce this.
- Editor MUST cap profile.bindings at 60 (zod schema rejects more) and enforce profile name length 1..60.
- "Reset default" button → `setSettings({ bindingProfiles: makeDefaultBindingProfiles(), activeProfileId: DEFAULT_BINDING_PROFILE_ID })`.
- Profile JSON import path MUST run `BindingProfile.parse(json)` before persisting; BindingDispatcher trusts the active profile coming from validated SettingsV2.
