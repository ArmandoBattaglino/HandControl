# Documentation Status

_Health tracker for project documentation. Updated by documenter after every task._

**Last updated:** 2026-05-04 after public-GitHub-push doc indexing pass (documenter — README rewrite + docs/README.md hub + CONTRIBUTING.md + LICENSE).

## Status Legend
- UP TO DATE — matches current code at v0.2.0
- PARTIAL — partially updated, known gaps noted
- STALE — not yet updated for recent changes
- MISSING — should exist but doesn't
- PENDING — owner has not yet produced this artifact (deferred, not stale)

## Documents

| Doc | Status | Last update | Owner | Notes |
|---|---|---|---|---|
| `README.md` (project root) | UP TO DATE (v0.2.0, GitHub-ready) | 2026-05-04 | documenter | Rewritten as polished GitHub landing page. Hero header + 8 shields.io static badges (tests-695-passing, typecheck, lint, platform Win11, Electron 30, TypeScript 5, license UNLICENSED, version v0.2.0). Demo placeholder section pointing to `docs/screenshot.png` (still TODO). 5-bullet "What it does" with emoji. 3-command Quick start using `git clone` + `npm run fetch-mediapipe` + `npm run fetch-whisper` + `npm run dev`. System-requirements table. Documentation index TABLE grouped by users / developers / contributors. Tech-stack table. Roadmap (4 tiers, links to FUTURE_IMPLEMENTATIONS.md). Privacy & security bullets. Status block (v0.2.0, 695 tests, AC coverage 18 of 23). License section (UNLICENSED + LICENSE link). Credits with attribution links incl. Casiez 1€ Filter. |
| `docs/README.md` | UP TO DATE (v0.2.0, NEW) | 2026-05-04 | documenter | NEW central documentation hub. Navigation table grouped: 📘 Product (PRD, GESTURE_CHEATSHEET, FUTURE_IMPLEMENTATIONS), 🏗️ Architecture (ARCHITECTURE, EXECUTION_PLAN, CODE_MAP, DECISIONS), 📋 Plans (TASK_PLAN v1+v2 + plans/), ✅ Quality (QA + SECURITY both versions), 🧠 Memory (PROJECT, PROGRESS, CONTEXT, CHANGELOG, DOC_STATUS, ACTIVITY_LOG, agents/, knowledge/INDEX). Quick Reference "How do I…" section pointing to CLAUDE.md playbooks + ARCHITECTURE §6/§7 + SECURITY_AUDIT_V2 §3 + agents/ logs. "Where does X live" pointers to the 10 most important src paths. Versioning summary v0.1.0 → v0.2.0 (+24 components). Contributing summary linking CONTRIBUTING.md. |
| `CONTRIBUTING.md` (project root) | UP TO DATE (v0.2.0, NEW) | 2026-05-04 | documenter | NEW. Sections: Setup (Win11 x64 + Node 20+ + clone + fetch + dev). Code style (TS strict, ESLint, three trust-boundary lint rules, no console of sensitive payloads, single source of truth, `performance.now()` not frame counts, inline OneEuroFilter). Test requirements (vitest 695, no skipped tests, no weakened assertions, privacy canary pattern, IPC zod-validate test). Privacy invariants (transcripts never persisted, no raw frames cross IPC, no mic without gesture, ActionLogger never records text/paths, no telemetry, no inline secrets) — calls out the AppRoot privacy guard pattern. Commit conventions (Conventional Commits with examples from actual git log). Manual smoke tests pointer to QA_REPORT_V2 §5 USv2-01..USv2-33. "What NOT to send a PR for" (multi-platform, online features, loosening trust boundary, UI overhauls). Help section linking CLAUDE.md, ARCHITECTURE.md, agents/. |
| `LICENSE` (project root) | UP TO DATE (v0.2.0, NEW) | 2026-05-04 | documenter | NEW placeholder file. Content: "HandControl is currently UNLICENSED. Contact the maintainer for licensing inquiries. (c) 2026 Armando Battaglino". README + docs/README link to it. Maintainer can swap to MIT later without breaking links. |
| `package.json` | UP TO DATE (v0.2.0) | 2026-05-04 | documenter | Bumped `version` 0.1.0 → 0.2.0. Verified `fetch-mediapipe` and `fetch-whisper` scripts already present (lines 15-16). No script changes needed. |
| `docs/ARCHITECTURE.md` | UP TO DATE (v0.2.0) | 2026-05-04 | documenter | §2 folder tree updated to include `actions/`, `feedback/`, `ghost/`, `bindings/`, `calibration/`, `settings/{BindingsTab,ActionEditor}`, `shared/{bindings,gestures,settings-v2}`. NEW §13 "v0.2.0 additions": new files, ActionDescriptor 9-kind union (security boundary), full IPC channel registry update (GHOST/FEEDBACK + 5 new RPCs), schema-migration helper, lazy-Whisper-init note. |
| `docs/GESTURE_CHEATSHEET.md` | UP TO DATE (v0.2.0) | 2026-05-04 | documenter | Added 3 new top sections: **Calibrazione** (5-step wizard, when it triggers, F2 → Ricalibra), **Personalizzazione** (Settings tabs, Gesti tab workflow, ActionEditor, profile management, import/export, high-risk warning, test mode, tray profile switching), **Sicurezza / Pausa** (ESC fisico panic, two-hands-open pause toggle, calibration banner). Default gesture mapping table preserved verbatim. |
| `docs/PRD.md` | UP TO DATE (v1.0) | 2026-05-04 | prd-writer | v1.0 locked. **Note: PRD did not change for v0.2.0** — Fase 1 v2 was scoped via `docs/TASK_PLAN_v2.md`. |
| `docs/TASK_PLAN.md` | UP TO DATE (v0.1.0) | 2026-05-04 | project-manager | v1 plan; TASKs #1–#56 COMPLETED, AREA 8 (#57–#66) closed. |
| `docs/TASK_PLAN_v2.md` | UP TO DATE | 2026-05-04 | project-manager | 95 tasks across 9 macro areas. AREA v2-1..v2-9 COMPLETED. |
| `docs/EXECUTION_PLAN.md` | UP TO DATE | 2026-05-04 | project-manager | Locked at AREA-bundle plan (v1). |
| `docs/FUTURE_IMPLEMENTATIONS.md` | UP TO DATE | 2026-05-04 | project-manager | Phase-2 backlog. README + docs/README link here. |
| `docs/QA_REPORT.md` | UP TO DATE (v0.1.0) | 2026-05-04 | qa-tester | v1 verdict. |
| `docs/QA_REPORT_V2.md` | UP TO DATE (v0.2.0) | 2026-05-04 | qa-tester | v2 verdict YELLOW; 695 tests; USv2-01..USv2-33 manual smoke script. |
| `docs/SECURITY_AUDIT.md` | UP TO DATE (v0.1.0) | 2026-05-04 | security | v1 audit, APPROVED with conditions. |
| `docs/SECURITY_AUDIT_V2.md` | UP TO DATE (v0.2.0) | 2026-05-04 | security | v2 audit, APPROVED post-fix. |
| `docs/memory/PROJECT.md` | UP TO DATE | 2026-05-04 | memory-keeper | Identity + tech stack + goals + out-of-scope. |
| `docs/memory/DECISIONS.md` | UP TO DATE | 2026-05-04 | memory-keeper | DEC-001..DEC-032. |
| `docs/memory/CODE_MAP.md` | UP TO DATE (v0.2.0) | 2026-05-04 | code-mapper | Reflects v0.2.0 component additions. |
| `docs/memory/PROGRESS.md` | UP TO DATE | 2026-05-04 | memory-keeper | Tracks v2-AREA completion. |
| `docs/memory/CONTEXT.md` | UP TO DATE | 2026-05-04 | memory-keeper | Current focus = public GitHub push. |
| `docs/memory/CHANGELOG.md` | UP TO DATE | 2026-05-04 | memory-keeper | v0.2.0 entry. |
| `docs/memory/ACTIVITY_LOG.md` | UP TO DATE | 2026-05-04 | (all agents) | Per-task append. Entry for this doc indexing pass appended. |
| `docs/memory/knowledge/INDEX.md` | UP TO DATE | 2026-05-04 | memory-keeper | research-INDEX. |
| `CLAUDE.md` (project root) | UP TO DATE (v0.2.0) | 2026-05-04 | documenter | v1 + v2 sections + Common dev tasks playbooks. |

## Doc Debt

- README screenshot `./docs/screenshot.png` is still a placeholder — replace with a v0.2.0 capture (HUD + skeleton + ghost overlay corner thumbnail + state indicator banner) after the GitHub push so the visual lands on the rendered README. Documenter pass deliberately referenced the path so adding the file later requires zero doc edits.
- `WHISPER_MODEL_HASHES` and `EXPECTED_SHA256` may still be `__PENDING__` placeholders. Noted in CLAUDE.md "Common dev tasks". Confirm with backend-dev before tagging v0.2.0 on GitHub.
- `LICENSE` is intentionally UNLICENSED — flip to MIT (or another OSS license) only on explicit user request. Flipping requires a one-line edit to `LICENSE`, the README badge URL, and the README "License" section paragraph.

## Stale Sections Watch

- _None._ The public-GitHub-push doc pass cleared all known drift. Next staleness risk: any post-push change to `package.json` scripts, the IPC channel registry, or the 9-kind `ActionDescriptor` union — re-run a scoped doc audit if any of those move.
