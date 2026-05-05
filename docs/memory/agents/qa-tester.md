# qa-tester — Project Memory
_Initialized by memory-keeper on 2026-05-04._

## Session 2026-05-04 — TASK #2 TEST GATE on architecture
**Verdict: PASS** — proceed to TASK #3 (TASK #3 already in flight in parallel per pipeline plan).

**Files reviewed:**
- `src/shared/intents.ts` (206 lines) — 10 Intents + 4 reverse events + IntentAck.
- `src/shared/fsm.ts` (96 lines) — 6 states, FSM_TRANSITIONS, HOLD_THRESHOLDS_MS, COOLDOWNS_MS, WATCHDOG constants.
- `src/shared/ipc-channels.ts` (58 lines) — IPC_INTENT_CHANNELS (10), IPC_EVENT_CHANNELS (4), IPC_RPC_CHANNELS (4).
- `docs/ARCHITECTURE.md` — verified by grep.

**Structural checks (10/10 pass):**
1. 10 Intent schemas — all present as `z.literal` discriminators in `IntentSchema`.
2. Field constraints match PRD §11.8: x/y `.min(0).max(1)`, button `['LEFT','RIGHT']`, shortcut kinds 5-value enum, DictateAudioChunk `z.instanceof(ArrayBuffer)` + `sampleRate: z.literal(16000)` + `channels: z.literal(1)`.
3. 4 reverse-channel events: FsmStateEvent (with previous + reason), ToastShowEvent (level info|warn|error, message, optional durationMs), DictateResultEvent (explicit JSDoc INVARIANT: no transcript), SettingsUpdatedEvent.
4. 6 FSM states (IDLE, CURSOR, CLICKING, DRAGGING, DICTATING, PAUSED).
5. ipc-channels.ts: 10 intent + 4 event + 4 RPC channels.
6. ARCHITECTURE.md references all 18 §11 components (CameraCapture, HandTracker, GestureClassifier, OneEuroFilter, OverlayRenderer, IntentEmitter, PreloadBridge, IPCBridge, FSMReducer, OSController, STTService, PasswordFieldGuard, Watchdog, ShortcutGuard, SettingsStore, TrayController, AppShell, AppRoot — all hit by grep).
7. All 12 MUST-S references present (MUST-S-01..12 mapped to enforcing files in §7 table).
8. Both lint rules documented: `no-restricted-imports` for `@nut-tree-fork/nut-js` (§8.1) and `smart-whisper` (§8.2).
9. CSP includes `'wasm-unsafe-eval'` (script-src in §6).
10. `tsc --noEmit` DEFERRED — npm install in TASK #3 still pending; structural review of imports passed (only `zod` used as runtime dep, rest are stdlib types).

**Notable quality observations:**
- Privacy invariants documented inline at the contract layer (intents.ts header + DictateResultEvent JSDoc) — strong defense for MUST-S-04/05/DEC-016.
- Discriminated union at `IntentSchema` enables compile-time exhaustiveness in main FSM reducer.
- HOLD_THRESHOLDS_MS includes PAUSE_GESTURE (1500ms both-hands-open) and HAND_LOST_GRACE (500ms) — PRD §7.4 fully covered.
- Cooldowns are ms-based (DEC-008) not frame-based.

**Pinned for downstream gates:**
- Re-run `tsc --noEmit src/shared/*.ts` once TASK #3 finishes installing zod.
- TASK #4+ should verify FsmStateEvent emitters always populate `previous` and `reason` (currently required, not optional).
- ToastShowEvent.durationMs is optional; consumer (OverlayRenderer toast) needs default-fallback test.

_No sessions recorded yet._

## Pinned for next session
- Day-1 critical: Italian WER A/B `base` vs `small` (NFR-V-11), 50 utterances mixed IT/EN.
- Stuck-modifier monitor (AHK script) MUST run during 4 h dogfood; zero tolerance (DEC-007).
- 5 MVP shortcuts (Ctrl+C, Ctrl+V, Alt+Tab, Alt+Shift+Tab, Ctrl+Tab) >= 98% reliability (50 attempts each).
- 64x64 px click target hit rate >= 95% at 30 cm hand distance.
- False-positive clicks <= 1 per 10 minutes.
- Pinch-distance threshold (default 0.05) and palm-flick velocity threshold need empirical day-1 calibration on the user's setup.
- netstat verification: zero outbound packets in 1 h session.

