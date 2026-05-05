# HandControl — Security Audit (v1.0 release gate)

**Audit date:** 2026-05-04
**Auditor:** security agent
**Scope:** Final pre-v1.0 verification of the 12 mandatory security MUSTs (PRD §9, MUST-S-01 .. MUST-S-12) plus an independent threat hunt.
**Verdict:** **APPROVED WITH CONDITIONS**

---

## 1. Executive Summary

HandControl is in solid security posture for a personal-use offline desktop MVP. **All 12 mandatory MUSTs are implemented**; 11 verify cleanly against the implementation, and 1 (MUST-S-09 Whisper model hash) ships with placeholder pinned hashes (`__PENDING__`) — by design per the ship-and-pin pattern documented in `STTService.ts`. Lint runs clean (0 errors). `npm audit --omit=dev --audit-level=high` exits 0 (the existing 7 production-tree advisories are all `moderate` and live in the `jimp` → `nut-js` chain with no upstream fix available; below the gate threshold).

The independent threat hunt found four issues. None are critical. Two MEDIUM items are recommended to address before v1.0 release; the rest are LOW/informational.

| Verdict | Count |
|---|---|
| MUST-S PASS | 11 / 12 |
| MUST-S PARTIAL (documented accepted risk) | 1 / 12 (MUST-S-09 hashes pending) |
| MUST-S FAIL | 0 / 12 |
| Threat-hunt findings | 4 (0 critical, 0 high, 2 medium, 2 low) |

Conditions for unconditional APPROVED:
1. **Bake the actual SHA-256 of the shipped `ggml-base.bin` into `WHISPER_MODEL_HASHES.base`** in `src/main/stt/STTService.ts`. Compute once on the canonical artifact, paste the hex hash, replace `__PENDING__`. (Same for `small` if shipping it.) Without this, MUST-S-09 is informational only — the file is hashed and the hash is logged but not enforced.
2. **Add an `unhandledRejection` process handler** in `src/main/AppShell.ts` that mirrors the existing `uncaughtException` path (panic-release modifiers + exit). Otherwise an unhandled async rejection in `OSController` could leave a held mouse button or unreleased modifier without firing the panic release.

Both conditions are small, mechanical fixes; neither requires new design.

---

## 2. Stack & Scope

| Layer | Tech | Audited file(s) |
|---|---|---|
| Main process | Electron 30, Node 20+ | `src/main/**` |
| Renderer | Vite + TS, no UI framework | `src/renderer/**`, `src/renderer/index.html` |
| Preload bridge | `contextBridge` only | `src/preload/index.ts` |
| OS actuation | `@nut-tree-fork/nut-js` 4.2.6 | `src/main/os/OSController.ts` (sole importer) |
| STT | `smart-whisper` 0.8.0 | `src/main/stt/STTService.ts` (sole importer) |
| Tracking | `@mediapipe/tasks-vision` 0.10.x (vendored locally) | `src/renderer/tracking/HandTracker.ts` |
| Settings | `electron-store` (plain JSON) | `src/main/settings/SettingsStore.ts` |
| IPC validation | `zod` 3.x | `src/main/ipc/IPCBridge.ts` + `src/shared/intents.ts` |
| Lint enforcement | ESLint 8 + `@typescript-eslint` | `.eslintrc.cjs` |

Network surface: **none** in steady state (CSP `connect-src 'self'`). Outbound HTTP exists only at install time in `scripts/fetch-mediapipe.mjs` and `scripts/fetch-whisper.mjs` (not part of the runtime app).

---

## 3. 12 MUST-S Verification Matrix

### MUST-S-01 — Electron hardening — **PASS**

`src/main/AppShell.ts:315-322` (`createWindow`):
```ts
webPreferences: {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  preload: path.join(__dirname, '..', 'preload', 'index.js'),
},
```
All four required flags set correctly. No `allowRunningInsecureContent`, no `experimentalFeatures`, no `enableRemoteModule`. Single `BrowserWindow` instance — no auxiliary windows that could miss the hardening.

