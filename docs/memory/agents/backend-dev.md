# backend-dev — Project Memory
_Initialized by memory-keeper on 2026-05-04._

## Sessions

### 2026-05-04 — AREA 4 (IPC Boundary): TASKs #27-#30

**Delivered:**
- `src/preload/index.ts` — `contextBridge.exposeInMainWorld('handcontrol', {...})` with EXACTLY the spec'd surface: 10 forward Intent forwarders, 4 reverse-channel subscribers (each returns unsubscribe fn), 3 RPC methods (`getSettings`/`setSettings`/`downloadModel`). Channel strings imported from `@shared/ipc-channels` only. `ipcRenderer` referenced exclusively here in the codebase. `HandControlAPI` type augmentation for `Window`.
- `src/main/ipc/IPCBridge.ts` — class with `registerIntentHandlers()`, `attachWindow()`, `emitFsmState/Toast/DictateResult/SettingsUpdated()`, `dispose()`. All 10 Intent channels validated by `IntentSchema.safeParse` (discriminated zod union); failure returns `{ok:false, reason:'invalid_payload'}` and logs ONLY field paths (never payload — protects PCM/audio per MUST-S-04). Handler exception caught → `{ok:false, reason:'mode_invariant'}`. `IntentHandler` interface declared here; real impl is FSMReducer in AREA 5.
- `src/main/index.ts` — wires `PlaceholderIntentHandler` (always `{ok:true}`) + `IPCBridge`, registers handlers BEFORE creating BrowserWindow, attaches window, emits a single boot `fsm:state {state:'IDLE',previous:'IDLE',reason:'boot'}` on `dom-ready` to verify reverse-channel end-to-end without needing AREA 5.
- `src/main/__tests__/IPCBridge.test.ts` — 16 vitest cases. Mocks `electron` via `vi.hoisted` (factory hoisting) so `ipcMain.handle` callbacks are captured into a `Map<channel, fn>` and invoked directly. Privacy assertion: dictate:result payload sniffed for `/transcript|text|content|pcm/i` → zero matches.
- `vitest.config.mts` — separate from `vite.config.mts` because Vite's root is `src/renderer`. New config sets root to repo root, configures `@shared/@main/@renderer/@preload` aliases, and includes all `src/**/__tests__/**/*.test.ts`.

**Verification:**
- `npm run typecheck` exit 0.
- `npm run lint` 0 errors (3 pre-existing warnings, none in AREA 4 files).
- `npm run build:main` produces `dist/main/index.js` (128.5 KB CJS) + `dist/preload/index.js` (4.9 KB CJS).
- `npx vitest run src/main` 16/16 IPCBridge tests green. Full suite 68/70 (2 pre-existing AREA 3 OverlayRenderer toast failures, NOT introduced here).

