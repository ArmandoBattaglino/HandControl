# documenter — Project Memory
_Initialized by memory-keeper on 2026-05-04._

## Pinned for next session
- HandControl borrows visuals from HandConnect (neon skeleton, particle effects). It is NOT a fork — make this distinction explicit in any user-facing doc.
- Cheatsheet HUD content lives in code (`src/renderer/overlay/OverlayRenderer.ts`); `docs/GESTURE_CHEATSHEET.md` is the parallel single-source-of-truth — keep both in sync if either changes.
- App UI is English-only. Only the dictation INPUT is multilingual (Italian + English).
- `WHISPER_MODEL_HASHES` (in `src/main/stt/STTService.ts`) and `EXPECTED_SHA256` (in `scripts/fetch-whisper.mjs`) are still `__PENDING__` placeholders. They must move together when first pinned.
- Real screenshot for `README.md` is not yet captured — the `./docs/screenshot.png` path is a placeholder.
- README + docs/README + CONTRIBUTING + LICENSE are now the GitHub-ready entry surface. If the user asks for an MIT flip, edit LICENSE + the README "license-UNLICENSED" badge URL + the README "License" paragraph in lockstep — three edits, one commit.
- Test count is **695** at the time of the public-push pass (39 vitest spec files). The README badge `tests-695%20passing-brightgreen` is hand-baked, not CI-dynamic. Bump the badge URL whenever the count moves.
- README links `docs/SECURITY_AUDIT_V2.md` and `docs/QA_REPORT_V2.md` as if they exist (they do). Don't break those links by renaming the v2 reports.

## Sessions

### 2026-05-04 — Public-GitHub-push doc indexing pass (v0.2.0)

**Inputs read:**
- Existing `README.md` (v0.2.0 content) — the prior version was an internal dev-style README with full "What's new in v0.2.0", folder layout, per-module test count table, etc. Decided to REPLACE rather than refine because the user explicitly asked for a polished GitHub landing page (hero header + badges + 5-bullet feature list + 3-command quick start) — the prior version was too long for that role.
- `package.json` — verified `fetch-mediapipe` (line 15) and `fetch-whisper` (line 16) scripts already exist; no script-field changes required. Bumped `version` 0.1.0 → 0.2.0 (only line 3 changed).
- `docs/QA_REPORT_V2.md` (lines 1-50) — confirmed verdict YELLOW; verdict surfaced in README "Status" block and CONTRIBUTING manual-smoke section.
- `docs/memory/ACTIVITY_LOG.md` (top entries) — confirmed test count = 695 from the most recent debugger lag-when-minimized fix entry. Used 695 throughout README + docs/README + CONTRIBUTING + DOC_STATUS.
- `docs/memory/DOC_STATUS.md` (full file) — used as the source of truth for which docs are UP TO DATE vs PENDING. Rewrote it for the new artifacts.
- `docs/memory/agents/documenter.md` (this file) — for session-format conventions.
- `CLAUDE.md` (project root, full file) — for the "Common dev tasks" pointers used in docs/README.md "How do I…" section.
- `docs/` directory listing — confirmed all referenced doc files exist (PRD, ARCHITECTURE, EXECUTION_PLAN, TASK_PLAN, TASK_PLAN_v2, FUTURE_IMPLEMENTATIONS, GESTURE_CHEATSHEET, QA_REPORT, QA_REPORT_V2, SECURITY_AUDIT, SECURITY_AUDIT_V2, plans/{cursor-control-and-state-indicator,minimize-control-fix,cursor-smoothness-optimization}.md, memory/{PROJECT,PROGRESS,CONTEXT,CHANGELOG,DOC_STATUS,ACTIVITY_LOG,DECISIONS,CODE_MAP}.md, memory/agents/, memory/knowledge/INDEX.md). Did NOT find `wizard-render-fix.md` under plans/ — the only plans there are cursor-control-and-state-indicator, minimize-control-fix, cursor-smoothness-optimization. Updated docs/README.md plans table to match reality (omitted the non-existent wizard-render-fix entry the brief had suggested).

**Outputs:**