### MUST-S-02 — CSP exact policy — **PASS**

**Layer 1 (renderer meta tag)** — `src/renderer/index.html:11-14`:
```html
<meta http-equiv="Content-Security-Policy"
  content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'">
```

**Layer 2 (main-process header injection)** — `src/main/AppShell.ts:54-78` (`installCspHeaders`):
- Builds the same policy as a string constant.
- `session.defaultSession.webRequest.onHeadersReceived` strips any existing CSP header and replaces with the canonical policy.
- Called from `bootstrap()` BEFORE `createWindow` so the very first response has the header.

`connect-src 'self'` and `script-src 'self' 'wasm-unsafe-eval'` are present in both layers. Verified by inspection. Defense in depth confirmed: a renderer that drops or mutates the meta tag still gets the header from the main process.

### MUST-S-03 — Preload + contextBridge only — **PASS**

Repository-wide grep for `ipcRenderer`:
- `src/preload/index.ts` — the **single** real importer (`import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';`). Exposes `window.handcontrol` via `contextBridge.exposeInMainWorld`.
- `src/shared/ipc-channels.ts` — string only (in comments).
- `src/renderer/AppRoot.ts`, `src/renderer/intents/IntentEmitter.ts`, `src/renderer/settings/SettingsPanel.ts` — string mentions in comments only; no imports.

The `Coord` schema in `src/shared/intents.ts:24` is unused (lint warning) — not a security issue.

Note: lint does not currently have a `no-restricted-imports` rule for `electron`'s `ipcRenderer` symbol; the boundary is enforced by code review. Adding such a rule is recommended (LOW finding #4 below).

### MUST-S-04 — IPC zod validation at every Intent — **PASS**

`src/main/ipc/IPCBridge.ts:62-87`:
```ts
registerIntentHandlers(): void {
  const channels = Object.values(IPC_INTENT_CHANNELS);
  for (const channel of channels) {
    ipcMain.handle(channel, async (_event, payload): Promise<IntentAck> => {
      const parsed = IntentSchema.safeParse(payload);
      if (!parsed.success) {
        const fields = parsed.error.issues
          .map((issue) => issue.path.join('.') || '<root>')
          .join(', ');
        console.warn(`[IPCBridge] invalid_payload on channel ${channel}: ${fields}`);
        return { ok: false, reason: 'invalid_payload' };
      }
      ...
    });
  }
}
```

Every one of the 10 forward-channel handlers runs `IntentSchema.safeParse` and returns `{ ok: false, reason: 'invalid_payload' }` on failure. **The error log only includes `issue.path` field names, never the raw payload** — so a hostile payload with audio PCM or arbitrary blobs cannot leak through main-side `console.warn`. Coordinate clamping is handled by the schema (`z.number().min(0).max(1)` for x/y).

Discriminated union (`src/shared/intents.ts:93-104`) covers all 10 intent types; out-of-enum `kind`/`button`/`type` strings are rejected by zod.

### MUST-S-05 — Transcripts NEVER persisted/logged/echoed — **PASS**

Grep for `console.log` across `src/`: only one match — `src/main/AppShell.ts:127` (boot banner, no transcript content). Several documentation comments in STT/MicCapture explicitly forbid logging of transcript/PCM/audio.

`src/main/stt/STTService.ts:252-290` shows the in-process transcript local (`composed`) is:
- Held in a single local variable inside `stop()`.
- Trimmed and length-clamped (`MAX_TRANSCRIPT_CHARS = 10_000`).
- Handed once to `cb.injectText` (which is `os.pasteWithClipboardRestore`).
- **Nulled immediately in a `finally` block** (`composed = null;`), preventing closure retention.
- NEVER passed to `console.*` or to `cb.onResult`.

`STTService.cb.onResult` is typed `(result: { success: boolean; error?: string }) => void` (line 78) — there is no field for a transcript and TypeScript will reject any caller that tries to add one.

