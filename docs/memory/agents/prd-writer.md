# prd-writer — session log

## Session 2026-05-04 — PRD v1.0 written

**Task:** Stage-5 PRD synthesis for HandControl (Windows 11 Electron gesture+voice control app).

**Inputs consumed:**
- `docs/memory/knowledge/research_complete.md` (full supervisor synthesis from 4 parallel researchers — verbatim source of truth for tech stack, packaging, security, FSM, OneEuro params)
- Discovery answers (forwarded by orchestrator): direction A+C, 2-day MVP sprint, Italian+English STT, right-handed, hybrid lifecycle, minimum onboarding, single monitor, full gesture map confirmed
- Stage-3 Security 12 mandatory MUSTs
- Stage-2 Architect FSM/IPC contracts
- Stage-2 PM phasing/risks

**Output:** `docs/PRD.md` — 12 sections, ~9,500 words.

**Section 11 component count:** 18 components specified end-to-end:
1. CameraCapture
2. HandTracker
3. GestureClassifier
4. OneEuroFilter
5. OverlayRenderer
6. IntentEmitter
7. PreloadBridge
8. IPCBridge
9. FSMReducer
10. OSController
11. STTService
12. PasswordFieldGuard
13. Watchdog
14. ShortcutGuard
15. SettingsStore
16. TrayController
17. AppShell
18. Renderer AppRoot

**Key decisions locked:**
- HandLandmarker (new Tasks Vision API), NOT legacy `@mediapipe/hands`. Documented in §6 + §11.2.
- Audio capture is renderer-side (MediaRecorder/AudioWorklet); main only sees opaque PCM ArrayBuffers. This is a documented relaxation of the original "main owns mic exclusively" rule from earlier specs.
- 5-callsite `panicReleaseAll()` discipline codified in FR-P-05 + §11.10.
- Whisper default = `base` (~140MB); `small` upgrade exposed in settings; SHA-256 verification at load (MUST-S-09).
- IPC Intent enum locked with full zod schemas in §11.8.
- OSController is the single allowed importer of `nut-js`; lint rule planned (§8.4).
- Italian WER A/B is day-1 dogfood task (NFR-V-11); default model may flip to `small` if `base` insufficient.

**Assumptions documented (not user-confirmed):**
- Pause-wins-over-DICTATING on simultaneous "both hands open" (FR-V-10)
- Personal daily-driver = short-burst usage, not 8h sustained-load NFR
- Default pinch threshold 0.05 normalized; flick velocity threshold needs day-1 tuning
- Cheatsheet visible on first run, persisted-hidden subsequently

**Open questions left for tuning, not blocking task plan:**
- Exact pinch-distance threshold (default 0.05)
- Palm-flick downward velocity threshold (no default; day-1 calibration)
- Cheatsheet default visibility behavior

**Outcome:** PRD is complete and detailed enough for the project manager to derive TASK_PLAN.md without further user questions. Every requirement is testable. Section 11 provides one-task-per-component basis.

**Status:** COMPLETED.