## Session 2026-05-04 — AREA 8 final QA pass + release-readiness report
**Verdict: YELLOW** — ready for user dogfood with two cleanup items + one packaging run gating GREEN.

**Inputs reviewed:**
- `docs/PRD.md` §12 — all 7 ACs + 12 NFR-Vs.
- `docs/TASK_PLAN.md` — 66 tasks (33 COMPLETED, 17 PARTIAL, 1 DEFERRED, 14 PENDING pre-this-session).
- All 18 test files in `src/**/__tests__/` covering 190 tests.
- `docs/memory/PROGRESS.md` — Known Issues + Deferred lists.

**Automated checks executed:**
- `npm run typecheck` — exit 0.
- `npm run lint` — exit 0; 3 pre-existing warnings (non-blocking: 2 `as any` in CameraCapture test mocks, 1 unused `Coord` type in intents.ts).
- `npx vitest run` — **18 files / 190 tests passed**, 0 failed, 978 ms total.
- `npm run build:renderer` — exit 0; vite v5.4.21; 6 static-copy items.
- `npm run build:main` — exit 0; esbuild → main 167.8 KB CJS + preload 4.9 KB.
- `dist/renderer/` inspection — all required assets present and unhashed: index.html (1,825 B), assets/ (js+css+map), audio/pcm-worklet.js (1,862 B), mp/hand_landmarker.task (7.8 MB), mp/wasm/ 4 files (vision_wasm_internal{,nosimd}.{js,wasm}, ~22 MB total).

**Output:** `docs/QA_REPORT.md` — 7 sections: exec summary (verdict YELLOW), test-suite results, AC×coverage matrix (12/19 unit-covered, 7 deferred-to-user), task-plan status counts (33/17/1/14), 20-step user smoke script (S-1..S-20 mapping each AC and NFR-V to a numbered hardware test), 10 open issues categorized as MUST-FIX-BEFORE-V1 / FOLLOWUP-V1.1 / DOCUMENTATION-ONLY, recommended next actions in priority order.