`IPCBridge.emitDictateResult` (line 109) accepts only `{ success: boolean; error?: string }`. The reverse channel `dictate:result` schema (`src/shared/intents.ts:169-172`) enforces the same shape.

ESLint custom rule (`.eslintrc.cjs:41-54`) blocks `console.log(transcript|pcm|audio)` identifiers — defense in depth. Lint passes with 0 errors.

`smart-whisper` is invoked with `print_progress: false`, `print_realtime: false`, `print_special: false`, `print_timestamps: false`, `debug_mode: false` — internal whisper.cpp logging suppressed.

### MUST-S-06 — Dictation password-field guard — **PASS**

`src/main/safety/PasswordFieldGuard.ts` exists and is wired:
- Constructed in `AppShell.bootstrap` step 2 (line 135).
- Injected into `FSMReducer` as a constructor dep (line 158).
- Called BEFORE `DICTATING` transition in `FSMReducer.dispatch` for `DICTATE_START` (`src/main/fsm/FSMReducer.ts:193-200`):
```ts
if (this.passwordGuard.isPasswordFieldLikelyFocused()) {
  this.bridge.emitToast({ level: 'warn', message: 'Dictation blocked: password field detected', durationMs: 3000 });
  return { ok: false, reason: 'mode_invariant' };
}
```

This goes one step further than the PRD demands: rather than guarding the paste, it refuses to even open the audio capture window when a password field is focused — strictly safer.

Implementation uses `koffi` lazy-loaded Win32 bindings (`GetForegroundWindow`, `GetClassNameW` for class `Edit` + `GetWindowLongW(GWL_STYLE) & ES_PASSWORD`), with a title-substring heuristic fallback for browser/Electron password fields. Documented limitation (Win32 Edit class only — Chromium password inputs not natively detectable) is correctly disclosed in code comments and matches the PRD's heuristic-grade caveat.

If `koffi` fails to load on a non-Windows test box, the guard returns `false` (degraded) — privacy worse than ideal but matches platform constraints (HandControl is Windows-only per PRD §2.2).

### MUST-S-07 — Camera/mic indicators in tray — **PASS**

`src/main/AppShell.ts:255-259`:
```ts
const originalEmitFsmState = bridge.emitFsmState.bind(bridge);
bridge.emitFsmState = (state, previous, reason) => {
  originalEmitFsmState(state, previous, reason);
  tray.setState(fsmToTray(state as FsmState));
};
```

The `fsmToTray` mapping (lines 85-98) translates FSM → `'active'|'dictating'|'paused'|'idle'`. `TrayController.setState` (line 62 of TrayController.ts) updates the tray tooltip + glyph + menu. Renderer side: `src/renderer/AppRoot.ts:142` calls `overlay.setActiveMode(state !== 'PAUSED')` on every FSM event, so the on-screen overlay also mirrors the active/paused state.

**Minimize-pauses-tracking (FR-P-07)**: `AppShell.ts:268-273`:
```ts
win.on('minimize', () => {
  const settings = settingsStore.get();
  if (!settings.backgroundMode) {
    void reducer.handleIntent(syntheticPauseToggle());
  }
});
```
When `backgroundMode === false` (the default), minimize → synthetic `PAUSE_TOGGLE` → FSM enters PAUSED → tray indicator clears and panic-release fires inside the reducer. Exactly per spec.

### MUST-S-08 — Modifier watchdog + 5-callsite panic release — **PASS**

`OSController.panicReleaseAll` (`src/main/os/OSController.ts:249-273`) releases the 8 modifier keys (`LeftAlt`, `RightAlt`, `LeftControl`, `RightControl`, `LeftShift`, `RightShift`, `LeftSuper`, `RightSuper`) plus any held mouse button. Each individual release is wrapped in `try/catch`; the function is documented to never throw.

