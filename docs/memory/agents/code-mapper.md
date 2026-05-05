# code-mapper — Project Memory
_Initialized by memory-keeper on 2026-05-04._
_No sessions recorded yet — no code exists._

## Pinned for next session
- 18 components from PRD §11 are the planned spine of CODE_MAP.md. Map them as files land.
- Single allowed importer of `@nut-tree-fork/nut-js` is OSController. Flag any other import as a violation.
- `panicReleaseAll()` callsite count MUST be 5 (DEC-007). Track callsites in CODE_MAP.md.
- Renderer ↔ main only via IPC; no shared module imports across the boundary except Intent type (`type`-only).
