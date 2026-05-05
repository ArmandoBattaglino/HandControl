# security — Project Memory
_Initialized by memory-keeper on 2026-05-04._

## Pinned for next session
- 12 mandatory MUSTs from Stage-3 are gate-blocking — verify each before MVP sign-off.
- Renderer has NO network access (CSP). Only `'wasm-unsafe-eval'` is added.
- zod-validate every IPC handler; renderer is untrusted (DEC-017).
- Transcripts NEVER persisted, NEVER logged, NEVER echoed in IPC beyond `{success, error?}` (DEC-016).
- Password-field guard via `koffi` Win32 calls: `GetForegroundWindow`, `GetClassNameW`, `GetWindowLongPtrW`. Refuse `keyboard.type()` if foreground is a password edit control.
- `panicReleaseAll()` discipline at 5 callsites (DEC-007). Watchdog enforces continuously.
- SHA-256 verification mandatory at whisper model load (MUST-S-09).

---

## Session 2026-05-04 — Final v1.0 security audit (TASK #65 / #66)

**Verdict:** APPROVED WITH CONDITIONS.

**MUST-S matrix:** 11 PASS, 1 PARTIAL (MUST-S-09 — whisper hashes pinned to `__PENDING__`; verification machinery is fully implemented and correct; pinning the actual SHA-256 of the canonical `ggml-base.bin` is the only remaining step). 0 FAIL.

**Independent threat-hunt findings (4):**
- MEDIUM-1 — No `unhandledRejection` handler in `AppShell.ts`; mirrors the existing `uncaughtException` path. Without it, an unawaited rejection inside OS actuation could leave a held mouse button without firing panic-release. Easy fix.
- MEDIUM-2 — `STTService.pushChunk` has no upper bound on accumulated audio; a stuck PTT or hostile renderer could OOM the main process. Add a 60 s / ~1.92 MB cap and emit `audio_too_long`.
- LOW-1 — Settings/Model RPC channels (`settings:get`, `settings:set`, `model:download`) are exposed in preload but unhandled in main. Functional gap, not a security hole (Electron rejects unhandled invokes cleanly), but worth wiring before users hit the broken Settings UI flow.
- LOW-2 — Lint config has `no-restricted-imports` for `nut-js` and `smart-whisper` but not for `electron`'s `ipcRenderer`. Add a parallel rule with a `src/preload/index.ts` exemption.

**Verifications run today:**
- `npm audit --omit=dev --audit-level=high` → exit 0 (PASS). 7 production-tree `moderate` advisories in the `file-type → jimp → nut-js` chain — no upstream fix available; below the gate threshold; the DoS attack surface (hostile ASF parsing) is not reachable from HandControl's runtime path.
- `npm run lint` → 0 errors (3 warnings: unused `Coord` schema, two `any` in test files).
- Repo grep for `console.log` in `src/`: only one match — boot banner in `AppShell.ts:127`. No transcript/PCM logging. ESLint custom rule (`.eslintrc.cjs:41-54`) blocks `console.log(transcript|pcm|audio)` at parse time.
- Grep for `ipcRenderer` import: only in `src/preload/index.ts`. Other matches are comments.
- Grep for `eval(`, `new Function(`: none. The single `require('koffi')` is a static lazy-load.

**Release blockers (must address before unconditional v1.0 sign-off):**
1. Bake real `ggml-base.bin` SHA-256 into `WHISPER_MODEL_HASHES.base` in `src/main/stt/STTService.ts:57-60`. Procedure: run app once, copy the warn-line `[STTService] computed sha256=...`, paste into the constant. (Same for `small` if shipping.)
2. Add `process.on('unhandledRejection', ...)` handler in `src/main/AppShell.ts` mirroring the existing `uncaughtException` path.

Recommended for v1.0 (not blocking but strongly suggested):
3. Cap audio buffer in `STTService.pushChunk` (60 s).
4. Add ipcRenderer lint firewall.

Phase 2:
5. Implement settings RPC handlers main-side.
6. Replace title-substring password heuristic with UI Automation.
7. Code-sign the .exe (MUST-S-13, DEC-018 deferred).