The 5 callsites are present:
1. **Startup sweep** — `AppShell.bootstrap` step 3 (line 140, `await os.panicReleaseAll()`).
2. **`process.uncaughtException`** — `AppShell.ts:276-281`.
3. **`process.SIGINT`** — `AppShell.ts:282-286`.
4. **`app.before-quit`** — `AppShell.ts:288-295`.
5. **`Watchdog` 200 ms interval** — `Watchdog.check()` calls `os.panicReleaseAll()` after 2000 ms idle if any modifier OR held mouse button is detected (`src/main/safety/Watchdog.ts:91-122`).

Bonus callsites: `ShortcutGuard.handlePanic` (Escape hotkey), `FSMReducer.PAUSE_TOGGLE` (PRD-mandated on entry to PAUSED), `OSController.dispose`. All behave as belt-and-braces.

The watchdog's `WATCHDOG_HELD_THRESHOLD_MS = 2000` is imported from `@shared/fsm`; the interval (`200 ms`) is tighter than PRD §11.13's nominal 500 ms. Re-entry guard (`firing` flag) prevents stacked panic calls.

### MUST-S-09 — Whisper model SHA-256 verification — **PARTIAL (accepted risk for MVP)**

`src/main/stt/STTService.ts:57-60`:
```ts
export const WHISPER_MODEL_HASHES = {
  base: '__PENDING__',
  small: '__PENDING__',
} as const;
```

`init()` (lines 144-166) does:
1. Stream-hash the model file with `crypto.createHash('sha256')` (64 KB chunks — does not buffer the entire 140 MB).
2. If pinned hash is `__PENDING__`, **log the computed hash at warn level and proceed** (ship-and-pin pattern).
3. If pinned hash is a real hex string AND mismatch → emit error toast AND **throw `whisper_model_hash_mismatch`** without loading the model. Correct fail-closed behavior once hashes are baked in.

**Status**: the verification machinery is fully implemented and correct; the pinned hashes are the only thing missing. Per project DEC-018 / personal-use MVP scope, this is documented as an accepted risk.

**Release blocker for v1.0**: bake `base` (and, if shipping, `small`) hash. Procedure: run app once with the canonical `ggml-base.bin`, copy the `[STTService] pinned hash for 'base' is __PENDING__; computed sha256=...` warn line, paste into `WHISPER_MODEL_HASHES.base`. ~30 seconds of work.

### MUST-S-10 — MediaPipe vendored locally — **PASS**

`vite.config.mts:37-72`: `viteStaticCopy` plugin copies:
- 4 wasm assets (SIMD + nosimd `.js` and `.wasm` pairs from `node_modules/@mediapipe/tasks-vision/wasm/`) → `dist/renderer/mp/wasm/`.
- `assets/mediapipe/hand_landmarker.task` → `dist/renderer/mp/`.

`src/renderer/tracking/HandTracker.ts:28-29`:
```ts
const DEFAULT_WASM_DIR = './mp/wasm';
const DEFAULT_MODEL_PATH = './mp/hand_landmarker.task';
```

Both paths are relative — no CDN URLs anywhere in `HandTracker.ts` or `vite.config.mts`. Defense in depth: CSP `connect-src 'self'` would block any accidental CDN fetch, surfaced as a CSP violation in DevTools.

Filenames are preserved verbatim (no Vite hashing) — required because `FilesetResolver.forVisionTasks` resolves the wasm pair by string concatenation and `modelAssetPath` is a literal URL.

`scripts/fetch-mediapipe.mjs` (referenced by `postinstall`) is a build-time fetcher; it is not invoked at runtime.

### MUST-S-11 — `npm audit` gate — **PASS**

`package.json:18`:
```json
"prepackage": "npm audit --omit=dev --audit-level=high",
```

Wired into the `package` script (`prepackage` is automatically invoked by npm before `package`).

