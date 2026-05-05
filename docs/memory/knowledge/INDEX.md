# Knowledge Index

_Research findings, discoveries, external docs. Each entry links to the full file with frontmatter metadata._

**Last updated:** 2026-05-04

## Files

### `research_a_whisper_italian.md`
- **Topic:** stt-whisper-italian
- **Source:** web research 2026
- **Relevant to:** backend-dev, architect
- **Summary:** `smart-whisper` chosen over `nodejs-whisper` (persistent in-memory model, parallel inference, Windows prebuilds). `whisper-node` rejected (unmaintained). `base` multilingual default; `small` upgrade post-install. Italian WER on `base` vs `small` requires day-1 measurement.

### `research_b_mediapipe_vendoring.md`
- **Topic:** mediapipe-vendoring
- **Source:** web research 2026
- **Relevant to:** frontend-dev, architect, devops
- **Summary:** `@mediapipe/tasks-vision` HandLandmarker is the only viable choice (legacy `@mediapipe/hands` frozen Feb 2023). Bundle SIMD wasm pair (~11 MB) + `hand_landmarker.task` (~7.8 MB) under `dist/renderer/mp/`. `asarUnpack` mandatory — wasm streaming-compile cannot read from inside asar. CSP needs `'wasm-unsafe-eval'`. Filenames MUST NOT be renamed/hashed.

### `research_c_nutjs_modifier_safety.md`
- **Topic:** nutjs-modifier-safety
- **Source:** web research 2026
- **Relevant to:** backend-dev, security
- **Summary:** `@nut-tree-fork/nut-js` has NO built-in "release all modifiers" API. Windows does NOT auto-clean synthesized modifiers on process crash. `keyboard.type()` is safer than manual press/release for atomic shortcuts. Defensive `panicReleaseAll()` discipline at 5 callsites is mandatory.

### `research_d_oneeuro_fsm.md`
- **Topic:** oneeuro-fsm
- **Source:** web research 2026
- **Relevant to:** frontend-dev, architect
- **Summary:** Inline OneEuroFilter (~30 LOC) — no npm dep worth taking. Starting params: mincutoff=1.0 Hz, beta=0.007, dcutoff=1.0 Hz for 30 fps fingertip cursor. On hand-leave: reset filter, hold last position. FSM holds in milliseconds (250–400 ms click confirm), not frame counts. handsfree.js + Project Gameface precedents.

### `research_complete.md`
- **Topic:** full-research-synthesis
- **Source:** 4 parallel topic researchers + supervisor synthesis
- **Relevant to:** prd-writer, architect, backend-dev, frontend-dev, qa-tester, security
- **Summary:** Master research brief — locks the tech stack, packaging plan, security posture, FSM contract, and OneEuro params. Verbatim source of truth for PRD §6 and §8.