1. **`README.md`** (rewritten as polished GitHub landing). Sections in order: title + 1-line tagline ("Control Windows with hand gestures and voice. Webcam-only. 100% offline."); 8 shields.io static badges (tests-695-passing-brightgreen, typecheck-clean, lint-clean, platform-Windows-11-0078D4, made-with-Electron-30-47848F, TypeScript-5-3178C6, license-UNLICENSED-lightgrey, version-v0.2.0-blueviolet); Demo section with `docs/screenshot.png` placeholder image + 2-paragraph description (skeleton overlay / pinch click / closed-fist PTT / F1-F2-ESC / ghost overlay); 5-bullet "What it does" with emoji prefixes (🖱️ cursor+click, 🎤 IT/EN voice dictation, ⚙️ customizable bindings + profiles + import/export, 👁️ background mode + ghost overlay, 🔒 100% offline + zero telemetry); Quick Start with the exact 3-command sequence the user asked for (`git clone https://github.com/ArmandoBattaglino/HandControl` + `cd HandControl` + `npm install` + `npm run fetch-mediapipe` + `npm run fetch-whisper` + `npm run dev`) followed by an "Other useful commands" mini-table with build/start/package/typecheck/lint/test; First-launch calibration callout; System requirements table (OS / Node / camera / mic / RAM / GPU); Documentation index TABLE with 3 audience groupings (For users / For developers / For contributors); Tech-stack table + 3 trust-boundary lint rules listed underneath; Roadmap (4 tiers, links to FUTURE_IMPLEMENTATIONS.md); Privacy & security 7-bullet block with link to SECURITY_AUDIT_V2 §3; Status block (v0.2.0 / 695 tests / typecheck / lint / 18-of-23 AC); License section (UNLICENSED + LICENSE link); Credits with attribution links incl. Casiez 1€ Filter. Tone friendly-but-technical, English-only main copy.

