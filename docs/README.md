# HandControl — Documentation

[← back to project root](../README.md)

The central index for everything written about HandControl. If a doc isn't linked from here, it doesn't exist (or it's stale — open an issue).

---

## Navigation

### 📘 Product

| Doc | What it covers |
|-----|----------------|
| [PRD.md](./PRD.md) | Product Requirements v1.0 — 12 sections, 18 components, locked 2026-05-04 |
| [GESTURE_CHEATSHEET.md](./GESTURE_CHEATSHEET.md) | Every gesture, every action, ASCII reference sketches, calibration walkthrough, customization workflow |
| [FUTURE_IMPLEMENTATIONS.md](./FUTURE_IMPLEMENTATIONS.md) | Phase-2 backlog (15 tickets across 4 tiers) |

### 🏗️ Architecture

| Doc | What it covers |
|-----|----------------|
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Folder structure, modules, IPC contracts, security boundaries, build pipeline, MUST-S → file map |
| [EXECUTION_PLAN.md](./EXECUTION_PLAN.md) | Build phase plan + critical path (v1) |
| [memory/CODE_MAP.md](./memory/CODE_MAP.md) | Live module map (auto-updated by code-mapper) |
| [memory/DECISIONS.md](./memory/DECISIONS.md) | DEC-001..DEC-032 architectural / product decisions |

### 📋 Plans (active + historical)

| Plan | Status |
|------|--------|
| [TASK_PLAN.md](./TASK_PLAN.md) | v0.1.0 MVP plan (66 tasks) — **completed** |
| [TASK_PLAN_v2.md](./TASK_PLAN_v2.md) | v0.2.0 Fase 1 plan (95 tasks) — **completed** |
| [plans/cursor-control-and-state-indicator.md](./plans/cursor-control-and-state-indicator.md) | Mouse-control auto-detect + triple-surface state indicator — **executed** |
| [plans/minimize-control-fix.md](./plans/minimize-control-fix.md) | Fixes for minimize bugs (open-palm pause + asymmetric mouse threshold) — **executed** |
| [plans/cursor-smoothness-optimization.md](./plans/cursor-smoothness-optimization.md) | **Pending** — cursor smoothness optimizations |

### ✅ Quality

| Doc | What it covers |
|-----|----------------|
| [QA_REPORT.md](./QA_REPORT.md) | v0.1.0 release readiness report (verdict YELLOW, 7 ACs deferred) |
| [QA_REPORT_V2.md](./QA_REPORT_V2.md) | v0.2.0 release readiness report (verdict YELLOW, 5 ACs deferred to user smoke; 695 tests) |
| [SECURITY_AUDIT.md](./SECURITY_AUDIT.md) | v0.1.0 security audit — APPROVED with conditions |
| [SECURITY_AUDIT_V2.md](./SECURITY_AUDIT_V2.md) | v0.2.0 security audit — APPROVED post-fix |

### 🧠 Memory & Knowledge

| Doc | What it covers |
|-----|----------------|
| [memory/PROJECT.md](./memory/PROJECT.md) | Project identity, tech stack, constraints, out-of-scope list |
| [memory/PROGRESS.md](./memory/PROGRESS.md) | Live progress tracker per AREA |
| [memory/CONTEXT.md](./memory/CONTEXT.md) | Current session focus |
| [memory/CHANGELOG.md](./memory/CHANGELOG.md) | Code-level change log |
| [memory/DOC_STATUS.md](./memory/DOC_STATUS.md) | Health of every documentation artifact |
| [memory/ACTIVITY_LOG.md](./memory/ACTIVITY_LOG.md) | Per-task append-only log of agent activity |
| [memory/agents/](./memory/agents/) | One log file per specialist agent (architect, backend-dev, qa-tester, etc.) |
| [memory/knowledge/INDEX.md](./memory/knowledge/INDEX.md) | Research findings index (Whisper Italian, MediaPipe vendoring, nut-js modifier safety, OneEuro / FSM) |

---

## Quick Reference

### How do I…

- **add a new gesture?** → [CLAUDE.md](../CLAUDE.md) "Common dev tasks" → "To add a new gesture"
- **change a hold threshold or cooldown?** → [CLAUDE.md](../CLAUDE.md) "To change a hold threshold or cooldown" (single source of truth in `src/shared/fsm.ts`)
- **add a new `ActionDescriptor` kind?** → [CLAUDE.md](../CLAUDE.md) "To add a new ActionDescriptor kind (v0.2.0)"
- **add a new IPC RPC?** → [CLAUDE.md](../CLAUDE.md) "To add a new IPC RPC (v0.2.0)"
- **rebuild after a settings schema change?** → [CLAUDE.md](../CLAUDE.md) "To rebuild after a settings schema change"
- **bump or swap a Whisper model hash?** → [CLAUDE.md](../CLAUDE.md) "To bump or swap a Whisper model hash"
- **understand the FSM states?** → [PRD.md](./PRD.md) §7.1 + [ARCHITECTURE.md](./ARCHITECTURE.md) §6
- **understand security guarantees?** → [SECURITY_AUDIT_V2.md](./SECURITY_AUDIT_V2.md) §3 "12 MUST-S verification"
- **find which agent built what?** → [memory/agents/](./memory/agents/) — one log file per agent type
- **run the manual smoke tests?** → [QA_REPORT_V2.md](./QA_REPORT_V2.md) §5 — USv2-01..USv2-33

### Where does X live?

- **Intent contract** → `src/shared/intents.ts` (v1, frozen) + zod schemas
- **`ActionDescriptor` 9-kind union** → `src/shared/bindings.ts`
- **Settings v2 + migration** → `src/shared/settings-v2.ts`
- **Gesture labels** → `src/shared/gestures.ts`
- **Hold thresholds + cooldowns** → `src/shared/fsm.ts` (`HOLD_THRESHOLDS_MS`, `COOLDOWNS_MS`)
- **IPC channel registry** → `src/shared/ipc-channels.ts`
- **OS input** → `src/main/os/OSController.ts` (the only file that imports `nut-js`)
- **STT** → `src/main/stt/STTService.ts` (the only file that imports `smart-whisper`)
- **Authoritative FSM** → `src/main/fsm/FSMReducer.ts`
- **Renderer entry** → `src/renderer/AppRoot.ts`

---

## Versioning

- **v0.1.0** — MVP per PRD §1. 18 components, 191 tests, 4 hand-controlled actions + 1 voice-dictation gesture. Released as the v1 baseline; QA verdict YELLOW (7 ACs deferred to user smoke).
- **v0.2.0** — Fase 1 per `TASK_PLAN_v2.md`. +24 components, **695 tests** (39 vitest files), 5 user-facing features:
  - F1 — Cursor mirroring (Zoom-style)
  - F2 — Calibration wizard (5 steps, F2 → Ricalibra)
  - F3 — Background mode + ghost overlay + auto-launch
  - F3-bis — Global cursor + click feedback overlay
  - F4 — Gesture customization with profiles + import / export

See [`memory/CHANGELOG.md`](./memory/CHANGELOG.md) for code-level history.

---

## Contributing

Open a PR. Read [`CONTRIBUTING.md`](../CONTRIBUTING.md) for setup, code style, test requirements, and privacy invariants. The project follows the agent-team workflow described in [`CLAUDE.md`](../CLAUDE.md).

New code MUST:
- Pass `npm run typecheck` + `npm run lint` + `npm test` (no skipped tests, no weakened assertions).
- Respect the lint boundaries (`@nut-tree-fork/nut-js` only in `OSController`, `smart-whisper` only in `STTService`, `ipcRenderer` only in preload).
- Add tests next to the affected module under `src/{renderer,main,shared}/__tests__/`.
- Append a session-log entry to the matching `docs/memory/agents/<agent>.md` file.
- Honour the privacy invariants — `ActionLogger` and `console.*` must never record transcripts, PCM, or user-typed text.