**MUST-FIX-BEFORE-V1 items identified:**
1. `WHISPER_MODEL_HASHES = '__PENDING__'` in src/main/stt/STTService.ts — bake in actual sha256 after first download.
2. `model:download` IPC handler not wired (TASK #51) — Settings UI Download button currently throws unhandled-channel error; CLI workaround works.
3. `npm run package` not yet executed — required for NFR-V-8 user smoke (S-19).

**FOLLOWUP-V1.1:** nodejs-whisper fallback, AppShell handlerHolder indirection, emitFsmState monkey-patch, vitest jsdom switch.

**DOCUMENTATION-ONLY:** PasswordFieldGuard at safety/ vs ARCHITECTURE.md's security/ (path drift); Watchdog 200ms vs PRD §11.13 500ms (PRD should follow code; intentional override per Research C #2); unused `Coord` type.

**Task plan updates:** TASK #57, #58, #59, #60, #61, #62 each marked COMPLETED for the automated portion with explicit "live execution deferred to user smoke S-x" notes pointing to QA_REPORT.md §5.

**Gate decision:** YELLOW — proceed to user dogfood. GREEN gate flips once: (a) user runs S-1..S-20 with positive results, (b) Issue #1 + #2 resolved, (c) S-19 packaged-.exe smoke confirmed on a fresh Win 11 box.

## Pinned for next session
- After user S-5 completes once: pull computed sha256 from STTService log, paste into WHISPER_MODEL_HASHES, rebuild.
- After user S-16 completes: if Italian WER on `base` > 25 %, flip default to `small` in SettingsStore default.
- Re-run AHK stuck-modifier audit after every meaningful code change to OSController, FSMReducer, ShortcutGuard, Watchdog.

## Session 2026-05-04 — TASK #v2.87 / #v2.88 v0.2.0 final E2E suite update + TEST GATE
**Verdict: YELLOW** — ready for user dogfood with caveats. Gate PASS → proceed to TASK #v2.89 (devops packaged-.exe smoke).

**Inputs reviewed:**
- `docs/TASK_PLAN_v2.md` — 97 entries (95 numbered + 2 hyphenated gates) across 9 macro areas. Counts: 50 COMPLETED / 26 PARTIAL / 0 DEFERRED / 21 PENDING (all in AREA v2-9 release-gate).
- `CLAUDE.md` Current State (v0.2.0) — 5 capabilities (cursor mirror, calibration wizard, background+ghost, cursor feedback, gesture customization) + new shared types (`bindings.ts`, `settings-v2.ts`, `gestures.ts`).
- `docs/memory/ACTIVITY_LOG.md` — 6 prior v2 sessions (architect AREA v2-1, frontend-dev AREA v2-2/v2-3, backend-dev AREA v2-4/v2-5/v2-6).

**Automated checks executed 2026-05-04:**
- `npm run typecheck` — exit 0.
- `npm run lint` — exit 0; 3 pre-existing warnings (2 `as any` in `CameraCapture.test.ts`, 1 unused `Coord` in `intents.ts`) — unchanged since v0.1.0.
- `npx vitest run --reporter=basic` — **34 files / 513 tests passed**, 0 failed, 1.12 s. (v0.1.0 baseline 190 → +323 net new, 170 % growth.)
- `npm run build:renderer` — exit 0; 3 entries built (main 268 KB, ghost 2.36 KB, feedback 3.65 KB); 6 static-copy items.
- `npm run build:main` — exit 0; main 223.4 KB CJS + preload 12.4 KB.
- `dist/renderer/` inspection: index.html, ghost/ghost.html, feedback/feedback.html, assets/, audio/pcm-worklet.js, mp/* — all required entries present and unhashed.

**Output:** `docs/QA_REPORT_V2.md` — 8 sections:
1. Executive summary (verdict YELLOW + matrix).
2. Test suite results (per-area breakdown 50/4/39/35/35/79/38/34 tests across v2-1..v2-8).
3. TASK_PLAN_v2 status (50/26/0/21).
4. Per-feature acceptance coverage matrix (5 features, 18 AC fully covered + 5 deferred to user smoke).
5. User smoke script — USv2-01..USv2-33 (33 numbered manual tests grouped by feature: F1 mirror 3, F2 wizard 5, F3 background+ghost 7, F3-bis feedback 5, F4 customization 10, cross-feature 2, migration 1).
6. Open issues — 1 MUST-FIX-BEFORE-V0.2.0 (whisper hash bake — carried from v0.1.0), 8 FOLLOWUP-V0.3.0 (lazy whisper init, default-profile click rebind, composite-must-be-different-hands, ghost webcam thumbnail placeholder, ghost drag/resize deferred, auto-detect webcam re-prompt deferred, ML gestures deferred, auto-switch-by-foreground deferred, profile JSON filename sanitization), 3 DOCUMENTATION-ONLY (PasswordFieldGuard path drift, Watchdog 200ms vs PRD 500ms, unused Coord type).
7. Recommended next actions — priority order: user runs USv2-01..USv2-32 → user runs USv2-33 (migration) → bake whisper hash → devops .exe smoke #v2.89 → security re-audit #v2.91 → docs update #v2.93 → RELEASE GATE #v2.95.
8. Confirmation line.

**Task plan updates:** TASK #v2.87 → COMPLETED with full report reference. TASK #v2.88 (TEST GATE) → COMPLETED (PASS) — QA_REPORT_V2.md published; 513 ≥ 510 AC met; #v2.87 AC items all hold. Unblocks #v2.89 devops.

**Gate decision:** YELLOW — proceed to user dogfood + devops .exe packaging. GREEN gate flips when:
(a) user runs USv2-01..USv2-32 with PASS for each feature group;
(b) user runs USv2-33 with their actual v0.1.0 settings file → migration clean;
(c) `npm run fetch-whisper base` baked into both `WHISPER_MODEL_HASHES.base` and `EXPECTED_SHA256.base`;
(d) TASK #v2.89 .exe smoke GREEN on a fresh Windows 11 box;
(e) TASK #v2.91 security re-audit APPROVED;
(f) TASK #v2.93 docs update merged.

## Pinned for next session
- Track each USv2-NN result as user reports. Convert PARTIAL tasks to COMPLETED only after the matching USv2 passes.
- The 5 deferred AC are all hardware-dependent — no automated-only PASS path.
- electron-builder.config.cjs asarUnpack glob audit before TASK #v2.89: must include `dist/renderer/ghost/`, `dist/renderer/feedback/`, in addition to existing `dist/renderer/{audio,mp}/`.
- Profile-name filesystem sanitization (USv2-27 with profile name `con` / `aux` / slashes) — verify no crash on save dialog.