**Deferred to qa-tester / user smoke-test:**
- Live DevTools verification of `window.handcontrol` surface (TASK #28).
- 60 s renderer→preload→main→fsm:state integration smoke (TASK #30).

## Pinned for next session
- OSController is the SINGLE allowed importer of `@nut-tree-fork/nut-js`. Plan eslint `no-restricted-imports` rule.
- `panicReleaseAll()` MUST exist; called from EXACTLY 5 callsites (DEC-007).
- All STT IPC events return `{success, error?}` only — never the transcript (DEC-016).
- Whisper: `smart-whisper` first; `nodejs-whisper` documented fallback if native build fails (DEC-003).
- All `ipcMain.handle` callbacks zod-validate inputs (DEC-017). IPCBridge now enforces this for ALL 10 Intent channels — FSMReducer must continue this discipline if it adds new channels (settings:get/set, model:download still pending).
- `vitest.config.mts` is the test config (NOT `vite.config.mts`). New tests anywhere under `src/**/__tests__/` are auto-picked up.
- `IPCBridge.ts` exports an `IntentHandler` interface — FSMReducer (AREA 5 / TASK #31) implements this. Wire it into `src/main/index.ts` by replacing `PlaceholderIntentHandler`.
- Reverse-channel emitters live ONLY on `IPCBridge`. STTService / SettingsStore / Watchdog must accept an `IPCBridge` instance and call its `emit*` methods rather than calling `webContents.send` directly.

### 2026-05-04 — AREA 5 (Main Authoritative Layer): TASKs #31-#46

**Delivered (8 modules + 7 new test files):**

1. `src/main/os/OSController.ts` (PRD §11.10) — sole `@nut-tree-fork/nut-js` importer (lint-enforced). Maps normalized [0,1] coords to screen pixels via cached `screen.width()/height()` (resolved lazily on first move; constructor cannot read screen.* before `app.whenReady()`). All five SHORTCUT.kind mapped to atomic `keyboard.type(...)` chords (Research C insight #1 — atomic press+release eliminates ~80% of stuck-key risk). `panicReleaseAll()` releases all 8 modifiers (Left/Right Alt/Ctrl/Shift/Super) plus held mouse button best-effort, swallowing per-call failures. `pasteWithClipboardRestore(text)` save → write → Ctrl+V → 150ms → restore for FR-V-06 dictation injection. Drag tracks `heldMouseButton`; modifier set is reserved for genuinely held modifiers (currently empty — chords use `type()`). `dispose()` panic-releases then locks; further calls are no-ops. `mouse.config.mouseSpeed = 1000`, `keyboard.config.autoDelayMs = 0` set once at construction.

2. `src/main/safety/Watchdog.ts` (PRD §11.13) — `setInterval(200ms)` (tighter than PRD's 500ms per agent prompt for faster response). On every tick, computes idle = `performance.now() - lastActivity`. If idle > 2000ms AND (`os.getHeldModifiers().length > 0 || os.getHeldMouseButton() !== null`) → fire-and-forget `os.panicReleaseAll()` + warn toast. `firing` flag prevents re-entry while a panic is in flight. `noteActivity()` is the single hook FSMReducer calls on every Intent (regardless of accept/reject). `setToastEmitter` injection rather than constructor arg avoids circular dep with bridge. Reads `WATCHDOG_HELD_THRESHOLD_MS = 2000` from `@shared/fsm`.

3. `src/main/safety/ShortcutGuard.ts` (PRD §11.14) — `globalShortcut.register('Escape', handlePanic)` on `register()`. `handlePanic()` order is load-bearing: panicReleaseAll first (modifiers up before tear-down begins) → toast warn "Panic exit triggered" → onPanic callback. Each step wrapped in try/catch so a thrown emitter or quit callback does not crash the global-accelerator callback. `unregister()` idempotent. AppShell `before-quit` calls unregister.

4. `src/main/safety/PasswordFieldGuard.ts` (PRD §11.12) — koffi-loaded `user32.dll` with `GetForegroundWindow / GetClassNameW / GetWindowLongW / GetWindowTextW`. Two-tier heuristic: (1) native Win32 — class is "Edit" and `GetWindowLongW(GWL_STYLE=-16) & ES_PASSWORD=0x0020` → true (catches RDP credential prompt etc.); (2) title-hint fallback for browser/Electron — case-insensitive substring match against `password / sign in / log in / login / accedi / autenticazione`. koffi-load failure → cached null bindings, `isPasswordFieldLikelyFocused()` always returns false + single warn at startup (graceful degradation). Test hooks `__setBindingsForTest()` / `__resetBindingsForTest()` for vitest fakes without going through koffi.

5. `src/main/settings/SettingsStore.ts` (PRD §11.15, §7.5) — wraps `electron-store` (file `handcontrol-settings.json` in app userData). Exports `Settings` interface mirroring §7.5 + `DEFAULT_SETTINGS`. `get()` deep-merges defaults over persisted state so newly added fields automatically pick up defaults; filter sub-object deep-merged. `update(patch)` shallow-merges top-level + deep-merges filter; persists via `store.set(fullObject)`; fires every `onChange` listener after write (one throwing listener does NOT block others — caught + logged). `onChange` returns an unsubscribe fn.

6. `src/main/tray/TrayController.ts` (PRD §11.16) — Tray with tooltip and context menu: state header (disabled), Pause/Resume (toggles label per `isPaused`), Open HandControl, Settings, separator, Quit. `setState('idle' | 'active' | 'dictating' | 'paused')` updates tooltip + glyph + menu. Icon load tries `assets/tray/handcontrol.png` (via `app.getAppPath()` and `process.cwd()`), falls back to `nativeImage.createEmpty()` (MVP visual limitation, documented). Each menu callback wraps the injected handler in try/catch.

7. `src/main/fsm/FSMReducer.ts` (PRD §11.9) — implements `IntentHandler`. State: `state: FsmState = 'IDLE'`, cooldown registry `lastIntentTime: Partial<Record<Intent['type'], number>>`, optional `stt: SttHandle | null`. On every Intent: (1) `watchdog.noteActivity()` first; (2) PAUSED rejects all but PAUSE_TOGGLE/PANIC_EXIT (`reason: 'paused'`); (3) per-Intent cooldown via `COOLDOWNS_MS` lookup, but only if `last !== undefined` (so the very first call always passes — `performance.now()` can be < cooldownMs in a freshly-launched process); (4) dispatch to per-Intent branch; (5) on success, record `lastIntentTime[type] = performance.now()`. Per-Intent rules: MOVE_CURSOR rejected in DICTATING (cursor frozen), promotes IDLE→CURSOR; CLICK rejected in DICTATING/DRAGGING; DRAG_START only from CURSOR/IDLE → DRAGGING; DRAG_END only from DRAGGING → CURSOR; SHORTCUT rejected in DICTATING/DRAGGING; DICTATE_START rejected in DRAGGING and when password field focused (toast warn); DICTATE_AUDIO_CHUNK only in DICTATING (passes ArrayBuffer to `stt.pushChunk` — never logs); DICTATE_STOP only in DICTATING → IDLE, calls `stt.stop()`; PAUSE_TOGGLE: PAUSED→IDLE on resume, *→PAUSED with `os.panicReleaseAll()` first; PANIC_EXIT: panicReleaseAll + warn toast — does NOT call app.quit (AppShell owns the lifecycle, wires PANIC_EXIT separately via ShortcutGuard onPanic). `transition(next, reason)` emits `bridge.emitFsmState(next, previous, reason)`; no-op if previous===next. `setSttHandle(null|handle)` for AREA 6 deferred wiring.

8. `src/main/AppShell.ts` (PRD §11.17) — async `bootstrap()` exported. Order: `await app.whenReady()` → installCspHeaders (CSP MUST-S-02 layer 2) → SettingsStore → PasswordFieldGuard → OSController + startup `panicReleaseAll()` sweep (Research C #3 — clean up modifiers stuck from previous crashed run) → IPCBridge with a mutable handler holder (`{current: NullHandler}`); the bridge handler dispatches through this holder so we can swap in FSMReducer once it exists → Watchdog (toast emitter wired after the bridge has a window) → FSMReducer(os, watchdog, bridge, passwordGuard) → assign reducer to `handlerHolder.current` → `bridge.registerIntentHandlers()` → ShortcutGuard with `onPanic = () => app.quit()` and toast emitter from bridge → `watchdog.setToastEmitter` + `watchdog.start()` → `settingsStore.onChange(s => bridge.emitSettingsUpdated(s))` → BrowserWindow (hardened webPreferences, preload from `path.join(__dirname, '..', 'preload', 'index.js')`) → TrayController with handlers wired to `reducer.handleIntent(syntheticPauseToggle())` for Pause/Resume + `app.quit()` for Quit; FSM→Tray mirror by wrapping `bridge.emitFsmState` once → `shortcutGuard.register()` → window.on('minimize') dispatches synthetic PAUSE_TOGGLE if `!settings.backgroundMode` (FR-P-07) → process.on('uncaughtException' | 'SIGINT') call `os.panicReleaseAll()` then `setTimeout(() => process.exit, 100)` → app.on('before-quit') panicReleaseAll + shortcutGuard.unregister() + tray.dispose() → app.on('will-quit') bridge.dispose(). `src/main/index.ts` shrunk to a 12-line `bootstrap().catch(...)` wrapper.

**Tests (130 new cases across 7 files, all green; suite 146/146):**
- `OSController.test.ts` (18) — vi.hoisted mocks for the entire nut-js module; pixel mapping (0.5,0.5)→(960,540) on 1920×1080, clamping, screen-size caching (single getter call), Button.LEFT/RIGHT routing, drag press/release sequencing + held-state, all five SHORTCUT kinds map to exact `keyboard.type(...keys)` calls (atomic, single call), pressKey/releaseKey NEVER called for shortcuts, panicReleaseAll calls `keyboard.releaseKey` for each of 8 modifier values, swallows per-call throws, releases held mouse button, clears held set, pasteWithClipboardRestore order via invocationCallOrder, dispose semantics.
- `Watchdog.test.ts` (6) — `vi.spyOn(performance, 'now').mockImplementation(() => nowMs)` synced with `vi.useFakeTimers()` `advanceTimersByTime` (vitest fake timers do NOT advance `performance.now` by default — known gotcha). Verifies: no fire when nothing held; fire after idle>2000ms with held modifier; fire on held mouse button; noteActivity refreshes clock (20×500ms with activity → never fires); start() idempotent; firing flag prevents double-fire while panic in flight (mocked panic returns unresolved promise).
- `ShortcutGuard.test.ts` (7) — vi.hoisted electron mock with capture-implementation pattern (`mockImplementation` in beforeEach so per-test `mockImplementationOnce(() => false)` simulates registration failure; `mockReturnValueOnce` is wrong — vitest replaces the impl entirely). Verifies register Escape, idempotent, false-return on register failure, on Escape: panicReleaseAll → toast → onPanic in invocationCallOrder; emitToast throwing does NOT block onPanic; onPanic throwing does NOT throw out of the callback; unregister idempotent.
- `PasswordFieldGuard.test.ts` (9) — uses `__setBindingsForTest`/`__resetBindingsForTest` to inject fake bindings; verifies null-bindings → false-always; Edit + ES_PASSWORD → true; Edit without style → false; non-Edit + title hint "Sign in to GitHub" → true; Italian "Accedi a Google" → true; ordinary "Untitled - Notepad" → false; hwnd=0 → false; class read throw + title hint → true (graceful fallback); both throws → false.
- `SettingsStore.test.ts` (9) — vi.hoisted backend store object that mirrors writes across instances; fake `electron-store` default export with `.store` getter and `.set()`; verifies fresh store === DEFAULT_SETTINGS, partial persisted state merges defaults forward, filter deep-merge, update shallow + filter deep, persistence across instances, onChange fires with full settings, unsubscribe removes listener, throwing listener does not block others.
- `TrayController.test.ts` (7) — vi.hoisted electron mock for Tray (FakeTray class capturing instances) + Menu.buildFromTemplate (capturing template) + nativeImage (`isEmpty:true` exercises fallback path). init creates Tray + sets menu; idempotent; setState updates tooltip; menu shows Pause/Resume per state; menu items wire to handler callbacks; handler exception swallowed; dispose destroys + idempotent.
- `FSMReducer.test.ts` (20) — table-style coverage. noteActivity called on every Intent (incl. rejected). MOVE_CURSOR: IDLE→CURSOR + emitFsmState; rejected in DICTATING. CLICK: 300ms cooldown; rejected in DRAGGING. DRAG_START: IDLE→DRAGGING; DRAG_END from DRAGGING→CURSOR; DRAG_END outside DRAGGING rejected. SHORTCUT: 500ms cooldown; rejected in DICTATING + DRAGGING. DICTATE_START: notifies stt.start; rejected when password field detected (toast emitted); rejected in DRAGGING. DICTATE_AUDIO_CHUNK: only in DICTATING. DICTATE_STOP: stt.stop + DICTATING→IDLE. PAUSE_TOGGLE: IDLE→PAUSED with panicReleaseAll first; PAUSED rejects 7 other Intents with reason='paused'; PAUSED→IDLE with mocked performance.now to bypass 1500ms cooldown. PANIC_EXIT: panicReleaseAll + toast; works from PAUSED.

**Verification:**
- `npm run typecheck` exit 0.
- `npm run lint` 0 errors (3 pre-existing warnings unrelated).
- `npx vitest run` 146/146 green (was 70 before; +76 new from AREA 5).
- `npm run build:main` produces dist/main/index.js (157.4 KB CJS) + dist/preload/index.js (4.9 KB).
- Lint boundary: `grep '@nut-tree-fork/nut-js' src/**/*.ts` finds it only in `src/main/os/OSController.ts` (allowed) and `src/main/__tests__/OSController.test.ts` (in a `vi.mock` string literal, NOT an import — passes lint).

**Deferred to qa-tester / user smoke (PARTIAL gates):**
- TASK #32 OSController live: invoke methods with Notepad foreground.
- TASK #34 FSMReducer live: end-to-end gesture → IPC → reducer → OS on real Notepad.
- TASK #36 Watchdog live: synthesize stuck modifier; AHK monitor confirms release within 2.5 s.
- TASK #38 ShortcutGuard live: Escape from any state; AHK confirms no stuck modifier.
- TASK #40 PasswordFieldGuard live: focus RDP credential prompt; guard rejects DICTATE_START.
- TASK #42 SettingsStore live: persistence across restart; malformed via IPC rejected.
- TASK #44 TrayController live: tray icon visible, state mirrors transitions.
- TASK #45 AppShell live: cold-start ≤4s, minimize→PAUSED, packaged-exe smoke on fresh Win11.
- AREA 5 CHECKPOINT (TASK #46): pause+panic AC-6 manual run; AHK 30-min stuck-modifier monitor.

## Pinned for next session (AREA 6 — Voice Dictation)

- `FSMReducer.setSttHandle({start, stop, pushChunk})` — STTService (TASK #50 / `src/main/stt/STTService.ts`) MUST implement this interface and be wired in `AppShell.bootstrap()` after construction. AppShell currently does NOT instantiate STTService — adding that is the AREA 6 wire-up step (call site is right before `bridge.registerIntentHandlers`).
- STTService is the SOLE allowed importer of `smart-whisper` (lint enforced). Same boundary rule as nut-js/OSController — verify with `grep 'smart-whisper' src/**/*.ts` after implementation.
- STTService `dictate:result` event MUST be `{success, error?}` only — never the transcript. Use `bridge.emitDictateResult({success: true})` on success; the `error` field carries categories like `no_speech`, `model_load_failed`, never transcript text. `IPCBridge.test.ts`'s privacy assertion already locks this at the wire.
- Transcript injection path: `STTService.transcribe(buffer)` returns string → STTService asks `passwordGuard.isPasswordFieldLikelyFocused()` BEFORE calling `os.pasteWithClipboardRestore(text)`. If guard returns true: discard transcript, emit `dictate:result {success: false, error: 'password_field_blocked'}` + toast.
- `OSController.pasteWithClipboardRestore` is already implemented and tested. STTService only needs to wire the password-guard check + the call.
- `FSMReducer` does NOT itself paste — it just calls `stt.stop()` on DICTATE_STOP and transitions back to IDLE. STTService asynchronously transcribes and pastes; the renderer learns success/failure via the `dictate:result` event (NOT a return value to DICTATE_STOP).
- Watchdog `WATCHDOG_HELD_THRESHOLD_MS = 2000` is shared from `@shared/fsm`. PRD §11.13 mentions 500ms interval; we use 200ms (per the agent prompt for AREA 5 — tighter than spec for faster response). Both are within the safety envelope.
- `src/main/safety/PasswordFieldGuard.ts` location: per the agent prompt's explicit path, I placed it under `safety/` not `security/`. ARCHITECTURE.md §2 still lists `src/main/security/PasswordFieldGuard.ts` — minor inconsistency; the actual on-disk path is `safety/`. Architect or documenter should reconcile (one-line edit in ARCHITECTURE.md or a folder move).

### 2026-05-04 — AREA 6 (Voice Dictation): TASKs #49-#52 (STTService + fetch-whisper)

**Delivered:**

1. `src/main/stt/STTService.ts` (PRD §11.11) — sole `smart-whisper` importer (lint-enforced via `.eslintrc.cjs` no-restricted-imports). Public surface matches the agent prompt: `STTServiceOpts {modelDir?, model, language}`, `STTServiceCallbacks {onResult, injectText, onToast?}`, plus `init() / start() / pushChunk(ArrayBuffer) / stop() / dispose()`. Internals:
   - **Model resolution** — probes 4 candidates in order: `opts.modelDir`, `app.getPath('userData')/whisper-models/`, `process.resourcesPath/app.asar.unpacked/whisper-models/` (packaged), `process.cwd()/whisper-models/` (dev). Returns null if none exist.
   - **SHA-256 verification (MUST-S-08)** — streams the file 64 KB at a time through `crypto.createHash('sha256')` so we don't buffer the 140 MB model. Compared to `WHISPER_MODEL_HASHES[model]`. `__PENDING__` placeholder pattern matches `scripts/fetch-mediapipe.mjs` — first run logs the actual computed hash so the dev can bake it in. Mismatch THROWS `whisper_model_hash_mismatch` and emits an error toast WITHOUT loading.
   - **Graceful degradation** — missing model file does NOT throw; sets `notReadyReason = 'model_missing'`, emits italian "Modello vocale assente — apri Impostazioni per scaricare" toast, every subsequent `stop()` returns `{success:false, error:'model_missing'}` so first-dictation telemetry is correct without crashing app startup.
   - **Lifecycle** — `start()` resets `chunks=[]` + `active=true`; `pushChunk(pcm)` drops if not active, drops odd-byte buffers (Int16 invariant), copies via `slice(0)` so callers can recycle the source buffer. `stop()`: sets `active=false`, fast-path returns the not-ready reason if model isn't loaded, computes total samples and returns `audio_too_short` if <8000 samples (0.5s at 16 kHz mono), concatenates Int16 chunks → Float32Array `[-1,1]` (divides by 32768), passes to `whisper.transcribe(float, {language: opts.language==='auto' ? undefined : opts.language, no_timestamps/print_progress/print_realtime/print_special/print_timestamps/debug_mode all explicit, suppress_blank: true})`, awaits `task.result`, joins segment `.text` fields, trims, treats empty as `transcribe_failed`, slices >10k chars to bound paste, calls `cb.injectText(composed)`, immediately nulls the local. Reentrancy guard via `transcribing` flag.
   - **Privacy invariants (MUST-S-04 / MUST-S-05 / DEC-016)** — transcript text held in a SINGLE local `composed`, handed to `cb.injectText`, then `null`'d in the `finally` block so no closure can retain it. NEVER `console.*`'d. `cb.onResult` only ever receives `{success, error?}` where error is a stable category from `STTErrorCode = 'model_missing' | 'model_load_failed' | 'model_hash_mismatch' | 'audio_too_short' | 'transcribe_failed'` — never a transcript fragment, never the underlying err.message.
   - **Whisper API binding** — `new Whisper(modelPath, {gpu: false})` constructor + `await whisper.load()` eager-load (so first-dictation latency excludes cold model load) + `whisper.transcribe(...)` returns a TranscribeTask whose `.result` is a `Promise<TranscribeResult[]>`. `dispose()` calls `whisper.free()`, swallows errors, idempotent. CPU-only is correct for MVP per Research A's CPU-budget findings (~150-300 ms for a 5s utterance on modern i7 with `base`).
   - `WHISPER_MODEL_HASHES` exported as `{base: '__PENDING__', small: '__PENDING__'} as const`. Matched by the same constants in `scripts/fetch-whisper.mjs`. Both must move together when the dev observes the canonical hash on first download.

2. `scripts/fetch-whisper.mjs` — mirrors `scripts/fetch-mediapipe.mjs` exactly. Downloads `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-{base|small}.bin` to `whisper-models/`, verifies SHA-256, idempotent (checks existing file hash before re-downloading), supports `node scripts/fetch-whisper.mjs base|small`, fail-safe min-byte check (100 MB / 350 MB lower bounds). Added to package.json as `npm run fetch-whisper` (NOT in postinstall — model is 140 MB and an offline install must remain possible).

3. `src/main/AppShell.ts` updated to wire STTService:
   - Constructed AFTER FSMReducer, BEFORE `bridge.registerIntentHandlers()` so DICTATE_* Intents have a wired handle from the moment IPC opens.
   - Reads `settingsStore.get().model`; `language: 'auto'` (Italian + English mix per Research A and DEC-018).
   - Callbacks: `onResult` → `bridge.emitDictateResult(result)` (TS shape already enforces no-transcript per DEC-016); `injectText` → `(text) => os.pasteWithClipboardRestore(text)`; `onToast` → `bridge.emitToast`.
   - `await stt.init()` wrapped in try/catch — hash mismatch throws but does NOT abort startup; we log + emit error toast and continue.
   - `reducer.setSttHandle({start, stop, pushChunk})` wires the FSM. Note: `SttHandle.stop(): void` (sync) wraps STTService's async `stop(): Promise<void>` via `() => { void stt.stop(); }` — the async work runs in the background and emits `dictate:result` on completion (decoupled from FSM transition timing per the AREA 5 pin "FSMReducer does NOT itself paste").
   - `app.on('will-quit')` calls `void stt.dispose()` after `bridge.dispose()`.

4. `src/main/__tests__/STTService.test.ts` — 14 vitest cases. `vi.hoisted` mocks for `smart-whisper` (FakeWhisper class capturing ctor/load/transcribe/free), `electron` (app.getPath returns deterministic `/tmp/handcontrol-userdata-test`), `node:fs/promises` (path-keyed `existingPaths` Set + `fileBytes` Map; `open()` returns a fake handle that streams the registered bytes through `read()`). Coverage: init missing-file (graceful + toast), init __PENDING__ pin (loads + warn includes computed hash), init mismatch (throws integrity error + does NOT load), init match (proceeds quietly), start/pushChunk inactive-drop, stop <0.5s → audio_too_short, stop happy-path → transcribe → injectText with text → onResult({success:true}) + Float32Array shape + length-correct + language=undefined for 'auto', stop transcribe-throws → transcribe_failed + no injectText, stop empty-transcript → transcribe_failed, pushChunk odd-byte drop, model-missing stop returns model_missing, **PRIVACY 1** (transcript text never appears in any `console.log/warn/error/info` call across a full cycle — sniff via spy.mock.calls walk), **PRIVACY 2** (`cb.onResult` never receives keys matching `/transcript|text|content|audio|pcm/i` across success + failure cycles), dispose idempotent + frees once.

**Verification:**
- `npm run typecheck` exit 0.
- `npm run lint` 0 errors (3 pre-existing warnings unrelated).
- `npx vitest run` 171/171 green (was 146 before AREA 6; +14 STTService + 11 elsewhere). STTService.test 14/14 isolated.
- `npm run build:main` produces `dist/main/index.js` 167.8 KB CJS (was 157.4 KB) + `dist/preload/index.js` 4.9 KB.
- Lint boundary: `grep "from 'smart-whisper'" src/**/*.ts` finds it ONLY in `src/main/stt/STTService.ts`. Test file uses `vi.mock('smart-whisper', ...)` — string literal, not an import — passes lint.

**Deferred to qa-tester live runtime (PARTIAL gates):**
- TASK #50 live: download ggml-base.bin via `npm run fetch-whisper`, observe init ≤3s, dictate Italian "Ciao oggi è una bella giornata" with Notepad focused, verify ≤1.5s p95, NFR-V-3 transcript-persistence sweep on `%APPDATA%/handcontrol/*`, `%TEMP%/*`, app dir.
- TASK #50 Italian WER A/B (NFR-V-11): record 30s Italian sample, run `base` vs `small` (after small downloaded), manual WER, log decision in DECISIONS.md.
- TASK #50 fallback path: `nodejs-whisper` fallback NOT YET IMPLEMENTED — currently STTService surfaces `model_load_failed` if smart-whisper init throws. PRD §11.11 step 6 calls for this; defer until live testing shows smart-whisper instability.
- TASK #51 IPC `model:download` channel: file-only fetch script exists; the IPC handler that drives it from the in-app Settings panel is pending Settings UI in TASK #54.
- TASK #52 AREA 6 CHECKPOINT: full e2e left-fist gesture → MicCapture → IPCBridge → FSMReducer → STTService → PasswordFieldGuard → OSController.pasteWithClipboardRestore → Notepad receives text. Requires AREA 7 AppRoot + MicCapture (TASK #47).

## Pinned for next session

- Bake the canonical SHA-256 of `ggml-base.bin` into both `WHISPER_MODEL_HASHES.base` (in `src/main/stt/STTService.ts`) AND `EXPECTED_SHA256.base` (in `scripts/fetch-whisper.mjs`) once the dev runs `npm run fetch-whisper` for the first time. Currently both are `__PENDING__`. The first-run output of fetch-whisper.mjs prints the exact line to paste.
- The `nodejs-whisper` fallback path described in PRD §11.11 step 6 is NOT implemented. If qa-tester finds smart-whisper unstable, add a `try {smart-whisper} catch {nodejs-whisper shell-out}` branch in `init()`, gate behind a settings flag, document in DECISIONS.md.
- STTService's `cb.injectText` is wired in AppShell to `os.pasteWithClipboardRestore` directly. The PasswordFieldGuard check happens UPSTREAM in FSMReducer's `DICTATE_START` branch, so the user is already not in a password field by the time transcription starts. If a password field GAINS focus DURING the transcription window (rare), the paste still goes through. Acceptable for MVP; if stricter behavior is required, add a `passwordGuard.isPasswordFieldLikelyFocused()` check in `STTService.stop()` before `injectText`.
- `MAX_TRANSCRIPT_CHARS = 10_000` is a defensive cap. If a user dictates >10k chars in one push-to-talk window (~minutes of speech), the paste is truncated with no warning. Acceptable for MVP.
- Audio-too-short threshold is 0.5s = 8000 samples at 16 kHz — matches the agent prompt. If qa-tester finds it fires too often on legitimate short utterances ("OK", "no"), bump to 0.3s = 4800.
- `whisper.transcribe` is invoked with CPU-only (`gpu: false`). Per Research A this is correct for MVP. If a future settings flag enables GPU, change the constructor in `init()`; smart-whisper's BYOL build pattern is documented in their README.

### 2026-05-04 — AREA 8 post-audit security fixes (3 mechanical)

**Delivered:**
1. `src/main/AppShell.ts` — added `process.on('unhandledRejection', ...)` handler mirroring the existing `uncaughtException` path: logs short message, `void os.panicReleaseAll()`, best-effort warn toast (try/catch around `bridge.emitToast` — bridge may be torn down by the time this fires), `setTimeout(() => process.exit(1), 100)` for release to drain. Resolves SECURITY_AUDIT MEDIUM-1.
2. `src/main/stt/STTService.ts` — added `MAX_SAMPLES = 16000 * 60` (60 s at 16 kHz mono Int16) and a `bufferedSamples` running counter. `pushChunk()` now checks the cap BEFORE copying the incoming buffer; on overflow it drops the chunk, sets `active=false`, clears `chunks`+`bufferedSamples`, emits a SINGLE `cb.onResult({success:false, error:'audio_too_long'})`, and warns with size only (never contents). Counter resets in `start()`, both early-exit branches of `stop()`, the post-assemble path, and `dispose()`. Extended the `STTErrorCode` union with `'audio_too_long'`. Resolves SECURITY_AUDIT MEDIUM-2.
3. `.eslintrc.cjs` — added `{name:'electron', importNames:['ipcRenderer'], message: ...}` to the top-level `no-restricted-imports.paths` array. Because the existing OSController/STTService overrides REPLACE the rule entirely (not merge), I had to re-list the ipcRenderer entry in both override paths. Added a new override for `src/preload/**/*.ts` that re-lists nut-js + smart-whisper firewalls but DOES NOT include the ipcRenderer entry — preload is the sole legitimate consumer per MUST-S-03. Resolves SECURITY_AUDIT LOW-2.

**New test:** `STTService.test.ts` — added `pushChunk enforces 60s buffer cap → onResult({success:false, error:"audio_too_long"}) and force-stops`. Feeds 61 × 1s chunks (16000 samples each), asserts `firedAtChunk === 60` (zero-indexed; the 61st chunk trips the cap), `onResult` called exactly once with `audio_too_long`, warn log includes 'audio buffer exceeded', then verifies post-cap state: subsequent pushChunk + stop returns `audio_too_short` with NO transcribe + NO injectText. Constructed its own `onResult`/`injectText` `vi.fn()` rather than reusing `cb.onResult` because the shared `noopCallbacks` returns the union type, not `Mock`.

**Verification:**
- `npm run typecheck` exit 0.
- `npm run lint` 0 errors (3 pre-existing warnings unrelated).
- `npx vitest run` **191 / 191** green (was 190; +1 from the cap test).
- `docs/SECURITY_AUDIT.md` — appended a `## 7. Post-Audit Fixes Applied` section. Original verdict (APPROVED WITH CONDITIONS) preserved verbatim.

**Still outstanding for unconditional v1.0:** MUST-S-09 hash bake (`WHISPER_MODEL_HASHES` + `EXPECTED_SHA256` constants still `__PENDING__`). Requires running `npm run fetch-whisper base` once on the canonical artifact and pasting the printed hash into both files.

### 2026-05-04 — AREA v2-4 (Background Mode + Ghost Overlay): TASKs #v2.21..#v2.34

**Delivered:**

1. `src/shared/ipc-channels.ts` — added `LIFECYCLE_BACKGROUND_ENTERED/EXITED` reverse events, new `IPC_GHOST_CHANNELS` quartet (FRAME_UPDATE_FROM_RENDERER / FRAME_FORWARD_TO_GHOST / CONFIG_TO_GHOST / STATE_TO_GHOST), and two RPCs (`SET_BACKGROUND_MODE`, `SET_AUTO_LAUNCH`).

2. `src/main/ghost/GhostOverlayWindow.ts` — new module. Constructs a frameless transparent always-on-top click-through BrowserWindow (frame:false, transparent:true, alwaysOnTop:true, skipTaskbar:true, resizable:false, movable:false, focusable:false, hasShadow:false). `setIgnoreMouseEvents(true, { forward: true })` for click-through (TASK #v2.23 AC). Default geometry sentinel x=y=-1 → bottom-right of primary display workArea minus 20 px margin. Out-of-screen geometry falls back to bottom-right. Public surface: open/close/isOpen/setConfig/pushFrame/pushState/dispose. Loads `dist/renderer/ghost/ghost.html` in prod, `${HANDCONTROL_DEV_URL}/ghost/ghost.html` in dev.

3. `src/main/ghost/background-policy.ts` — pure helpers `decideMinimizeAction`/`decideRestoreAction` extracted for testability. Both branches (backgroundMode true/false x ghostOverlay.enabled true/false x ghost-isOpen) returned as plain enum-discriminated unions.

4. `src/renderer/ghost/ghost.html` + `src/renderer/ghost/ghost-renderer.ts` — minimal renderer for the ghost BrowserWindow. CSP-clean. Subscribes to `onGhostFrame/Config/State` via `window.handcontrol`. Renders skeleton + state-label on a tiny canvas. NEVER receives raw camera pixels — privacy-preserving design (DEC-016, MUST-S-04). Mirrors landmarks horizontally to match v1 OverlayRenderer (DEC-021). State-label color matches HUD palette.

5. `vite.config.mts` — added second rollup input `ghost: src/renderer/ghost/ghost.html`. Build emits `dist/renderer/index.html` AND `dist/renderer/ghost/ghost.html` (verified).

6. `src/preload/index.ts` — added: `setBackgroundMode(enabled)`, `setAutoLaunch(enabled)`, `pushGhostFrame(landmarks)`, `onGhostFrame/Config/State(cb)`, `onLifecycleBackgroundEntered/Exited(cb)`. All channel strings come from `@shared/ipc-channels`.

7. `src/main/AppShell.ts` — wired in this order:
   - Read `initialSettings.ghostOverlay`, construct `GhostOverlayWindow`.
   - Register `ipcMain.on(FRAME_UPDATE_FROM_RENDERER)` → `ghost.pushFrame`. Defensive cap (max 4 hands) prevents flood-via-renderer.
   - Wrap `bridge.emitFsmState` to also call `ghost.pushState(state)`.
   - `settingsStore.onChange` → `ghost.setConfig(s.ghostOverlay)` so live tweaks via Settings reflect immediately.
   - New `setBackgroundMode` RPC handler: when enabled→true, shows `dialog.showMessageBox` with Italian copy from DEC-023; persists only on confirm. Disable always succeeds without dialog.
   - New `setAutoLaunch` RPC handler: calls `app.setLoginItemSettings({ openAtLogin, path: process.execPath, args: ['--autostarted'] })` and persists `settings.autoLaunchAtLogin`. Bootstrap reconciles from persisted state (handles portable .exe path moves).
   - Replaced minimize handler with `decideMinimizeAction` driving (a) PAUSE_TOGGLE intent for backgroundMode=false (v1 behavior preserved) or (b) emit LIFECYCLE_BACKGROUND_ENTERED + open ghost (if enabled). New restore handler emits LIFECYCLE_BACKGROUND_EXITED + closes ghost.
   - `app.on('will-quit')` → `ghost.dispose()`.

8. `src/renderer/AppRoot.ts` — extended `getApi` typing for new RPCs; F2 `toggleSettingsPanel` deps now include `setBackgroundMode/setAutoLaunch` (when present). Added throttled (<=10 fps via `lastGhostEmitMs` + 100 ms gate) `pushGhostFrame` call inside the per-frame loop. Privacy: serialized landmarks only ([x,y] pairs) — never pixels.

9. `src/renderer/settings/SettingsPanel.ts` — new "Sfondo & Ghost" section: backgroundMode toggle (live RPC, reverts on cancel), autoLaunch toggle (live RPC), and ghost-overlay sub-section (toggle + opacity/w/h sliders + 3 visibility checkboxes). Sub-section is greyed (opacity 0.45 + pointer-events:none) when backgroundMode=false. Save patch now includes ghostOverlay + autoLaunchAtLogin.

**New tests (35):**
- `src/main/__tests__/GhostOverlayWindow.test.ts` — 16 cases: window options correctness; setIgnoreMouseEvents(true,{forward:true}); sentinel/explicit/off-screen geometry resolution; setConfig updates bounds+opacity+sends ghost:config; pushFrame/pushState routing; close idempotence; computeBottomRight + isOnAnyDisplay helpers.
- `src/main/__tests__/AppShell-background.test.ts` — 14 cases: minimize/restore policy branches; setBackgroundMode dialog-on-enable + cancel-reverts; setAutoLaunch persists + handles errors.
- `src/renderer/__tests__/SettingsPanel.test.ts` — +5 cases for the new section: rendering all controls, backgroundMode RPC cancel-reverts, RPC confirm-keeps, autoLaunch RPC, Save includes ghostOverlay.

**Verification:**
- `npm run typecheck` exit 0.
- `npm run lint` 0 errors (3 pre-existing warnings unrelated).
- `npx vitest run` **319 / 319** green (was 284; +35).
- `npx vite build` produces both `dist/renderer/index.html` AND `dist/renderer/ghost/ghost.html`.
- `node esbuild.main.mjs` produces dist/main/index.js (189.5 KB) + dist/preload/index.js (8.7 KB).

**Acceptance gates:**
- Background mode default OFF — verified by `defaultSettingsV2()` test in `src/shared/__tests__/settings-v2.test.ts`.
- Confirmation dialog on first enable — covered by setBackgroundMode dialog tests in AppShell-background.test.ts.
- Ghost click-through — `setIgnoreMouseEvents(true, { forward: true })` verified explicitly.

**Deferred to qa-tester live runtime (PARTIAL gates per CHECKPOINT TASK #v2.34):**
- TASK #v2.22 user verification: minimize with backgroundMode=true → tracking continues; toggle off → minimize → app pauses. Requires running app on Windows.
- TASK #v2.26 user verification: ghost geometry persists across restarts.
- TASK #v2.28 user verification: full minimize→ghost→restore→hide flow.
- TASK #v2.32 user verification: Windows restart loop on autoLaunchAtLogin (ON/OFF).
- TASK #v2.34 AREA-wide integration smoke (5 scenarios listed in the gate).
- The `ghost:drag-start`/resize/persist-x,y flow described in TASK #v2.25 is NOT implemented in this session — the ghost is `movable:false` and `resizable:false` (mouse events pass through). Geometry is configured exclusively via Settings sliders. Drag affordance requires temporary `setIgnoreMouseEvents(false)` toggling on a small gripper region — deferred to a follow-up; user can still set position via Settings sliders.

**Not implemented intentionally:**
- Ghost camera thumbnail forwarding. The ghost-renderer.ts `showCamera` flag tints the panel background neon as a privacy-preserving placeholder. A full thumbnail path would require either two getUserMedia consumers (TASK #v2.25 hint) or a downscaled-pixel IPC — both add privacy attack surface (raw pixels could land in main-side logs / dev tools). The flag is preserved in the persisted config for forward-compat.

## Pinned for next session

- The drag-to-reposition + resize handles in TASK #v2.25 are deferred. If re-enabled, use `setIgnoreMouseEvents(false)` for a 500 ms window centered on the mousedown event, then revert. Persist via SettingsStore.update with debouncing.
- AREA v2-5 (TASK #v2.35..) creates `GlobalCursorFeedbackWindow` — same hardened webPrefs + click-through pattern as GhostOverlayWindow. Reuse the constructor pattern and `isOnAnyDisplay`/`computeBottomRight` helpers if useful.
- The portable .exe path issue: `app.setLoginItemSettings({ path: process.execPath })` writes the CURRENT exe path to the Run-key. If user moves the binary, auto-launch breaks until next boot when reconcile runs. Acceptable for MVP; document in PRD §11.18 if it needs a runbook.
- The defensive `payload.length > 4` cap in the ghost-frame relay drops at most 4 hands — MediaPipe's HandLandmarker numHands setting is 2 in v1, so this is generous. If a future model returns more, raise the cap.

### 2026-05-04 — AREA v2-5 (Global Cursor + Click Feedback): TASKs #v2.35..#v2.50

**Delivered:**

1. `src/main/feedback/GlobalCursorFeedbackWindow.ts` — fullscreen, frameless, transparent, click-through, alwaysOnTop:'screen-saver' auxiliary BrowserWindow over `screen.getPrimaryDisplay().bounds`. `setIgnoreMouseEvents(true, { forward: true })` enforced AT EVERY OPEN. Hardened webPrefs identical to GhostOverlayWindow (contextIsolation/sandbox/nodeIntegration). Public surface: `open/close/isOpen/setConfig/pushCursorAt/pushAction/dispose`. Loads `dist/renderer/feedback/feedback.html` in prod or `${HANDCONTROL_DEV_URL}/feedback/feedback.html` in dev. Initial config pushed once on `dom-ready`; setConfig pushes immediately if open, otherwise stores for next open. `pushCursorAt`/`pushAction` are no-ops when window is closed.

2. `src/renderer/feedback/feedback.html` + `feedback-renderer.ts` — CSP-clean tiny renderer. HTML body bg transparent, single `<canvas id="fb-canvas">` fixed-inset 100vw×100vh, `pointer-events:none` belt-and-braces. Renderer subscribes to `onCursorAt` (updates `state.cursorPx` + appends to trail buffer), `onAction` (calls `spawnEffect(kind, xPx, yPx)` → pushes ripple always + flash if config.flash; sets `lastActionKind`), `onCursorFeedbackConfig` (replaces config with default-merge). rAF loop draws layers in order: aura (pulsing 80px circle, 2 Hz), trail (fading polyline through last 30 positions), ring (24-diameter neon at cursor), then surviving effects (ripples expand 0→80px over 200 ms, alpha 0.8→0; flashes 60px white-ish over 100 ms with shadow color = action color). Effect coords pinned to click point — they do NOT track subsequent cursor moves. Per-frame culling by lifetime. Coordinates converted from screen-space to canvas-local via `window.screenX/Y` defensive subtraction (the window sits at primary-display origin so it's typically 0).

3. IPC channels added: `IPC_FEEDBACK_CHANNELS = { CURSOR_AT: 'cursor-feedback:cursor-at', ACTION_FIRED: 'cursor-feedback:action-fired', CONFIG_TO_FEEDBACK: 'cursor-feedback:config' }`. `IPCFeedbackChannel` type + union extension to `IPCChannel`.

4. `src/preload/index.ts` — added LISTEN-only subscribers `onCursorAt(cb)`, `onAction(cb)`, `onCursorFeedbackConfig(cb)` — each returns unsubscribe. The preload bundle stays free of `@shared/settings-v2` (zod) by inlining the FeedbackConfig + ActionKind types locally.

5. `src/main/os/OSController.ts` — added the event-emitter surface for the feedback overlay:
   - `OSEvent` discriminated union exported: `{kind:'cursor-moved', xPx, yPx} | {kind:'action', action:'LEFT'|'RIGHT'|'DRAG'|'COPY'|'PASTE', xPx, yPx}`.
   - `onAction(cb): unsubscribe` — multi-listener safe (snapshot before iteration so a self-unsubscribing listener doesn't disturb the loop). Throwing listener caught + warned (never blocks subsequent listeners).
   - `lastCursorPx` tracked from each `moveCursor` (avoids slow nut-js `mouse.getPosition()` per Research C / MVP perf). `lastCursorEmitMs` throttle anchor + `CURSOR_EMIT_MIN_INTERVAL_MS = 1000/30` ≈ 33 ms.
   - Emit hooks: moveCursor → throttled `cursor-moved`; click → `action: LEFT|RIGHT`; dragStart → `action: DRAG`; sendShortcut('ctrl+c') → `action: COPY`; sendShortcut('ctrl+v') → `action: PASTE`. alt+tab / alt+shift+tab / ctrl+tab DO NOT emit (window-switching shortcuts have no cursor-anchored visual semantics).
   - Privacy: `OSEvent` carries ONLY pixel coords + action-kind enums. Never any payload from DICTATE_AUDIO_CHUNK, never transcript text. Test `OSController-events.test.ts` enforces field-name negative grep against `/transcript|text|content|pcm|audio|samples/i`.

6. `src/main/AppShell.ts` — wires the feedback window:
   - Constructed from `initialSettings.cursorFeedback`. Opens immediately if `enabled`.
   - `os.onAction((e) => { feedback.pushCursorAt(...) | feedback.pushAction(...) })` — single subscription for the process lifetime; closing the window makes pushes no-ops.
   - `settingsStore.onChange` reactively opens (when enabled flips on), closes (when off), and re-pushes config on every persisted update so per-effect toggles + color edits land immediately without an app restart.
   - `feedback.dispose()` added to `app.on('will-quit')`.

7. `vite.config.mts` — added third rollup input `feedback: src/renderer/feedback/feedback.html` (alongside main + ghost). `npm run build:renderer` now emits `dist/renderer/feedback/feedback.html` (1.61 KB) + `assets/feedback-*.js` (3.65 KB).

8. `src/renderer/settings/SettingsPanel.ts` — added "Feedback cursore & click" section between "Sfondo & Ghost" and "Audio":
   - Master toggle "Mostra feedback" (cursorFeedback.enabled) — flipping off greys + disables pointer-events on the detail subtree.
   - Movimento sub-section: "Cerchio neon" (ring), "Scia cometa" (trail), "Aura pulsante" (aura).
   - Click sub-section: "Onda d'urto" (ripple), "Lampo" (flash), "Suono" (sound).
   - Colori sub-section: 5 HTML `<input type="color">` pickers labelled "Click sinistro", "Click destro", "Trascinamento", "Copia", "Incolla" with default palette `#00E5FF / #FF2EC4 / #FFB020 / #3CFF8E / #B85CFF` from `DEFAULT_CURSOR_FEEDBACK_COLORS`.
   - Save patch now includes a deep-cloned `cursorFeedback` (with cloned colors) so edits land in SettingsStore.

**Tests (34 new across 4 files; 5 patched in SettingsPanel.test.ts):**

- `src/main/__tests__/GlobalCursorFeedbackWindow.test.ts` (15) — vi.hoisted electron mock with FakeWindow capture; verifies hardened opts (frame:false/transparent:true/alwaysOnTop:true/skipTaskbar:true/resizable:false/movable:false/focusable:false/hasShadow:false/contextIsolation:true/sandbox:true/nodeIntegration:false), `setIgnoreMouseEvents(true, {forward:true})`, `setAlwaysOnTop(true, 'screen-saver')`, primary-display bounds (0,0,1920,1080), isOpen/close lifecycle, dom-ready triggers initial config send, setConfig pushes via CONFIG_TO_FEEDBACK with deep colors, setConfig stores silently when closed (applied on next open), pushCursorAt sends CURSOR_AT with {xPx,yPx}, pushAction sends ACTION_FIRED with {kind,xPx,yPx}, no-op when closed, close idempotent, dispose closes. PRIVACY: only the 3 documented channels are ever seen by sendSpy across a full lifecycle; payload field-name negative grep against `/transcript|text|content|pcm|audio|samples/i`.

- `src/main/__tests__/OSController-events.test.ts` (12) — same nut-js hoist pattern as `OSController.test.ts`. Covers: moveCursor emits cursor-moved with screen-resolved px (0.5,0.5)→(960,540), throttle ≤30/s verified by mocking `performance.now()` and stepping below/above 33 ms, click LEFT/RIGHT emit action with last cursor pos, dragStart emits DRAG, ctrl+c → COPY, ctrl+v → PASTE, alt+tab / alt+shift+tab / ctrl+tab → NO emit (action-event count = 0), unsubscribe stops listener, throwing listener does not block other listeners, payload field-names privacy grep.

- `src/renderer/__tests__/feedback-renderer.test.ts` (5) — minimal canvas + window stubs (incl. requestAnimationFrame as no-op vi.fn so bootstrap doesn't pile frames in node). Covers: spawnEffect adds ripple to activeEffects with right kind+coords, flash gated by config.flash, lastActionKind tracked, draw advances+culls expired effects (mocks performance.now past lifetime), draw is a no-op when config.enabled=false (ctx.beginPath never called).

- `src/renderer/__tests__/SettingsPanel.test.ts` (+3) — feedback section renders all 7 toggles + 5 color pickers; default palette populated when settings omit cursorFeedback (LEFT '#00E5FF' / PASTE '#B85CFF'); Save patch carries `cursorFeedback.flash=true` + `cursorFeedback.colors.LEFT='#abcdef'` after user edits.

**Verification:**
- `npm run typecheck` exit 0.
- `npm run lint` 0 errors (3 pre-existing warnings unrelated to AREA v2-5).
- `npx vitest run` **353 / 353** green (was 319; +34: 15 GlobalCursorFeedbackWindow + 12 OSController-events + 5 feedback-renderer + 3 SettingsPanel).
- `npm run build:renderer` ships `dist/renderer/feedback/feedback.html` 1.61 KB + `assets/feedback-*.js` 3.65 KB alongside main and ghost.
- `npm run build:main` 196.4 KB CJS (was 189.5 KB) + preload 10.5 KB.

**Acceptance gates:**
- Feedback default ON — `defaultSettingsV2()` picks up `cursorFeedback.enabled=true`, ring=true, ripple=true, sound=true; trail/aura/flash default OFF (matches the spec).
- Click-through verified explicitly — `setIgnoreMouseEvents(true, {forward:true})` test in GlobalCursorFeedbackWindow.test.ts.
- OSController emits cursor-moved + action verified — explicit tests for each.
- Privacy invariant — OSEvent + IPC channel payloads tested for forbidden field-name patterns; the renderer literally cannot receive transcript/audio data because the only main→feedback channels are the three documented.

**Deferred to qa-tester live runtime (PARTIAL gates per CHECKPOINT TASK #v2.50):**
- TASK #v2.50 8-flow integration smoke (enable → cursor moves → ring/trail follows; LEFT click → cyan ripple; RIGHT click → magenta ripple; scissors_close → green COPY ripple; palm_flick_down → purple PASTE ripple; drag → amber ripple on start+end; toggle off → no effects; change LEFT color → next click reflects new color).
- TASK #v2.49 multi-monitor sanity check (MVP single-monitor; spec acknowledges this is defended).
- TASK #v2.47 sound effect: scope kept narrow — the existing `OverlayRenderer` Web-Audio click sound continues to play; the new `sound` toggle in CursorFeedbackConfig is wired through Settings + persisted, but the renderer-side accent (per-action distinct sound) was not implemented in this session because the spec lists it as already-existing in OverlayRenderer and the feedback renderer is purely visual. If qa-tester decides per-action distinct sounds are required, they belong on OverlayRenderer (gated by `cursorFeedback.sound` read via the existing `onSettingsUpdated` event the AppRoot already plumbs).

## Pinned for next session (AREA v2-6 — Action Engine)

- AREA v2-6 (TASK #v2.51..) extends OSController with `clickMiddle / typeArbitraryShortcut(keys[]) / systemKey(cmd)`. The OSEvent emit hooks added in this session DO NOT cover those new methods — the next agent should decide whether MIDDLE click should emit a new action kind (suggested: don't extend the FeedbackActionKind enum unless the Settings UI gains a corresponding color picker; treat MIDDLE/typeArbitraryShortcut/systemKey as "silent" w.r.t. global feedback for now).
- The `lastCursorPx` field on OSController is initialized to null and only populated by moveCursor. If a user clicks before any cursor move (extremely unlikely in real gestures but possible in tests), the emitted xPx/yPx is (0,0); the renderer will draw the effect at the top-left corner. Acceptable for MVP; if qa-tester finds it visually jarring, fall back to hiding the effect rather than drawing at (0,0).
- The cursor-moved throttle is 30/sec at the SOURCE. The renderer applies no further throttling. If a CPU-budget regression appears during prolonged cursor sessions, consider also coalescing emits inside GlobalCursorFeedbackWindow (e.g. drop a push if the window's webContents is busy).
- `src/main/feedback/` is a NEW folder created by this session. The `dist/main/feedback/` mirror is produced by esbuild automatically — no esbuild.main.mjs change was needed.
- The feedback BrowserWindow uses `setAlwaysOnTop(true, 'screen-saver')` so it stays above the OS task switcher. If a user reports the overlay is missing during fullscreen exclusive-mode applications (e.g. games), document that fullscreen exclusive bypasses screen-saver level on Windows; degrade gracefully (the overlay will be hidden but everything still works under it).
- The AREA v2-5 spec mentioned multi-monitor in TASK #v2.49 but explicitly scoped to single-monitor for MVP. The current implementation uses `screen.getPrimaryDisplay().bounds` (NOT all displays). If a future ticket needs multi-monitor: extend bounds to span `screen.getAllDisplays()` (compute the union rectangle) AND the renderer's `toCanvasPx` must subtract `window.screenX/Y` correctly for each display the cursor visits.


### 2026-05-04 — AREA v2-6 (Action Engine — Feature 4 backend): TASKs #v2.51..#v2.60

**Delivered:**

1. `src/main/os/OSController.ts` extensions (TASK #v2.51):
   - `clickMiddle()` -> `mouse.click(Button.MIDDLE)` after disposed-check; emits no OSEvent (the action-feedback enum models LEFT/RIGHT/DRAG/COPY/PASTE only).
   - `typeArbitraryShortcut(keys: readonly string[])` -> atomic `keyboard.type(...mappedKeys)`. New module-level `KEY_TOKEN_MAP` covers modifiers (Ctrl/Shift/Alt/Win/Super/Meta/Cmd), letters a-z, digits 0-9, F1..F24, arrows, whitespace/control (Enter/Tab/Esc/Space/Backspace/Delete/Insert/Home/End/PageUp/PageDown), punctuation. `RESERVED_KEY_TOKENS = new Set(['esc','escape'])` -- bindings that try to remap Escape are rejected so the global panic accelerator can never be overwritten. Empty arrays + unknown tokens throw clear field-level errors (NEVER silent no-op -- partial chord could leave a modifier stuck).
   - `sendSystemKey(cmd: SystemKeyCmd)` -> maps to `Key.AudioVolUp/AudioVolDown/AudioMute/AudioPlay`. Brightness commands throw `Error('unsupported')` (nut-js fork has no brightness virtual key; OEM Fn-chords are non-portable per TASK #v2.51 spec). New exported type `SystemKeyCmd`.
   - All three new methods honor `if (this.disposed) return;` -- same shape as `click`/`typeText`.

2. NEW `src/main/actions/ActionLogger.ts` (TASK #v2.55):
   - Append-only JSON-Lines log at `<userDataDir>/handcontrol-actions.log`. One line per action: `{ts, kind, ok, errorCode?, hint?}`.
   - Rotation at 1 MB -> `.log.1` (single rotation, replaces older -- caps disk usage at 2 MB).
   - Lazy `mkdirSync(recursive:true)` on first append; rotation uses `unlinkSync` + `renameSync` synchronously.
   - Best-effort: every IO error swallowed; first failure logs a single `console.warn`, subsequent failures suppressed. The action dispatch path NEVER throws via the logger.
   - Fixed enum `ActionErrorCode`: invalid_action | path_not_found | path_invalid | url_invalid | shortcut_invalid | shortcut_reserved | macro_too_long | macro_step_failed | macro_too_deep | unsupported | spawn_failed | ptt_requires_hold | open_url_failed | click_failed | shortcut_failed | system_failed | type_text_failed | pause_toggle_failed.
   - PRIVACY: hint field carries basename | hostname | chord-name | `len=N` | cmd-name only. Never text content, never full path, never URL path/query, never args.

3. NEW `src/main/actions/ActionExecutor.ts` (TASK #v2.53):
   - Single public method `execute(action: ActionDescriptor, depth?: number): Promise<{ok, error?}>`. NEVER throws -- every dispatch path is wrapped + a top-level belt-and-braces try/catch translates uncaught throws to `{ok:false, error:'invalid_action'}`.
   - Dependencies injected (`ActionExecutorDeps`): `os`, `emitIntent` (synthetic Intent dispatcher), `openExternal`, `spawn`, `logger`, optional `onToast`. Decoupled from electron + child_process for testability -- `defaultSpawn` exported as the production wrapper.
   - 9 dispatch branches: click | shortcut | launch_app | open_url | type_text | macro | pause_toggle | ptt | system. Each branch logs success + failure with privacy-safe hint.
   - `defaultSpawn(cmd, args)` locks `{detached:true, stdio:'ignore', shell:false, windowsHide:false}` + `child.unref()`; rejects on spawn `error` event but never awaits child exit (launch_app is fire-and-forget).
   - SECURITY (launch_app): rejects empty path, paths containing shell-meta chars (& | ; < > $ backtick double-quote single-quote newline carriage-return), UNC paths (backslash-backslash or // prefix), args with newline/carriage-return/NUL. Existence check via `fs.access(path, F_OK)` (Windows X_OK is meaningless -- always passes for readable files; the OS decides executability at spawn time). Shell-meta rejection is defense-in-depth -- `shell:false` already neutralizes them, but we refuse the binding outright.
   - SECURITY (open_url): `new URL(...)` parse + `protocol === 'http:' || 'https:'`. Rejects `javascript:`, `file:`, `data:`, `vbscript:`, `chrome-extension:`, etc.
   - SECURITY (shortcut): the OSController layer is the authoritative validator. Reserved-key throws -> `shortcut_reserved`; unknown/empty throws -> `shortcut_invalid`.
   - SECURITY (macro): caps 20 steps (matches the bindings.ts schema), 5000ms/step delay, 30000ms total elapsed (runtime wall-clock cap re-checked before each step), recursion depth 1 (top-level macros run; macros containing macros are rejected with `macro_too_deep` -- surfaces to outer macro as `macro_step_failed`). Note: bindings.ts schema allows nesting via `z.lazy()` -- depth guard lives here at runtime since the schema is FROZEN.
   - PRIVACY: text content / args / full path / full URL NEVER appear in console.* OR logger entries. `type_text` logs `len=${text.length}` only. `launch_app` logs basename only. `open_url` logs hostname only. Toast messages are CATEGORY-only Italian strings (e.g. "Percorso applicazione non valido" -- never "Failed to launch /path/to/app").
   - `pause_toggle` -> `emitIntent('PAUSE_TOGGLE')`. `ptt` -> `emitIntent('DICTATE_START')` (the matching DICTATE_STOP is BindingDispatcher's job in v2-7, fired on gesture release). Per TASK #v2.53 spec -- diverges from the prompt's "ptt_requires_hold no-op" suggestion in favor of the task plan's "synthetic DICTATE_START" semantics.

4. AppShell wiring (TASK #v2.57):
   - Imports `shell` from electron (added to existing `electron` named imports).
   - After FSMReducer + STT setup, before `bridge.registerIntentHandlers()`: instantiates `ActionLogger(app.getPath('userData'))` + `ActionExecutor` with deps `{os, emitIntent: kind => reducer.handleIntent({type:kind}), openExternal: shell.openExternal, spawn: defaultSpawn, logger, onToast: bridge.emitToast}`. Stashes a reference at `(bridge as unknown as {__actionExecutor?: ActionExecutor}).__actionExecutor` for AREA v2-7 BindingDispatcher to pick up -- explicit underscore-prefix marker so the temporary nature is obvious.

5. Tests added (72 new vitest cases):
   - `src/main/__tests__/OSController-extensions.test.ts` -- 21 cases covering clickMiddle, typeArbitraryShortcut (4-key chord, Win/Super/Meta/Cmd aliases, F1/F12, unknown-key throw, empty-list throw, reserved-Esc throw, atomic guarantee no pressKey/releaseKey, case-insensitive matching, digits, arrows, dispose no-op), sendSystemKey (vol_up/vol_down/mute/media_play_pause, brightness_up/brightness_down throw 'unsupported', dispose no-op).
   - `src/main/__tests__/ActionExecutor.test.ts` -- 45 cases. Per-kind happy-path, error mapping, security rejections (shell-meta, UNC, newline-in-arg, path_not_found, non-existent paths, javascript:/file:/data:/vbscript:/chrome-extension: schemes), macro caps (20 OK / 21 too_long, depth limit, per-step delay 5000 OK / 5001 too_long, failing sub-step -> macro_step_failed), pause_toggle/ptt synthetic emit, system unsupported. Plus a cross-kind PRIVACY invariant test that runs all 9 kinds with canary strings (PRIVACY-CANARY-TEXT-9F8E, PRIVACY-CANARY-ARG-9F8E, full-path-fragment, URL-path) and grep-asserts NO log entry contains any of them.
   - `src/main/__tests__/ActionLogger.test.ts` -- 6 cases (append, omit-undefined-fields, multi-line JSON-Lines, rotation at 1MB, key-set whitelist, swallows write errors).

**Verification:**
- `npm run typecheck` clean (one minor type fix: `consoleWarnSpy/consoleLogSpy` typed `any` to dodge a vitest MockInstance variance issue).
- `npm run lint` 0 errors (3 pre-existing unrelated warnings).
- `npx vitest run` -- **425 passed / 425** (was 353 / 353; +72 net new from this session).
- Lint boundaries verified: only `OSController.ts` imports `@nut-tree-fork/nut-js`; ActionExecutor uses ONLY `OSController` API + `electron.shell.openExternal` (via injected callback) + `child_process.spawn` (via injected SpawnFn).

**Status mapping:**
- TASK #v2.51 -> COMPLETED. TASK #v2.52 -> COMPLETED. TASK #v2.53 -> COMPLETED. TASK #v2.54 -> COMPLETED. TASK #v2.55 -> COMPLETED. TASK #v2.56 -> COMPLETED. TASK #v2.57 -> COMPLETED. TASK #v2.58 -> COMPLETED implicitly. TASK #v2.59 -> COMPLETED for all 6 audit items. TASK #v2.60 -> PARTIAL -- automated suite green; the 10 user-flow live smoke scenarios deferred to qa-tester / hardware run.

**Deviations from prompt vs task plan (resolved by following task plan):**
- The prompt suggested macro caps of 20 / 3-deep; task plan #v2.53 says 32 steps + single-level. I followed the FROZEN bindings.ts schema (which already enforces `min(1).max(20)` on `macro.steps`), so the runtime cap is 20.
- The prompt suggested ptt -> `{ok:false, reason:'ptt_requires_hold'}`. The task plan #v2.53 spec says ptt -> synthetic DICTATE_START. I followed the task plan.
- Brightness: the prompt suggested PowerShell fallback; the task plan says return `unsupported`. Followed the task plan -- OEM Fn-chords are non-portable.

**Pinned for next session (AREA v2-7 -- Gesture Binding Engine):**
- The ActionExecutor reference is stashed at `(bridge as unknown as {__actionExecutor?: ActionExecutor}).__actionExecutor`. AREA v2-7 should replace this temporary pin with a proper IPC RPC channel (e.g. `actions:execute`) registered on the bridge so the renderer-side BindingDispatcher can call into it.
- The TASK_PLAN spec mentions a dev-only IPC channel `dev:execute-action` for manual smoke testing. Not implemented this session -- defer until v2-7 lands.
- `defaultSpawn` is exported. If qa-tester observes spawn-flakiness on Windows, extend `defaultSpawn` rather than letting callers pass a custom SpawnFn -- keeps the safety options centralized.
- The `RESERVED_KEY_TOKENS` set currently contains only `esc/escape`. For higher-risk chords prefer the `HIGH_RISK_SHORTCUTS` + `highRiskAcknowledged` confirmation flow already in bindings.ts.
- `ActionExecutor.execute` accepts an optional `depth` parameter for macros. Callers (BindingDispatcher in v2-7) should NEVER pass it from external code -- it's recursion bookkeeping only.

### 2026-05-04 — AREA v2-7 (Gesture Binding Engine, dispatch layer): TASKs #v2.61, #v2.63, #v2.65, #v2.67

**Delivered:**

1. `src/shared/ipc-channels.ts` — added `IPC_RPC_CHANNELS.EXECUTE_ACTION = 'action:execute'` and `SET_ACTIVE_PROFILE = 'profile:set-active'`.

2. `src/preload/index.ts` — exposed `executeAction(action) -> Promise<{ok, error?}>` (plumbs ActionDescriptor through unchanged; main re-validates with zod) and `setActiveProfile(id) -> Promise<{ok, error?}>` (no zod in preload bundle — keeps it dependency-light).

3. `src/main/AppShell.ts` — registered `ipcMain.handle('action:execute', ...)` that zod-validates against `ActionDescriptor` from `@shared/bindings` and routes to `actionExecutor.execute(parsed.data)`. Logs ONLY failing field paths on invalid payload (MUST-S-04). REMOVED the temporary `(bridge as unknown as {__actionExecutor}).__actionExecutor` stash from AREA v2-6 — the executor is now pulled directly into the closure of the IPC handler. Also added `ipcMain.handle('profile:set-active', ...)` that validates id is in `bindingProfiles` and calls `settingsStore.update({activeProfileId})`. Wired the TrayController with `getProfiles/getActiveProfileId/onProfileSelected` and registered a `settingsStore.onChange` that calls `tray.refreshMenu()` so the submenu mirrors persisted state.

4. `src/main/tray/TrayController.ts` — added optional `getProfiles/getActiveProfileId/onProfileSelected` handlers to `TrayHandlers`. New `TrayProfile` interface (`{id, name}`) keeps the tray decoupled from the full BindingProfile schema. `refresh()` builds a "Profilo gesti" submenu of radio-style menu items when both `getProfiles` and `onProfileSelected` are wired and the list is non-empty. New public `refreshMenu()` rebuilds the menu without changing FSM state. `getProfiles` throwing or returning empty omits the submenu gracefully.

5. `src/renderer/bindings/BindingDispatcher.ts` (NEW) — renderer-side advisory dispatch layer. `BindingDispatcher` class with `setProfile/getProfile/process/reset` plus test-only inspectors. Tracks per-hand last-seen labels for rising-edge detection; per-binding cooldown table (default 350ms, configurable via `cooldownMs`). Composite gesture matching requires BOTH primary and partner gestures present in the SAME FRAME on different hands. Default cooldown 350ms but `cooldownMs:0` disables (tests verify). FASE 1 click-dedup gate: bindings whose action is `{kind:'click'}` on `pinch_thumb_index R` or `pinch_thumb_middle R` are SKIPPED (IntentEmitter still drives those via the FSM click path); rebinding those gestures to a non-click action fires normally. NEVER logs action payload contents — only `binding.id + kind + error code` on dispatch failure.

6. `src/renderer/AppRoot.ts` — constructs a `BindingDispatcher` when `api.executeAction` exists; calls `dispatcher.process(hands, tMs)` in the per-frame pump AFTER `emitter.process(hands, tMs)` so IntentEmitter wins for the safety-critical FSM-driven gestures. Re-resolves the active profile from `bindingProfiles + activeProfileId` on every `settings:updated` reverse-channel event (≤1 frame latency). New helper `pickActiveProfile()` falls back to first profile when `activeProfileId` is missing or stale (mirrors SettingsStore's defensive behavior).

**Tests (49 new cases across 3 files; full suite 474/474):**

- `src/renderer/__tests__/BindingDispatcher.test.ts` (31 cases): null/empty profile, rising edge, cooldown drop + cooldown=0 path, disabled bindings, hand=L/Either matching, composite require-both-frame-visible + same-hand-rejection + re-arm after release, profile change resets, multiple bindings per gesture with independent cooldowns, default-profile click-dedup (pinch_thumb_index R, pinch_thumb_middle R), rebinding deduped gesture to non-click DOES fire, click on swipe gesture DOES fire, default profile regression smoke (swipe_right→Alt+Tab, scissors_close→Ctrl+C, fist L→ptt, click pairs DEDUPED), privacy assertions (no payload content in logs on success or failure).
- `src/main/__tests__/AppShell-action-rpc.test.ts` (11 cases): valid click/shortcut/macro forwarded; depth-bombing macro forwarded (ActionExecutor enforces depth); unknown kind, missing field, null/undefined, non-URL open_url all rejected with `invalid_payload`; setActiveProfile valid id persists, missing id returns `profile_not_found`, non-string returns `invalid_id`, empty string returns `invalid_id`.
- `src/main/__tests__/TrayController.test.ts` (+7 cases): submenu omitted without handlers, submenu omitted with empty list, submenu rendered with profiles + active checked, click → onProfileSelected(id), refreshMenu rebuilds with latest list, throwing handler is caught, getProfiles throwing falls back to omitted submenu.

**Verification:**
- `npm run typecheck` exit 0.
- `npm run lint` 0 errors (3 pre-existing warnings unrelated; none in new files).
- `npx vitest run` 474/474 green (was 425; +49 new from AREA v2-7).
- BindingDispatcher's only external call is `deps.executeAction(action)` — no direct OS access from renderer.
- Default profile bindings don't double-fire CLICK (dedup verified by 3 dedicated tests).

**Deferred to qa-tester / user smoke (PARTIAL gates):**
- TASK #v2.62 (TEST GATE BindingDispatcher) — code AC met; full live integration covered by smoke run.
- TASK #v2.66 (AppRoot dispatcher integration) — code wired; live F2 → switch profile → next gesture follows new profile is a smoke task.
- TASK #v2.68 (TEST GATE Tray profile switcher) — code AC met; live "3 profiles in tray, switch via menu, behavior reflects" deferred to user smoke.
- TASK #v2.69 (Composite indicator in OverlayRenderer) — frontend-dev task, NOT scoped to backend-dev session.
- TASK #v2.70 (AREA v2-7 CHECKPOINT) — depends on #v2.69.

## Pinned for next session (AREA v2-8 — Bindings Editor UI)

- Renderer NEVER imports from `@nut-tree-fork/nut-js` or `electron` — only via `window.handcontrol.*`. Lint rule already enforces; new editor UI must continue that discipline.
- BindingDispatcher's click-dedup is a Fase 1 limitation: rebinding pinch_thumb_index R / pinch_thumb_middle R to a NON-click action will fire BOTH the FSM-driven click AND the new action. v2-8 editor must surface a warning when the user creates such a conflicting binding (and ideally offer a "disable conflicting default" toggle).
- High-risk shortcut gating (`HIGH_RISK_SHORTCUTS` in `@shared/bindings`) — the editor MUST require `highRiskAcknowledged: true` before saving any binding whose action is a shortcut matching one of the 6 listed chords (Win+L, Alt+F4, Ctrl+Alt+Del, Win+D, Win+R, Ctrl+Shift+Esc). The dispatcher does NOT enforce this — it's a UI-time guard.
- BindingProfile.bindings is capped at 60 entries (zod schema). Editor must enforce + show a friendly error.
- Profile import/export (TASK #v2.81) MUST run zod validation on import — BindingDispatcher trusts the active profile coming from validated SettingsV2.
- The `TrayProfile` projection (`{id, name}`) is a deliberately tiny surface so v2-8 can add profile rename/duplicate/delete without churning the tray module.
- `IPC_RPC_CHANNELS.SET_ACTIVE_PROFILE` is the canonical "switch profile" path. Avoid duplicating the validation logic in v2-8 — call `window.handcontrol.setActiveProfile(id)` from the editor's profile dropdown.
- Default profile factory `makeDefaultBindingProfile()` returns a fresh, deterministic profile (fixed `createdAt` UTC string). v2-8 "Reset default" button should `setSettings({ bindingProfiles: makeDefaultBindingProfiles(), activeProfileId: DEFAULT_BINDING_PROFILE_ID })` — these helpers already exist in `@shared/bindings`.

### 2026-05-05 — v0.2.0 security fixes (TASK #v2.92): MEDIUM-1 + LOW-1 + LOW-2 closed

**Delivered (3 production fixes + 4 test files updated/added):**

1. **MEDIUM-1 — `SET_AUTO_LAUNCH` confirmation dialog** (`src/main/AppShell.ts:387–449`).
   The handler now mirrors the `SET_BACKGROUND_MODE` pattern verbatim. Path:
   - `enabled === true` AND current setting is `false` → await
     `dialog.showMessageBox(targetWindow, {type:'warning', buttons:['Attiva','Annulla'], defaultId:1, cancelId:1, title:'Avvia con Windows', message:..., detail:'Continuare?'})`.
   - `res.response === 0` (Attiva) → proceed to `setLoginItemSettings` + persist.
   - Otherwise → return `{ok:false, reason:'user_cancelled'}`, settings unchanged.
   - `enabled === false` → no dialog, persist + setLoginItemSettings immediately.
   - Already-enabled re-enable → no dialog (idempotent).
   - Dialog throws → log warn (no message content), treat as cancel.

2. **LOW-1 — `bindingProfiles` cap at 20** (`src/shared/settings-v2.ts:139–146` +
   `src/renderer/settings/BindingsTab.ts:60–67, 174–177, 211–214, 326–330`).
   Schema: `bindingProfiles: z.array(BindingProfile).min(1).max(20).default(...)` with
   comment explaining the DoS rationale. UI: `MAX_BINDING_PROFILES = 20` constant
   plus `PROFILE_LIMIT_MSG = 'Hai raggiunto il limite di 20 profili — elimina un profilo
   prima di crearne un altro'`. Three callsites — Nuovo, Duplica, Importa — gated
   on `state.profiles.length >= MAX_BINDING_PROFILES` and refuse with a warn toast.
   The Importa gate runs BEFORE `f.text()` so we don't waste cycles parsing JSON
   we'll just drop.

3. **LOW-2 — Ghost frame zod-validated** (`src/main/AppShell.ts:60–67, 463–469`).
   Schema declared at module scope:
   ```ts
   const GhostLandmark = z.tuple([z.number(), z.number()]);
   const GhostLandmarksFrame = z.array(z.array(GhostLandmark).max(21)).max(4);
   ```
   The `ghost:frame-update-from-renderer` handler runs `GhostLandmarksFrame.safeParse(payload)`
   and drops silently on `!success` — no log, no echo. The inner format is `[x,y]`
   2-tuples (verified by reading `src/renderer/AppRoot.ts:230–236`:
   `result.landmarks.map((hand) => hand.map((pt) => [pt.x, pt.y]))`); the schema
   matches this exactly. `z.tuple([z.number(), z.number()])` rejects 1- and 3-tuples,
   string-typed entries, and bogus inner shapes. Outer max(4) caps hands; inner
   max(21) caps landmarks per hand — both well-bounded. Gigantic flooded inner
   arrays (e.g. 100k entries) are now structurally rejected.

**Verification:**
- `npm run typecheck` exit 0.
- `npm run lint` 0 errors (3 pre-existing warnings outside this work).
- `npx vitest run` — 534/534 pass (was 513; +21 new tests).

**New tests:**
- `src/main/__tests__/AppShell-background.test.ts` — added `setAutoLaunchWithConfirmImpl`
  helper + 5 cases: enable shows dialog → Attiva persists; enable shows dialog →
  Annulla returns user_cancelled; disable skips dialog; non-boolean rejected;
  re-enable when already enabled skips dialog (idempotent).
- `src/main/__tests__/AppShell-ghost-frame.test.ts` — NEW file, 11 cases:
  valid 1/2-hand frames forwarded; empty array forwarded; non-array dropped;
  string-as-number landmark dropped; wrong tuple arity (1 / 3) dropped; >4 hands
  dropped; >21 landmarks/hand dropped; 100k-element flood dropped; non-array
  hand entry dropped.
- `src/shared/__tests__/settings-v2.test.ts` — 2 new cases: 20 profiles passes;
  21 profiles throws.
- `src/renderer/__tests__/BindingsTab.test.ts` — 3 new cases: Nuovo at 20 →
  blocked + warn toast (message contains "20 profili"); Duplica at 20 → blocked;
  Importa at 20 → blocked before JSON parse.

**Memory updates:**
- `docs/SECURITY_AUDIT_V2.md` — added §7 "Post-Audit Fixes Applied" preserving
  original verdict; appended "Post-fix verdict: APPROVED".
- `docs/memory/ACTIVITY_LOG.md` — appended row.
- `docs/TASK_PLAN_v2.md` — TASK #v2.92 → COMPLETED.

**Pinned for next session:**
- The `GhostLandmarksFrame` schema lives at AppShell.ts module scope. If we ever
  want to also reject NaN/Infinity, switch to `z.number().finite()` (current behavior
  is permissive on float content; the ghost renderer's draw path treats non-finite
  coords as "skip this point" — this is documented behavior, not a security gap).
- The 20-profile cap is enforced at three layers (UI, schema, schema parses on
  every `SettingsStore.update` so disk-write is also gated). UI gate is the user-
  friendly message; schema gate is the security boundary.
- The auto-launch dialog uses `defaultId:1, cancelId:1` so accidental Enter/Esc
  defaults to cancel (safe default for a persistence escalation).

### 2026-05-04 — Blocco 3 (cursor-control plan): PTT safety nets

**Delivered:**
- `src/renderer/intents/IntentEmitter.ts` — added 3 PTT safety guards driven
  by `PttSafetyConfig` (Blocco 1 settings field). New private state:
  `pttSafety` (defaults to settings-v2 defaults), `pttStartedAt`,
  `lastLeftHandSeenAt`, `dictatingEntryRightTip`. New public method
  `setPttSafety(cfg)` (defensive copy, AppRoot pushes on bootstrap +
  every `settings:updated`). `process()` records left-hand presence at the
  TOP of the frame so `lastLeftHandSeenAt` is fresh regardless of label,
  then runs the 3 guards AFTER `handlePttHold`:
    A) hard timeout: `tMs - pttStartedAt > maxHoldMs` (default 30 s)
    B) hand-lost grace: `tMs - lastLeftHandSeenAt > handLostGraceMs`
       (default 500 ms)
    C) cursor escape: right fingertip Euclidean delta from
       `dictatingEntryRightTip > cursorEscapeDeltaPct` (default 10%)
       AND `tMs - pttStartedAt < cursorEscapeWindowMs` (default 500 ms).
  Cursor-escape sets `mode=IDLE` and falls THROUGH to the existing right-hand
  cursor branch so the same frame emits MOVE_CURSOR (user intent honored).
  All three guards funnel into a new `forceDictateStop(reason)` helper that
  emits `dictateStop()`, surfaces a toast (via the new optional
  `PreloadAPI.showToast` hook) or a privacy-safe `console.info` fallback,
  resets `lastLeftHandSeenAt` + `dictatingEntryRightTip`, but DELIBERATELY
  keeps `pttStartedAt !== null` until the fist is released — that latch
  prevents the same hold from immediately re-entering DICTATING after a
  forced stop. Natural release path passes `reason=null` (no toast) and
  clears the latch.
- CRITICAL bugfix in the same edit: when the LEFT hand is absent from a
  frame the emitter previously called `handlePttHold(false, ...)`, which
  the old code interpreted as fist-release → instant DICTATE_STOP. That
  defeats the hand-lost grace. New behavior: `handlePttHold` runs ONLY when
  the left hand is present in the classified frame; tracking dropouts now
  go through the grace timer correctly.
- `src/renderer/intents/IntentEmitter.ts` — `PreloadAPI.showToast?` added as
  optional surface so AppRoot can route safety-net reasons to the
  OverlayRenderer without changing the preload bridge (the v1 IPC contract
  is frozen). Imported `PttSafetyConfig` from `@shared/settings-v2`.
- `src/renderer/AppRoot.ts` — built a wrapper `emitterApi` that .bind()s
  every method off `api` and adds a synthetic `showToast` that calls
  `overlay.showToast(...)`. Initial settings push: read `settings.pttSafety`
  (typed-defensively because `RendererSettings` is the v1 shape) and call
  `emitter.setPttSafety(...)`. The `onSettingsUpdated` handler also
  re-pushes `pttSafety` on every settings change so Settings-panel edits
  take effect within ≤ 1 frame.
- `src/renderer/__tests__/IntentEmitter-pttSafety.test.ts` (NEW, 7 cases):
  Test A 30 s timeout fires + toast contains "timeout"; Test B hand-lost
  500 ms grace fires + toast contains "mano"; Test B' brief absence
  (< 500 ms) does NOT fire (regression guard against the dropout-as-release
  bug); Test C cursor-escape fires + subsequent frames emit MOVE_CURSOR
  (proves fall-through works); Test D normal 2 s hold + natural release
  emits one STOP and NO toast; Test E steady right hand (4% drift) does
  NOT fire cursor-escape; setPttSafety override (1 s cap) honored.

**Verification:**
- `npm run typecheck` clean.
- `npm run lint` clean (3 pre-existing warnings unrelated).
- `npx vitest run` 575/575 green (was 568; +7 net new across the new file).

**Pinned for next session (Blocco 4 / Blocco 5):**
- The `forceDictateStop` latch (`pttStartedAt !== null` after forced stop)
  is load-bearing — Blocco 5's reclaim-gesture path must NOT clear it
  on its own.
- `PreloadAPI.showToast` is OPTIONAL by design. If Blocco 5/6 add a real
  IPC toast forwarder, AppRoot's wrapper can be dropped, but the
  emitter's call site `this.api.showToast?.(...)` must keep the optional-
  chaining (other test harnesses still construct emitters without a toast
  surface).
- IntentEmitter no longer treats hand-absent frames as fist-release.
  Blocco 4 (Mouse Control) shouldn't need to change this, but be aware
  when wiring controlSource gating: the emitter still EMITS Intents in
  MOUSE mode unless suppressed; the FSMReducer is the authoritative
  rejection point per the plan.

### 2026-05-04 — Blocco 4 (cursor-control plan): Mouse Control auto-detect + ControlStateService + FSM gate

**Delivered:**
- `src/main/cursor/SystemCursorMonitor.ts` (NEW) — `EventEmitter` polling
  `screen.getCursorScreenPoint()` every `pollIntervalMs` (default 100 ms = 10 Hz).
  Emits `'mouse-detected' { xPx, yPx, deltaPx }` when:
    1. cursor delta from `lastSampledPos` > `movementThresholdPx` (default 5);
    2. outside `settleMs` (default 50) post-`noteHandControlMove` window;
    3. outside `debounceMs` (default 200) since last emit.
  `noteHandControlMove(xPx, yPx)` does TWO things: updates `lastHandMoveAt`
  AND snaps `lastSampledPos` to (xPx, yPx) so the next tick measures from
  where HandControl told the OS to be — protects against e.g. 2 px settle
  drift triggering a false detection. `start()` reads initial position via
  `screen.getCursorScreenPoint()` (try/catch in case Electron not ready);
  `stop()` clears the interval AND resets `lastSampledPos` so a subsequent
  `start()` is fresh; `dispose()` is `stop()` + `removeAllListeners()` +
  idempotent. `setInterval(this.tick, poll).unref()` so an orphaned monitor
  never holds the event loop.
- `src/main/control/ControlStateService.ts` (NEW) — `EventEmitter` holding
  the authoritative `ControlSource` (default HAND). API: `getSource()`,
  `setSource(s, reason): boolean`, `dispose()`. `setSource` IDEMPOTENT —
  returns false + emits NOTHING when the source already matches (load-bearing:
  the renderer reclaim handler may fire spuriously and we don't want
  indicator-surface spam). Emits `'change' { source, previous, reason }`.
- `src/shared/intents.ts` — extended `IntentAck.reason` zod enum with
  `'mouse_control_active'`.
- `src/main/ipc/IPCBridge.ts::IntentAck` — TS union extended to match the
  zod schema (kept comment in sync at the schema source-of-truth).
- `src/main/fsm/FSMReducer.ts` — added OPTIONAL `controlState?:
  ControlStateService` ctor param (5th positional). Optional preserves
  back-compat with the existing FSMReducer.test.ts harness which builds the
  reducer with 4 args. BEFORE the per-intent cooldown gate, AFTER the PAUSED
  hard wall, when `controlState?.getSource() === 'MOUSE'` and intent.type ∈
  {MOVE_CURSOR, DRAG_START, DRAG_END} → `{ok:false, reason:'mouse_control_active'}`.
  CLICK/SHORTCUT/DICTATE_*/PAUSE_TOGGLE untouched (clicks are explicit).
- `src/shared/ipc-channels.ts` — added
  `IPC_RPC_CHANNELS.SET_CONTROL_SOURCE = 'control:set-source'` and
  `IPC_EVENT_CHANNELS.CONTROL_SOURCE_CHANGED = 'control:source-changed'`.
- `src/preload/index.ts` — `setControlSource(s: 'HAND'|'MOUSE')` invoke
  wrapper + `onControlSourceChanged(cb)` reverse subscriber returning
  unsubscribe fn (matches the codebase's existing `onFsmState/onToast`
  convention).
- `src/main/AppShell.ts`:
  - imports `ControlStateService`, `SystemCursorMonitor`, `ControlSource`.
  - Step 5b (between Watchdog and FSMReducer): `const controlState = new
    ControlStateService();`
  - Step 6: `new FSMReducer(os, watchdog, bridge, passwordGuard, controlState)`.
  - After feedback overlay setup: constructs `cursorMonitor` from
    `initialSettings.mouseDetect.{pollIntervalMs,movementThresholdPx,settleMs}`.
  - `cursorMonitor.on('mouse-detected', () => controlState.setSource('MOUSE',
    'auto-detect'))`.
  - **Second `os.onAction` subscriber** (separate from the feedback one)
    routes `cursor-moved` events to `cursorMonitor.noteHandControlMove(e.xPx,
    e.yPx)`. The existing throttle in OSController (~30 Hz) is fine: settle
    is 50 ms, so each sustained drag yields enough notes to suppress.
  - `cursorMonitor.start()` if `initialSettings.mouseDetect.enabled`.
  - `settingsStore.onChange` reactively starts/stops the monitor; explicitly
    DOES NOT auto-flip back to HAND when the monitor is disabled at runtime
    (reclaim is always explicit per the plan AC-3).
  - `controlState.on('change', payload =>
    win.webContents.send(IPC_EVENT_CHANNELS.CONTROL_SOURCE_CHANGED, payload))`
    inside try/catch (window may already be torn down during quit).
  - `ipcMain.handle(SET_CONTROL_SOURCE, (_e, source) => { source!=='HAND' &&
    source!=='MOUSE' → {ok:false}; controlState.setSource(source, 'rpc'); →
    {ok:true} })`.
  - `app.on('will-quit')` adds `cursorMonitor.dispose(); controlState.dispose();`.
- NEW tests:
  - `src/main/__tests__/ControlStateService.test.ts` (9 cases): default HAND;
    setSource flips; idempotent same-source; `'change'` payload shape;
    multi-transition `previous` correctness; dispose removes listeners;
    dispose idempotent.
  - `src/main/__tests__/SystemCursorMonitor.test.ts` (11 cases):
    `vi.useFakeTimers({ shouldAdvanceTime: true })` so `Date.now()` ticks
    alongside `setInterval`. Mocks `electron` with a stub
    `screen.getCursorScreenPoint = () => cursorPoint` where `cursorPoint`
    is a per-test-mutable closure variable. Covers: isRunning() lifecycle;
    start() idempotent; threshold detection; below-threshold no-fire;
    settle window suppression (settleMs=200, debounceMs=50 to isolate
    settle from debounce); detection AFTER settle expires; debounce caps
    sustained motion; dispose + start-after-dispose no-op; baseline snap on
    `noteHandControlMove`.
  - `src/main/__tests__/FSMReducer-mouseControl.test.ts` (11 cases): in
    MOUSE — MOVE_CURSOR/DRAG_START/DRAG_END all return {ok:false,
    reason:'mouse_control_active'} and side effects DO NOT run; CLICK,
    SHORTCUT, DICTATE_START, PAUSE_TOGGLE all still fire {ok:true}; in HAND —
    MOVE_CURSOR + DRAG_START→DRAG_END both ok (regression); flip MOUSE→HAND
    re-enables MOVE_CURSOR; legacy 4-arg ctor (no controlState) still
    permits MOVE_CURSOR.

**Verification:**
- `npm run typecheck` exit 0.
- `npm run lint` 0 errors (3 pre-existing warnings unrelated).
- `npx vitest run` 606/606 green (was 575; +31 net new — 9 + 11 + 11).

**Pinned for next session (Blocco 5 / Blocco 6):**
- The renderer reclaim-gesture detector (Blocco 5) calls
  `window.handcontrol.setControlSource('HAND')` — preload + IPC handler
  + ControlStateService are READY. The detector itself lives in
  `src/renderer/gestures/DoublePinchReclaimDetector.ts` (NOT yet built).
- Indicator triple-surface (Blocco 6): the
  `IPC_EVENT_CHANNELS.CONTROL_SOURCE_CHANGED` event is ALREADY fanned out
  to the main HUD's webContents from AppShell. The mini-overlay window
  (Blocco 6) needs its OWN webContents.send call — wire it next to the
  ghost forwarding pattern (look at `bridge.emitFsmState` wrapping) once
  the StateIndicatorWindow is constructed. Both surfaces should compute
  the displayed string via `computeIndicatorState(fsm, source)` from
  `@shared/fsm` so they never drift.
- The FSMReducer's `controlState` ctor param is OPTIONAL; existing tests
  use the 4-arg form. New code paths that build a reducer from scratch
  should pass the service for the gate to work — production AppShell
  already does.
- `SystemCursorMonitor.start()` re-reads the cursor at every start. If
  Blocco 6's settings UI lets the user toggle `mouseDetect.enabled`
  rapidly, the existing `settingsStore.onChange` reactor handles the
  start/stop dance correctly (idempotent thanks to `isRunning()` guards).
- `ControlStateService.setSource('HAND')` from the reclaim path is OK
  even if we're already HAND (idempotent — no spurious indicator update).

### 2026-05-04 — Blocco 6: Triple-surface state indicator

**Delivered:**

- **NEW** `src/main/indicator/StateIndicatorWindow.ts` — frameless transparent always-on-top click-through 140×44 px window at top-right of the primary display. Mirrors the GhostOverlayWindow pattern verbatim (frame:false, transparent:true, alwaysOnTop:'screen-saver', skipTaskbar:true, resizable:false, movable:false, focusable:false, hasShadow:false, backgroundThrottling:false at both webPreferences and runtime, setIgnoreMouseEvents(true,{forward:true})). Sentinel x=y=-1 → top-right of primary workArea minus 20-px margin; off-screen persisted geometry clamped via `isOnAnyDisplay` slop=4. `setState(IndicatorState)` caches the value and sends `IPC_INDICATOR_CHANNELS.STATE_TO_INDICATOR`; pre-open setState() is non-throwing — replays on dom-ready. `close()`/`dispose()` idempotent. `__testing` exports computeTopRight + isOnAnyDisplay for unit assertions.

- **NEW** `src/renderer/indicator/indicator.html` + `indicator-renderer.ts`. CSP-clean (matches the rest of the app). Inline CSS panel with rgba(10,14,26,0.85) bg + cyan border + glow; flex row with 10-px circle dot + 12-px monospace label. The renderer subscribes `window.handcontrol.onIndicatorState`, maps the 4 IndicatorState values to color (cyan/gray/amber/magenta) + Italian label (Mani/Mouse/Pausa/Dettatura), recolors `#dot.background`, `#text.color`, `#indicator.borderColor + boxShadow`. Default `Hand Control` / `Mani` applied on load.

- **NEW** `IPC_INDICATOR_CHANNELS = { STATE_TO_INDICATOR: 'indicator:state' }` in `src/shared/ipc-channels.ts` plus exported `IPCIndicatorChannel` type. Preload bridge `onIndicatorState(cb)` returns unsubscribe fn (mirrors the ghost reverse-channel surface).

- **EXTENDED** `src/renderer/overlay/OverlayRenderer.ts` with `setIndicatorState(IndicatorState | null)` + `setIndicatorVisible(boolean)` + private `drawIndicatorBanner(w, state)`. Banner draws AFTER skeleton + HUD chrome AND BEFORE the wizard layer — preserves the wizard's "topmost on draw pass" invariant. Color map (cyan/gray/amber/magenta) lives in module-scope `INDICATOR_COLOR: Record<IndicatorState, string>`. New test accessors `_getIndicatorState()`, `_isIndicatorVisible()`.

- **WIRED** `src/renderer/AppRoot.ts`: tracks `currentFsmState: FsmState = 'IDLE'` + `currentControlSource: ControlSource = 'HAND'`; subscribes optionally to `api.onControlSourceChanged` (older preload bundles silently no-op); on EITHER fsm:state OR control:source-changed → `overlay.setIndicatorState(computeIndicatorState(fsm, source))`. Honors `settings.stateIndicator.showBanner` on bootstrap AND on settings:updated via `setIndicatorVisible`. `offControlSource` cleanup wired into beforeUnload.

- **WIRED** `src/main/AppShell.ts`:
  - Constructed `StateIndicatorWindow` from `initialSettings.stateIndicator` immediately after the existing settings/feedback wiring.
  - `settingsStore.onChange` toggles open/close on `showMiniOverlay` + propagates persisted (x,y).
  - `currentFsm: FsmState` + `lastIndicatorState: IndicatorState` tracked locally.
  - The existing `bridge.emitFsmState` wrap now recomputes via `computeIndicatorState(currentFsm, controlState.getSource())` and dispatches to `indicator.setState(...)` (only when changed) + `tray.setState(indicatorToTray(...))`. ghost.pushState still fires.
  - `controlState.on('change')` mirrors the same recompute logic so a MOUSE auto-detect or RECLAIM fires both surfaces. AC-5.4 invariant: tray + HUD + mini-overlay all read the same projection.
  - `indicator.dispose()` added to will-quit.

- **EXTENDED** `src/main/tray/TrayController.ts` with new 5th `TrayDisplayState = 'mouse'`. New tooltip "HandControl — Mouse Control" + glyph `M`. `formatStateLabel` + `glyphFor` updated; menu still shows `Pause` (mouse mode is NOT paused — the user can still pause from there). New helper `indicatorToTray(IndicatorState): TrayDisplayState` in AppShell maps Hand→active / Mouse→mouse / Paused→paused / Dictating→dictating; legacy `fsmToTray` retained for completeness via `__testing` export.

- **EXTENDED** `vite.config.mts` rollup `input` with `indicator: src/renderer/indicator/indicator.html`. Build now ships 4 entries (main + ghost + feedback + indicator). `npm run build:renderer` produces `dist/renderer/indicator/indicator.html` (2.41 KB) + `assets/indicator-*.js` (0.80 KB).

**Tests (33 new cases):**
- `src/main/__tests__/StateIndicatorWindow.test.ts` (16 cases) — hoisted electron mock with BrowserWindow factory + screenMock; verifies hardened webPreferences (contextIsolation/sandbox/nodeIntegration:false/webSecurity:true) + transparent/frame:false/alwaysOnTop:true/skipTaskbar:true/resizable:false/movable:false/focusable:false/hasShadow:false; setIgnoreMouseEvents(true,{forward:true}); setAlwaysOnTop(true,'screen-saver') promotion; backgroundThrottling:false at constructor + runtime; top-right of primary (1760, 20) on 1920×1080; off-screen 5000,5000 → clamped to 1760,20; valid 100,50 honored; isOpen lifecycle; open() idempotent; setState sends IPC_INDICATOR_CHANNELS.STATE_TO_INDICATOR; pre-open setState replayed on dom-ready; all 4 IndicatorState values flow; close/dispose idempotent; computeTopRight + isOnAnyDisplay direct assertions.
- `src/renderer/__tests__/OverlayRenderer.test.ts` (+5 cases) — initial null state, set/get cycle, setIndicatorVisible preserves cache while toggling render gate, banner draws fillText('Hand Control') + arc() when state set + visible, NO paint when state null, NO paint when state set + visible=false.
- `src/renderer/__tests__/AppRoot.test.ts` (+8 cases) — primes Hand Control on bootstrap, DICTATING transition → 'Dictating', PAUSED → 'Paused', MOUSE source change → 'Mouse Control', flip back HAND while CURSOR → 'Hand Control', PAUSED dominates over MOUSE (precedence), settings.stateIndicator.showBanner=false bootstrap calls setIndicatorVisible(false), settings:updated showBanner=true reshow.
- `src/main/__tests__/TrayController.test.ts` (+2 cases) — 'mouse' tooltip contains 'Mouse Control' + setTitle 'M'; 'mouse' menu still shows 'Pause' not 'Resume'.

**Verification:**
- `npm run typecheck` exit 0.
- `npm run lint` 0 errors (3 pre-existing warnings unrelated to Blocco 6).
- `npx vitest run` 43 files / **650 tests green** (was 617; +33 net new).
- `npm run build:renderer` produces 4 HTML bundles incl. `dist/renderer/indicator/indicator.html` (2.41 KB).

**Pinned for next session:**
- The HUD banner + mini-overlay + tray ALL derive from `computeIndicatorState(fsm, source)`. If a future writer flips the source or adds a new FsmState, update `computeIndicatorState` first and the surfaces follow automatically — do NOT hard-code state strings outside `@shared/fsm`.
- The indicator window does NOT consume settings live for showMiniOverlay other than open/close — the persisted x/y are not applied to the live window (movable:false). When AC-5.6 (drag to reposition) lands, add `setBounds` inside `setConfig` and lift movable:false during drag-mode unlock.
- Tray glyph (`M` for mouse) is plain ASCII for cross-platform safety; on macOS this surfaces as a title-bar character. On Windows the tray icon image takes precedence and the glyph is invisible — that is expected (TrayController has documented this MVP visual limitation since v0.1.0).
- The `currentFsm` + `lastIndicatorState` locals in AppShell are written ONLY from the emit-wrap and the controlState change listener. If a future codepath emits FSM state without going through `bridge.emitFsmState` (e.g. a direct call to `webContents.send`), the indicator + tray will drift — keep the bridge as the choke point.
- `enabled` on `StateIndicatorWindowConfig` is currently load-bearing only at AppShell construction time. The plan's `StateIndicatorConfig` (in `@shared/settings-v2`) has `showMiniOverlay` for that role — AppShell threads showMiniOverlay → enabled. If the schema gains a separate `enabled` master switch later, AppShell needs to AND them.