**Verification run today** (2026-05-04):
- `npm audit --omit=dev --audit-level=high` → **exit 0** (PASS).
- 7 production-tree `moderate` advisories in the chain `file-type` (ASF parser DoS) → `jimp` → `@nut-tree-fork/nut-js` → no upstream fix available. Below the `high` threshold, so the gate passes.
- Full audit (`npm audit`, includes dev): 22 advisories (4 low, 12 moderate, 6 high) — but the high entries are all in `tar` / `electron-builder` (dev-only). The `--omit=dev` flag correctly excludes them from the release gate.

Recommendation: monitor the `file-type`/`jimp`/`nut-js` chain for upstream patches. None of these reach the runtime code path that handles user data — `jimp` is used by `nut-js` for screen image processing but nut-js inputs are programmatic (mouse/keyboard), not external file content. The DoS attack vector requires processing a hostile ASF file, which HandControl never does.

### MUST-S-12 — Settings unencrypted, documented — **PASS**

`src/main/settings/SettingsStore.ts:77-82`:
```ts
this.store = new Store<StoreShape>({
  name: 'handcontrol-settings',
  defaults: DEFAULT_SETTINGS as unknown as StoreShape,
});
```

No `encryptionKey` option passed — settings are plain JSON in `app.getPath('userData')/handcontrol-settings.json`. The persisted shape (`Settings` interface, lines 31-50) contains only operational config (model variant, filter coefficients, pinch threshold, paused-by-default, schema version). **No transcripts, no audio, no telemetry tokens, no credentials.**

Documentation:
- File-level JSDoc (lines 12-15) explicitly states the unencrypted choice and mentions Phase 2 migration to `safeStorage` if anything sensitive is added.
- `README.md` and `CLAUDE.md` reference the offline / no-secrets posture.
- This audit document captures the same.

---

## 4. Independent Threat Hunt

### MEDIUM-1 — No `unhandledRejection` handler

**Location**: `src/main/AppShell.ts:276-286`
**Description**: AppShell installs `process.on('uncaughtException', ...)` and `process.on('SIGINT', ...)`. Neither covers the case where a promise is rejected and never `await`-ed or `.catch`-ed — Node would emit an `unhandledRejection` event that the app currently ignores, and after `--unhandled-rejections=throw` (Node 16+ default in many builds) it terminates without running our cleanup.
**Attack scenario**: a buggy upstream dep or a future code change makes `OSController.dragMove` reject in a fire-and-forget call site; the process dies; the held mouse button stays held on the host OS. Same risk profile as MUST-S-08 callsite #2.
**Fix** (paste alongside the existing handlers):
```ts
process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.error('[main] unhandledRejection — releasing modifiers and exiting', msg);
  void os.panicReleaseAll();
  setTimeout(() => process.exit(1), 100);
});
```

### MEDIUM-2 — Unbounded audio chunk buffer in STTService

**Location**: `src/main/stt/STTService.ts:198-209`
**Description**: `pushChunk` appends incoming Int16 PCM into `this.chunks: Int16Array[]` with no upper bound. While `active === true` (PTT held), chunks accumulate indefinitely. Even a benign user holding PTT for an hour ≈ 16000 samples/s × 2 bytes × 3600 s ≈ 115 MB resident in main-process memory.
**Attack scenario**: a compromised renderer (Chromium RCE) could spam `dictateAudioChunk` channels at maximum bandwidth. The zod schema accepts `pcm` of any size (it only checks `instanceof ArrayBuffer`), and the FSMReducer only gates on state. Result: main-process OOM, possibly without firing panic release.
**Fix**: enforce a hard cap matching the worst legitimate utterance (e.g. 60 s = 1.92 MB at 16 kHz Int16).
```ts
const MAX_DICTATION_BYTES = 60 * 16000 * 2; // 60 s of 16 kHz Int16 mono
private bytesBuffered = 0;
pushChunk(pcm: ArrayBuffer): void {
  if (!this.active) return;
  if (this.bytesBuffered + pcm.byteLength > MAX_DICTATION_BYTES) {
    this.active = false;
    this.cb.onResult({ success: false, error: 'audio_too_long' });
    this.chunks = [];
    this.bytesBuffered = 0;
    return;
  }
  this.bytesBuffered += pcm.byteLength;
  // ... existing append logic ...
}
```
Also reset `bytesBuffered = 0` in `start()` and `stop()`.

