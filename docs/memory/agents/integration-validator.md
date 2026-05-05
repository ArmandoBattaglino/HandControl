# integration-validator — Project Memory
_Initialized by memory-keeper on 2026-05-04._
_No sessions recorded yet._

## Pinned for next session
- IPC Intent contract (PRD §7.3, §11.8) is canonical. Validate every renderer emit against the zod schema.
- panicReleaseAll() callsite count is testable — count import sites in CI (must equal 5; DEC-007).
- Verify no `nut-js` import outside OSController.
- Verify no console.log of transcript text or PCM (DEC-016).
- Verify no outbound network requests in production build (netstat / packet capture).
- Verify CSP is `'wasm-unsafe-eval'` only — NOT `'unsafe-eval'`.

## Session 2026-05-04 — Pre-validation pass on TASK_PLAN.md
**Mode:** PRE-VALIDATION
**Scope:** 14 IPC contracts (10 forward Intents + 4 reverse events) across tasks #25, #29, #33, #47, #53.
**Verdict:** GAPS FOUND — see ACTIVITY_LOG.

### Findings
- 10/10 forward Intents agreed between TASK #25 (emitter) and TASK #29 (validator) and TASK #33 (consumer). Renderer side notes PANIC_EXIT is main-globalShortcut driven (acceptable).
- DICTATE_AUDIO_CHUNK fields agree between TASK #25/#47 (emitter) and #29 (zod). Note: zod schema in #29 only validates `z.instanceof(ArrayBuffer)` for DictateAudioChunk and does NOT validate sampleRate/channels — this is intentional (PCM is a raw buffer), but flag for audit.
- 3/4 reverse events have full schemas in tasks: fsm:state {state, previous, reason}, dictate:result {success, error?}, settings:updated {full Settings}.
- 1 GAP: **toast:show** has no field schema in any task. Emitter task is unspecified. AppRoot consumer (#53) reads `t` and forwards to overlay.showToast(t) but no contract pins what `t` contains.

### Pinned for next session
- toast:show payload schema needs to be defined before AREA 7 implementation starts.