**Files inspected (evidence):**
- `src/main/AppShell.ts` (boot, CSP install, webPreferences, panic callsites #1-4, minimize-pause)
- `src/main/index.ts` (entry)
- `src/main/ipc/IPCBridge.ts` (zod safeParse, payload-field-only logging, dispose)
- `src/main/fsm/FSMReducer.ts` (state guards, password-guard wiring at DICTATE_START)
- `src/main/os/OSController.ts` (panicReleaseAll, atomic chords, clipboard-restore paste)
- `src/main/stt/STTService.ts` (model hash machinery, transcript local null-on-finally)
- `src/main/safety/PasswordFieldGuard.ts` (koffi Win32 + title heuristic)
- `src/main/safety/Watchdog.ts` (panic callsite #5, 200 ms interval)
- `src/main/safety/ShortcutGuard.ts` (Escape global accel)
- `src/main/settings/SettingsStore.ts` (no encryptionKey — plain JSON)
- `src/main/tray/TrayController.ts` (FSM mirroring)
- `src/preload/index.ts` (sole `ipcRenderer` importer)
- `src/renderer/index.html` (CSP meta layer)
- `src/renderer/AppRoot.ts` (overlay.setActiveMode wiring)
- `src/renderer/tracking/HandTracker.ts` (relative `./mp/...` paths)
- `src/renderer/audio/MicCapture.ts` (Transferable, no PCM logging)
- `src/shared/intents.ts` (zod schemas, dictate:result `{success, error?}` shape)
- `src/shared/ipc-channels.ts` (channel registry)
- `vite.config.mts` (MediaPipe vendoring)
- `package.json` (`prepackage` audit gate)
- `.eslintrc.cjs` (no-restricted-imports + privacy rule)

Output report: `docs/SECURITY_AUDIT.md`.

---

## Session 2026-05-05 — Fase 1 v2 security re-audit (TASK #v2.91)

**Verdict:** APPROVED WITH CONDITIONS for v0.2.0.

**v2 attack surface audited:** 10 new modules, 8 new IPC channels, 3 new BrowserWindows (ghost, feedback, plus the existing main). Component verification 6/7 PASS, 1/7 PARTIAL (auto-launch lacks confirm dialog). v1 baseline preserved — no v2 module weakens any of the 12 MUST-S invariants (CSP unchanged, ipcRenderer still preload-only, zod still gates every IPC, transcript-privacy untouched).

**ActionExecutor — PASS.** launch_app rejects shell-meta `[&|;<>$\`"'\n\r]`, UNC, and arg `[\n\r\0]`; uses `spawn` with `{shell:false, detached:true, stdio:'ignore'}`; F_OK existence check; logs only `path.basename`. open_url enforces `http(s):` allow-list, logs hostname only. type_text capped at 2000 chars (zod), logs `len=N` only. macro depth ≤1, steps ≤20, per-step ≤5000ms, total ≤30000ms — runtime AND zod gates. Top-level try/catch ensures `execute()` never throws.

**BindingDispatcher + Profile import — PASS.** `BindingProfileSchema.safeParse` runs before any merge; on failure, ONLY a category toast — file content never logged. HIGH_RISK_SHORTCUTS list (Win+L, Alt+F4, Ctrl+Alt+Delete, Win+D, Win+R, Ctrl+Shift+Esc) enforced by ActionEditor's `validateAndBuild` before save. Default profile contains zero high-risk chords (verified — only Ctrl+C, Ctrl+V, Alt+Tab, Alt+Shift+Tab, Ctrl+Tab).

**Ghost + Feedback windows — PASS.** Both use the v1-hardened `webPreferences` (contextIsolation, sandbox, nodeIntegration:false, webSecurity:true) verbatim. Both call `setIgnoreMouseEvents(true, {forward:true})`. CSP via `webRequest.onHeadersReceived` on `session.defaultSession` is process-wide and covers them; both also carry inline `<meta>` CSP matching the canonical policy. Wire surface: ghost gets landmarks + state-string + config; feedback gets cursor pixels + action-kind enum + config. No transcripts, audio, PCM, or password-class data crosses these channels (TS surface enforces).

**Calibration Wizard — PASS.** Persists only summary statistics (rect, threshold, hand short-name, size); no raw landmarks, no PII. CSP `connect-src 'self'` would catch any accidental `fetch`.

**Settings v2 / migration — PASS.** `migrateSettings` runs `SettingsV2.parse` for round-trip validation; null/undefined/non-object → defaults; v1 `schemaVersion:1` → v2 with v1 fields preserved + v2 defaults. Update path validates the FULL merged object before disk write. Default profile contains no high-risk shortcuts. Caveat: `bindingProfiles` array has `.min(1)` but no `.max()` — flagged as LOW-1.

**New IPC channels — PASS (with caveat).** EXECUTE_ACTION runs `ActionDescriptor.safeParse` and logs only field paths on invalid. SET_ACTIVE_PROFILE validates string AND existence in profiles before persist. PICK_FILE hard-clamps `properties: ['openFile']` and validates filter shape. SET_BACKGROUND_MODE shows `dialog.showMessageBox` confirmation when enabling. SET_AUTO_LAUNCH does NOT show a confirmation dialog — flagged as MEDIUM-1.

**Threat-hunt findings (3 new):**
- MEDIUM-1 — `SET_AUTO_LAUNCH` enable path has no confirmation dialog. A hijacked renderer can flip auto-login persistence silently. Mirror SET_BACKGROUND_MODE's confirm pattern. Block for v0.2.0.
- LOW-1 — `bindingProfiles` array unbounded in `SettingsV2`. Add `.max(20)` and surface UI toast on overflow.
- LOW-2 — `IPC_GHOST_CHANNELS.FRAME_UPDATE_FROM_RENDERER` only checks outer array length ≤4; each inner element shape unvalidated. Sandbox prevents RCE; memory-pressure DoS only. Add structural validation.

**Areas with NO new findings:**
- ✓ Renderer-crafted ActionDescriptor bypass (zod safeParse + runtime depth gate cover it).
- ✓ Macro escalation via N launch_app (each step still goes through path/UNC/shell-meta validation; bounded duration).
- ✓ Feedback/ghost injected events (renderers are listen-only — no `send` to main from those preload surfaces).
- ✓ AppShell `action:execute` async/await (handler returns the executor promise; executor never throws by construction).
- ✓ console.log of `path|url|text|args` (full grep clean — only `kind`, basename hint, `len=N`, hostname, error code).
- ✓ eval / new Function / dynamic require / fs.write to user content (full grep clean; ActionLogger writes to `userData` with privacy-sanitized `ActionLogEntry` type).
- ✓ Prototype pollution via profile import (`z.object` only honours known keys).
- ✓ npm audit re-run (2026-05-05) → exit 0 at high+ threshold; same 7 moderate `file-type → jimp → nut-js` advisories as v1, no upstream fix, not reachable.

**Conditions for unconditional v0.2.0 APPROVED:**
1. Add `SET_AUTO_LAUNCH` confirm dialog (MEDIUM-1).
2. (Carried from v1) Bake `WHISPER_MODEL_HASHES` (MUST-S-09).

Recommended:
3. `bindingProfiles.max(20)` (LOW-1).
4. Validate ghost-frame inner shape (LOW-2).

**Files inspected (evidence — v2 only; v1 files re-verified at the touchpoints):**
- `src/main/actions/ActionExecutor.ts` (launch_app, open_url, macro, all 9 dispatch kinds)
- `src/main/actions/ActionLogger.ts` (privacy-sanitized JSON-Lines)
- `src/main/ghost/GhostOverlayWindow.ts` (webPreferences, click-through, frame forwarding)
- `src/main/feedback/GlobalCursorFeedbackWindow.ts` (webPreferences, click-through, screen-saver level)
- `src/renderer/ghost/ghost.html`, `src/renderer/feedback/feedback.html` (CSP meta)
- `src/renderer/bindings/BindingDispatcher.ts` (privacy invariants in dispatch)
- `src/renderer/settings/BindingsTab.ts` (import safeParse path)
- `src/renderer/settings/ActionEditor.ts` (high-risk acknowledgement enforcement)
- `src/renderer/calibration/CalibrationWizard.ts` (no PII, no Date.now, no console.log)
- `src/shared/bindings.ts` (HIGH_RISK_SHORTCUTS, ActionDescriptor schema with z.lazy + macro caps, default profile)
- `src/shared/settings-v2.ts` (migration, parse round-trip, bindingProfiles unbounded)
- `src/main/settings/SettingsStore.ts` (parse-before-write)
- `src/main/AppShell.ts` (8 new IPC handlers, ghost/feedback wiring, frame forwarding bound)
- `src/preload/index.ts` (executeAction, pickFile, setActiveProfile, setAutoLaunch surface)

Output report: `docs/SECURITY_AUDIT_V2.md`.