Add a new error code `'audio_too_long'` to the enumerated `STTErrorCode` union.

### LOW-1 — RPC channels exposed in preload but no main-side handlers

**Location**: `src/preload/index.ts:84-88` exposes `getSettings`, `setSettings`, `downloadModel` via `ipcRenderer.invoke` on channels `settings:get`, `settings:set`, `model:download`. Grep across `src/main` shows **no `ipcMain.handle` registrations** for these channels.
**Description**: this is a **functionality gap**, not a security vulnerability — Electron's `ipcRenderer.invoke` against an unhandled channel rejects with a clear error; no information leak. But the SettingsPanel UI presumably uses these calls and they will simply fail. Worth flagging because the intuitive read of the audit task ("every IPC channel that's not validated") could mistake unimplemented for unvalidated.
**Recommendation**: either implement the main-side handlers (with a zod schema for the `setSettings` patch) before users discover the broken UI, or remove the preload exports until they are.

### LOW-2 — No lint rule blocking `electron`'s `ipcRenderer` import outside `src/preload/`

**Location**: `.eslintrc.cjs`
**Description**: The lint config has `no-restricted-imports` rules for `@nut-tree-fork/nut-js` and `smart-whisper` but none for `ipcRenderer`. Today the boundary holds (verified by grep), but a future renderer-side commit could re-introduce the raw IPC import without breaking lint.
**Fix** (add to `.eslintrc.cjs` rules under `no-restricted-syntax`):
```js
{
  selector: "ImportDeclaration[source.value='electron'] ImportSpecifier[imported.name='ipcRenderer']",
  message: 'Only src/preload/index.ts may import ipcRenderer. Use window.handcontrol.* in the renderer.',
},
```
With an override that exempts `src/preload/index.ts`. Equivalent to the existing nut-js / smart-whisper firewalls.

### Threat-hunt areas with NO findings

- ✓ **Eval / dynamic code**: no `eval(`, no `new Function(`. The single `require('koffi')` in `PasswordFieldGuard.ts:77` is a deliberate lazy-load with a static module specifier, not user-controllable.
- ✓ **Console.log of PII**: only one `console.log` in `src/` (`AppShell.ts:127`, the boot banner). All `console.warn`/`error` paths inspected; none stringify Intent payloads, transcripts, or PCM. Lint rule provides defense in depth.
- ✓ **Filesystem writes of user content**: only `electron-store` writes (`SettingsStore.update`), which writes only operational config (no transcripts, no audio). No `fs.write*` calls on user input.
- ✓ **Foreign-origin requests**: CSP `connect-src 'self'` blocks all egress; runtime code uses only relative paths.
- ✓ **IPC channels validated**: every one of the 10 forward Intent channels runs `IntentSchema.safeParse` in a single loop; coverage is structural (cannot accidentally miss a channel).
- ✓ **Renderer untrust posture**: zod validation, payload-field-only logging, and the `mode_invariant` last-resort firewall are all in place.
- ✓ **Modifier safety**: 5 callsites + watchdog + atomic-chord (`keyboard.type`) discipline.
- ✓ **Privacy in reverse channels**: `dictate:result` schema rejects any field beyond `success` and `error`.
- ✓ **Settings privacy**: persisted shape contains zero sensitive data.

---

## 5. Recommendations

### Blocker for v1.0
1. **Bake real Whisper model SHA-256 hashes** into `WHISPER_MODEL_HASHES` (MUST-S-09).
2. **Add `unhandledRejection` handler** in `AppShell.ts` (MEDIUM-1).

### Before v1.0 (strongly recommended)
3. **Cap audio chunk buffer at 60 s** in `STTService.pushChunk` (MEDIUM-2).
4. **Add lint rule blocking `ipcRenderer` import outside `src/preload/`** (LOW-2).