2. **`docs/README.md`** (NEW central documentation hub). Top of file has `[← back to project root](../README.md)` breadcrumb. Navigation in 5 grouped tables: 📘 Product (PRD / GESTURE_CHEATSHEET / FUTURE_IMPLEMENTATIONS), 🏗️ Architecture (ARCHITECTURE / EXECUTION_PLAN / CODE_MAP / DECISIONS), 📋 Plans (TASK_PLAN v0.1.0 completed / TASK_PLAN_v2 v0.2.0 completed / 3 plans/* files including cursor-smoothness-optimization marked Pending), ✅ Quality (QA_REPORT v1 + QA_REPORT_V2 v2 + SECURITY_AUDIT v1 + SECURITY_AUDIT_V2 v2 — all 4 with status notes), 🧠 Memory & Knowledge (PROJECT / PROGRESS / CONTEXT / CHANGELOG / DOC_STATUS / ACTIVITY_LOG / agents/ dir / knowledge/INDEX.md). Quick Reference "How do I…" 10-question pointer set linking CLAUDE.md playbooks (add gesture / change threshold / add ActionDescriptor kind / add IPC RPC / settings schema bump / Whisper hash bump) + ARCHITECTURE §6/§7 + SECURITY_AUDIT_V2 §3 + agents/ + QA_REPORT_V2 §5. "Where does X live?" 10-pointer block to src paths (intents.ts, bindings.ts, settings-v2.ts, gestures.ts, fsm.ts, ipc-channels.ts, OSController.ts, STTService.ts, FSMReducer.ts, AppRoot.ts). Versioning summary v0.1.0 (18 / 191) → v0.2.0 (+24 / 695 / 5 features F1-F4 + F3-bis). Contributing summary with the 4 mandatory rules pointing at CONTRIBUTING.md.

3. **`CONTRIBUTING.md`** (NEW root). Sections: Setup (Win11 x64 + Node 20+ note about native deps being Win-only); Code style (TS strict, ESLint, three trust-boundary lint rules + the renderer's `window.handcontrol.*` rule, no `console.*` of transcript/pcm/audio, single-source-of-truth shared contracts under src/shared, performance.now() not frame counts, inline OneEuroFilter); Test requirements (vitest 695, no skipped tests, no weakened assertions, privacy canary scan pattern from ActionExecutor.test.ts, IPC zod-validate test, run `typecheck → lint → test → build` before pushing); Privacy invariants (transcripts never persisted with reference to MUST-S-05/DEC-016, no raw frames cross IPC, no mic without explicit gesture + buffers cleared on release, ActionLogger logs len=N / basename / hostname / step-kinds-only, no telemetry + CSP `connect-src 'self'`, no inline secrets, AppRoot privacy guard pattern reuse); Commit conventions (Conventional Commits with 5 examples in the actual project shape — `feat(bindings)`, `fix(tracking)`, `refactor(fsm)`, `test(action-executor)`, `docs(readme)` — keep summary under 72 chars, body explains why not what, DEC-NNN footer convention); Manual smoke tests (pointer to QA_REPORT_V2 §5 USv2-01..USv2-33 with the 4 categories that can only be human-verified at a webcam); What NOT to send a PR for (multi-platform per DEC-001, online features per DEC-002/DEC-016, trust-boundary loosening, UI overhauls); Need help? (CLAUDE.md per-task playbooks, ARCHITECTURE.md folder/IPC/MUST-S map, agents/ as design diary).

4. **`LICENSE`** (NEW root). 3-line content exactly as the brief specified: "HandControl is currently UNLICENSED. / Contact the maintainer for licensing inquiries. / / (c) 2026 Armando Battaglino". README links to it; flipping to MIT later is a one-file edit + two README updates.

5. **`package.json`**. Single edit: `version` 0.1.0 → 0.2.0 (line 3). Verified scripts.fetch-mediapipe (line 15) + scripts.fetch-whisper (line 16) already present — no script-field additions needed. Decided to bump version because the user said "HandControl v0.2.0" and the QA report + memory all confirm v0.2.0 is feature-complete; mismatched package.json would show v0.1.0 in `npm` metadata after publish.

6. **`docs/memory/DOC_STATUS.md`** (rewritten). Bumped Last-updated stamp to "after public-GitHub-push doc indexing pass". Status table now lists README + docs/README + CONTRIBUTING + LICENSE + package.json all UP TO DATE with notes describing the rewrite/creation. Doc Debt block kept the screenshot.png + WHISPER hash bake items + new LICENSE-flip-to-MIT note. Stale Sections Watch cleared.

7. **`docs/memory/ACTIVITY_LOG.md`**. Single new top row appended summarising all 6 outputs above. Entry follows the existing per-task table format (Date / Agent / Activity / Output).

8. **`docs/memory/agents/documenter.md`** (this file). Pinned-for-next-session block extended with 3 new bullets (LICENSE flip = 3 edits in lockstep / 695 badge is hand-baked / don't rename V2 reports). New session entry appended with full Inputs / Outputs / Decisions / Verification structure.

**Decisions:**
- Used 695 as the test count from the most recent ACTIVITY_LOG entry (debugger's lag-when-minimized fix), per explicit user instruction in the brief ("For tests: `tests-695%20passing-brightgreen`"). The QA_REPORT_V2 still says 513 from the v2.87 gate; this is reconciled because tests grew through subsequent debugger fixes (513 → 534 → 617 → 650 → 661 → 677 → 685 → 695). Docs that quote 695 are now consistent.
- Did NOT rewrite ARCHITECTURE / GESTURE_CHEATSHEET / PRD / TASK_PLAN(s) / QA / SECURITY — brief said "do NOT delete or rewrite existing docs". Only ADDED root README/CONTRIBUTING/LICENSE + docs/README index + bumped package.json version + updated DOC_STATUS.
- Used static shields.io badges only — no GitHub Actions / CI URLs since brief said "no CI yet".
- Did NOT add screenshots that don't exist; referenced `docs/screenshot.png` as a placeholder per brief instruction.
- Omitted the brief's "wizard-render-fix.md" entry from the docs/README plans table because that file does NOT exist in `docs/plans/` (only cursor-control-and-state-indicator, minimize-control-fix, cursor-smoothness-optimization). Better to ship an accurate index than a broken link.
- LICENSE kept as UNLICENSED placeholder per brief; documented the 3-step flip to MIT in DOC_STATUS Doc Debt + this Pinned block.
- `1€ Filter` credit added to README per brief explicit list (HandConnect, MediaPipe Hands, smart-whisper, nut-tree-fork/nut.js, Electron, Casiez 1€ Filter) — the prior README only listed the first 5.

**Verification:**
- `package.json` re-read after edit; line 3 = `"version": "0.2.0"`, lines 15-16 unchanged (fetch-mediapipe + fetch-whisper present).
- All link targets in the new README + docs/README confirmed against the actual `docs/` directory listing.
- All shields.io badge URLs are syntactically valid (project-name-badge color format with `%20` URL-encoded spaces).
- Privacy invariant block in CONTRIBUTING.md cross-checked against MUST-S-05 / DEC-016 / DEC-007 references in ARCHITECTURE.md and SECURITY_AUDIT_V2.md.

**Files written or edited (8 total):**
- `C:\Users\arman\HandControl\README.md` (rewrite)
- `C:\Users\arman\HandControl\docs\README.md` (NEW)
- `C:\Users\arman\HandControl\CONTRIBUTING.md` (NEW)
- `C:\Users\arman\HandControl\LICENSE` (NEW)
- `C:\Users\arman\HandControl\package.json` (version bump only)
- `C:\Users\arman\HandControl\docs\memory\DOC_STATUS.md` (rewrite)
- `C:\Users\arman\HandControl\docs\memory\ACTIVITY_LOG.md` (append top row)
- `C:\Users\arman\HandControl\docs\memory\agents\documenter.md` (this file — append session)

## Sessions

### 2026-05-04 — TASK #63 (documenter): README + GESTURE_CHEATSHEET + ARCHITECTURE refinement + CLAUDE.md update

**Inputs read:**
- `docs/PRD.md` (v1.0 locked, 18 components in §11), `docs/ARCHITECTURE.md` (architect TASK #1), `docs/EXECUTION_PLAN.md`, `docs/TASK_PLAN.md`.
- `docs/memory/PROJECT.md`, `DECISIONS.md` (DEC-001..DEC-018), `CODE_MAP.md` (live function/component graph), `DOC_STATUS.md`, `ACTIVITY_LOG.md`.
- `CLAUDE.md` (project root).
- `package.json` (scripts surface), `scripts/fetch-whisper.mjs` (verified the `__PENDING__` placeholder pattern).
- File-system reality check on `src/main/{ipc,fsm,os,safety,settings,stt,tray}/`, `src/renderer/{capture,tracking,filter,overlay,intents,settings,audio,__tests__}/`, `src/shared/`, `src/preload/`. Confirmed there is NO `src/main/security/` folder — PasswordFieldGuard sits next to Watchdog and ShortcutGuard under `src/main/safety/`. Confirmed renderer entry is `AppRoot.ts` (no `index.tsx`).
- Test counts via grep on `it(` across all 18 spec files — 91 renderer cases + 99 main cases ≈ matches the spec's 190 declared total.

**Outputs:**

1. `C:\Users\arman\HandControl\README.md` — created. Sections: title + tagline, what it does, status (v0.1.0 MVP + daily-driver goals), quick start (install → fetch-mediapipe → fetch-whisper → dev/build/start/package), gesture pointer to `GESTURE_CHEATSHEET.md`, architecture pointer to `ARCHITECTURE.md`, development (folder layout, scripts table, per-module test counts), known-limitations / Phase-2 backlog (lifted from DECISIONS.md + PRD §2.2 non-goals), privacy & security bullets (offline / no-telemetry / no-transcript-persist / SHA-256 verify / Electron hardened / lint-enforced trust boundary / zod IPC / 5-callsite panic-release), license (UNLICENSED private MVP), credits (HandConnect, MediaPipe, smart-whisper, nut-js, Electron).

2. `C:\Users\arman\HandControl\docs\GESTURE_CHEATSHEET.md` — created. Hand-assignment legend (DEC-013 right-handed only). Full gesture map table with hand × action × hold × cooldown × OS effect for: pinch thumb-index click, pinch thumb-middle right-click, pinch held drag, drag end, closed-fist PTT, scissors close copy, palm flick down paste, swipe right/left/up (Alt+Tab / Alt+Shift+Tab / Ctrl+Tab), both-palms pause, ESC panic. ASCII reference sketches for each gesture. FSM-states table. Tips section: hand position (~30 cm), lighting, recovering from stuck states (ESC + watchdog), drag/click disambiguation, PTT clipboard preservation, password-field caveat (Win32 Edit + ES_PASSWORD detected; browser title-text heuristic en+it), F2 sensitivity tuning (One-Euro params + click volume), pause-when-stepping-away.

3. `C:\Users\arman\HandControl\docs\ARCHITECTURE.md` — refined (NOT rewritten):
   - §2 folder tree: PasswordFieldGuard moved from a (non-existent) `src/main/security/` subtree into the existing `src/main/safety/` subtree. Renderer tree updated: `AppRoot.ts` replaces `index.tsx`; `overlay/OverlayRenderer.ts` replaces the bogus `ui/`; added `settings/SettingsPanel.ts + settings.css` and `audio/pcm-worklet.js` (the AudioWorkletProcessor asset).
   - Top-level files line: `electron-builder.config.cjs` replaces `electron-builder.yml`; `vite.config.mts` replaces `vite.config.ts`; added `vitest.config.mts` and `esbuild.main.mjs`.
   - §3 build pipeline: prose updated to mention the `vite.config.mts` rename and to call out the `vite-plugin-static-copy` target that copies `pcm-worklet.js` into `dist/renderer/audio/`. The asarUnpack snippet rewritten as a CJS module export reflecting the actual `electron-builder.config.cjs`, plus a new `dist/renderer/audio/**` glob.
   - §4 component map: §11.12 row points to `src/main/safety/PasswordFieldGuard.ts`.
   - §7 MUST-S map: MUST-S-06 row points to `src/main/safety/PasswordFieldGuard.ts`.
   - §11 implementation order: TASK #56 wiring file is `src/renderer/AppRoot.ts` (not `index.tsx`).
   - NEW §12 Test Coverage Summary — two tables (renderer 91 cases / 9 files, main 99 cases / 9 files) listing each module + spec path + case count + a one-line pointer to what it covers, plus a "deferred to AREA 8 hardware tests" callout for the four NFRs that can't be unit-tested.

4. `C:\Users\arman\HandControl\CLAUDE.md` — additive update (existing sections preserved verbatim):
   - NEW "Current State" section: v0.1.0 MVP feature-complete, 18 components, 190 vitest cases, tsc/eslint clean. Notes the folder reconciliation (PasswordFieldGuard at `src/main/safety/`, AppRoot.ts not index.tsx, vite.config.mts, electron-builder.config.cjs, pcm-worklet.js asset).
   - NEW "Common dev tasks" section: add-a-gesture 6-step playbook (classifier → emitter → shared schema → preload+IPCBridge+FSM+OSController → cheatsheet doc + HUD content → unit test); change-a-threshold pointer to `src/shared/fsm.ts`; bump-Whisper-hash note explicitly calling out that `WHISPER_MODEL_HASHES` and `EXPECTED_SHA256` are `__PENDING__` placeholders and must move together; add-a-reverse-event playbook with a pointer to the AppRoot privacy guard pattern for sensitive payloads.

5. `C:\Users\arman\HandControl\docs\memory\DOC_STATUS.md` — full rewrite. Status legend added (UP TO DATE / PARTIAL / STALE / MISSING / PENDING). Every doc row updated with status, last-update date, owner, and a one-line note. README and GESTURE_CHEATSHEET marked UP TO DATE (newly created); ARCHITECTURE.md marked UP TO DATE (after refinement); QA_REPORT.md marked PENDING (qa-tester deliverable). Doc Debt section enumerates the QA_REPORT.md gap, the missing CONTRIBUTING.md (not required), the `__PENDING__` Whisper hash placeholders, and the placeholder README screenshot. Stale Sections Watch is empty.

6. `docs/TASK_PLAN.md` — TASK #63 marked COMPLETED with full status note. Acceptance criteria 3/4 checked; the 4th (fresh-dev clone-to-npm-start walkthrough) deferred to TASK #64 SOFT GATE per the plan's own gate definition.

**Reconciliations made (drift between TASK #1 architecture doc and the actual built tree):**

- `src/main/security/PasswordFieldGuard.ts` → `src/main/safety/PasswordFieldGuard.ts` (3 occurrences in ARCHITECTURE.md: folder tree, §4 component map row §11.12, §7 MUST-S-06 row).
- `src/renderer/index.tsx` (entry) → `src/renderer/AppRoot.ts` (entry); `src/renderer/ui/` → `src/renderer/overlay/`; added `settings/`; added `audio/pcm-worklet.js`.
- `vite.config.ts` → `vite.config.mts`; added `vitest.config.mts` and `esbuild.main.mjs` to the top-level files block.
- `electron-builder.yml` snippet → `electron-builder.config.cjs` CJS module export. Added `dist/renderer/audio/**` to the asarUnpack glob.

**Verifications run:**
- `Glob` / `ls` on `src/main/`, `src/renderer/`, `src/preload/`, `src/shared/`, `scripts/` to confirm every file path mentioned in README and ARCHITECTURE actually exists.
- `Grep` on `PasswordFieldGuard` across ARCHITECTURE.md to make sure all 3 stale path references were caught.
- `Grep` on `it(` to corroborate the 190-test claim against the test file inventory.

**No code changes** — documenter does not touch source code. Test count and component count come from CODE_MAP.md and the file-system grep, not from re-running the test suite.

**Status:** TASK #63 COMPLETED.

## Pending follow-ups (for the next documenter session)

- After qa-tester produces `docs/QA_REPORT.md` (TASKs #60 / #62), update README "Status" section if any of the 4 daily-driver goals miss, and flip QA_REPORT.md to UP TO DATE in DOC_STATUS.md.
- After the user runs `scripts/fetch-whisper.mjs` once on real hardware and pins the actual SHA-256, remove the `__PENDING__` callout from CLAUDE.md "Common dev tasks" and from the DOC_STATUS.md Doc Debt list.
- Replace `./docs/screenshot.png` placeholder with a real 1280×720 capture after the next dogfood pass.
- TASK #64 (qa-tester SOFT GATE) verifies the README walkthrough — be ready to fix any gap a fresh dev hits.

### 2026-05-04 — TASK #v2.93 (documenter): v0.2.0 README + GESTURE_CHEATSHEET + ARCHITECTURE + CLAUDE.md update

**Inputs read:**
- `README.md`, `docs/GESTURE_CHEATSHEET.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md` (v0.1.0 baseline + reconciliations from TASK #63).
- `docs/TASK_PLAN_v2.md` (95 tasks across 9 v2 areas; AREA v2-1..v2-8 COMPLETED, AREA v2-9 IN PROGRESS; my deliverable is TASK #v2.93).
- `docs/memory/DOC_STATUS.md` prior status, `docs/memory/ACTIVITY_LOG.md` v2 sessions.
- `src/shared/ipc-channels.ts` to verify the actual v2 channel names (`IPC_GHOST_CHANNELS`, `IPC_FEEDBACK_CHANNELS`, `IPC_RPC_CHANNELS` extensions, lifecycle:background-mode-{entered,exited}).
- File-system reality check confirmed all v2 source folders exist exactly: `src/main/{actions,feedback,ghost}/`, `src/renderer/{bindings,calibration,feedback,ghost}/`, `src/renderer/settings/{BindingsTab.ts,ActionEditor.ts}`, `src/shared/{bindings.ts,gestures.ts,settings-v2.ts}`, `src/main/AppShell.ts`.

**Outputs:**

1. `README.md` updated to v0.2.0:
   - "What it does" rewritten to surface cursor mirroring (Zoom-style), calibration wizard, background mode + ghost overlay, customizable gesture bindings + profiles, global cursor/click feedback.
   - NEW "What's new in v0.2.0" section with 5 bullets, each pointing at canonical module paths.
   - Status line bumped to "v0.2.0 — Fase 1 feature-complete" + "513/513 vitest cases pass across 34 spec files".
   - Quick Start: appended "First launch" (calibration wizard auto-runs) and "Customizing gestures" (F2 → Gesti → ActionEditor; tray profile switch). F2 description updated to list the 4 settings tabs.
   - Scripts table `npm test` row updated to "513 tests across 34 files". Tests-section prose updated to call out v2 spec additions.
   - Phase-2 backlog now references `docs/FUTURE_IMPLEMENTATIONS.md`. Removed obsolete "no calibration wizard" bullet; rephrased the per-app-profiles + composite-gestures bullets to reflect v0.2.0 reality.

2. `docs/GESTURE_CHEATSHEET.md` extended with 3 NEW top-level sections before the existing "Full gesture map":
   - **Calibrazione** (5-step wizard + persistence + F2 → Ricalibra + banner behavior).
   - **Personalizzazione** (F2 tabs table; Gesti workflow Add/Edit/Delete/Disable; ActionEditor per-kind form description; high-risk warning + test mode; profile management; tray switch; import/export with re-validation; schema/dispatcher/executor pointers).
   - **Sicurezza / Pausa** (ESC fisico panic, two-hands pause toggle anchored, calibration banner; watchdog + 5-callsite panic-release preserved by reference).
   - Added v0.2.0 cursor-mirroring callout under hand-assignment legend. Default mapping table preserved verbatim.

3. `docs/ARCHITECTURE.md` extended:
   - §2 folder tree extended with v2 folders/files; AppShell tagged as wiring Ghost+Feedback; SettingsStore tagged v2 schema; TrayController tagged with profile switcher; Intents marked FROZEN in v2.
   - NEW §13 v0.2.0 Additions: file/folder map; ActionDescriptor 9-kind discriminated union (security boundary explicit — ActionExecutor does NOT import nut-js, OSController still does; launch_app via spawn, open_url via shell.openExternal; ActionLogger never records payload); full new IPC channel registry table (lifecycle:background-mode-{entered,exited} / IPC_GHOST_CHANNELS / IPC_FEEDBACK_CHANNELS / 5 new RPCs — direction + defining constant + purpose); RPC-vs-forward discipline reaffirmed; privacy invariants reinforced (ghost = landmarks only; feedback = pixels + action-kind enum only); schema migration via migrateSettings(prev); lazy Whisper init note.

4. `CLAUDE.md` additive only:
   - Preserved every v1 section verbatim.
   - Appended "Current State (v0.2.0)" sub-section: 5 features with module paths; 513/513 tests; new shared types (bindings.ts / settings-v2.ts / gestures.ts); explicit lazy-Whisper-init pointer.
   - Appended 3 new "Common dev tasks": add ActionDescriptor kind (schema → ActionEditor form → executor branch → test); add IPC RPC (channel → preload → AppShell handler with ipcMain.handle); rebuild after settings schema change (bump schemaVersion → migration branch → migration test).

5. `docs/memory/DOC_STATUS.md` fully refreshed:
   - README/ARCHITECTURE/GESTURE_CHEATSHEET/CLAUDE.md → UP TO DATE (v0.2.0).
   - PRD → still UP TO DATE at v1.0 with explanatory note (v2 was scoped via TASK_PLAN_v2.md, not a PRD revision).
   - QA_REPORT_V2.md / SECURITY_AUDIT_V2.md → PENDING with owner pointers (TASK #v2.89 / #v2.91).
   - Doc-debt list enumerates pending audits, deliberate PRD freeze, screenshot placeholder, `__PENDING__` Whisper hashes.

6. `docs/TASK_PLAN_v2.md` TASK #v2.93 marked COMPLETED with full notes block.

**Reconciliations + non-trivial calls:**
- TASK #v2.93 spec mentions "tracking:frame / cursor:moved / cursor:action-fired / ghost:show/hide" channels. Reality (`src/shared/ipc-channels.ts`): actual names are `cursor-feedback:cursor-at` and `cursor-feedback:action-fired` under `IPC_FEEDBACK_CHANNELS`; ghost path uses `ghost:frame-update-from-renderer` + `ghost:frame`; there is NO `tracking:frame` and NO `ghost:show/hide` IPC channel (ghost lifecycle is internal to AppShell + GhostOverlayWindow). I documented the actual channel names so future readers can grep them and omitted the non-existent ones.
- PRD intentionally not bumped — flagged in DOC_STATUS doc-debt and in PRD row note.
- `docs/CHANGELOG.md` v0.2.0 entry was listed in the plan's TASK #v2.93 component spec but is owned by memory-keeper per established memory-protocol roles; flagged in DOC_STATUS doc-debt for memory-keeper to compose at v0.2.0 release tagging.

**Pinned for next session:**
- When QA_REPORT_V2.md / SECURITY_AUDIT_V2.md land: flip DOC_STATUS rows to UP TO DATE and drop the "when published" qualifier from README Status line.
- If TASK #v2.95 RELEASE GATE adds new files or IPC channels, re-audit ARCHITECTURE.md §13 + §2 folder tree.
- README screenshot still placeholder — replace with v0.2.0 capture (HUD + skeleton + ghost overlay corner thumbnail) after visual polish.

**Status:** TASK #v2.93 COMPLETED.