### Phase 2 (nice-to-have)
5. **Implement settings RPC handlers** (`settings:get`, `settings:set`, `model:download`) on the main side, with zod-validated patch payloads (LOW-1 + UI completeness).
6. **Replace title-substring password heuristic** with UI Automation Provider sniffing for browser fields — would catch Chrome/Firefox/Edge password fields properly. Currently a documented limitation; not regression-blocking.
7. **Code-sign the .exe** (MUST-S-13, deferred per DEC-018 SmartScreen-accepted-for-MVP decision).
8. **Migrate to `safeStorage`** if Phase 2 adds anything sensitive to settings (currently nothing requires it).

### Informational
- The `Coord` zod schema in `src/shared/intents.ts:24` is unused. Remove or reference (lint warning, not security).
- Watchdog interval (200 ms) is tighter than PRD §11.13's nominal 500 ms — fine, just inconsistent docs.

---

## 6. Sign-off

Security audit completed 2026-05-04. Verdict: **APPROVED WITH CONDITIONS** (bake whisper model hashes + add unhandledRejection handler).
Auditor: security agent.

---

## 7. Post-Audit Fixes Applied (appended 2026-05-04, backend-dev)

The original verdict above is preserved verbatim. The following three mechanical fixes were applied in response to MEDIUM-1, MEDIUM-2, and LOW-2. The MUST-S-09 hash bake is still pending (requires the canonical artifact to be downloaded once) and remains the sole outstanding release condition.

### Fix A — `unhandledRejection` handler (MEDIUM-1, RESOLVED)

`src/main/AppShell.ts` — added `process.on('unhandledRejection', ...)` mirroring the existing `uncaughtException` handler. Logs the reason, fires `os.panicReleaseAll()`, emits a warn toast (best-effort, swallowing emitter throws if the bridge has been torn down), and exits with code 1 after a 100 ms grace period for the release to drain. Same envelope as MUST-S-08 callsite #2.

### Fix B — STTService 60 s audio buffer cap (MEDIUM-2, RESOLVED)

`src/main/stt/STTService.ts`:
- Added `MAX_SAMPLES = 16000 * 60` constant.
- Added `bufferedSamples: number` running counter; reset in `start()`, on `stop()` reset paths, on dispose, and on cap-trip.
- `pushChunk()` now: if `bufferedSamples + incomingSamples > MAX_SAMPLES`, drops the chunk, sets `active = false`, clears the buffer, emits `cb.onResult({ success: false, error: 'audio_too_long' })` exactly once, logs the cap trip with size only (NEVER buffer contents — MUST-S-04 / MUST-S-05 preserved).
- Extended `STTErrorCode` union with `'audio_too_long'`.

### Fix C — ESLint rule blocking `ipcRenderer` outside preload (LOW-2, RESOLVED)

`.eslintrc.cjs`:
- Added `electron` / `ipcRenderer` entry to the global `no-restricted-imports.paths`.
- Mirror entries added to the OSController and STTService overrides so their per-file `paths` re-list it (since the override replaces the rule entirely).
- New override for `src/preload/**/*.ts` that re-lists nut-js + smart-whisper restrictions but lifts the `ipcRenderer` block (preload is the sole legitimate consumer per MUST-S-03).

### Verification

- `npm run typecheck` → exit 0.
- `npm run lint` → 0 errors (3 pre-existing warnings unrelated).
- `npx vitest run` → **191 / 191 passed** (was 190; +1 new STTService cap test verifying that 61 s of audio in 1 s chunks fires the cap exactly once at the 61st chunk, sets `active=false`, and that subsequent `stop()` returns `audio_too_short`).

### Outstanding for unconditional v1.0

Only **MUST-S-09 hash bake** remains — the `WHISPER_MODEL_HASHES` and `EXPECTED_SHA256` constants are still pinned to `__PENDING__`. Procedure unchanged from §5 above.
