# HandControl — Security Audit v0.2.0 (Fase 1 v2 attack surface)

**Audit date:** 2026-05-05
**Auditor:** security agent
**Scope:** v0.2.0 NEW attack surface added on top of the v0.1.0 baseline. The v1 audit (`docs/SECURITY_AUDIT.md`, dated 2026-05-04, **APPROVED WITH CONDITIONS**) is treated as authoritative for the 12 MUST-S baseline and explicitly cross-referenced where v2 modules touch those invariants. This document audits ONLY what is new in Fase 1 v2 (TASKs #v2.1..#v2.85).
**v1 verdict (preserved):** APPROVED WITH CONDITIONS. v1 conditions remained outstanding in the v1 doc; the post-audit fix log in `SECURITY_AUDIT.md §7` resolved MEDIUM-1 (`unhandledRejection`), MEDIUM-2 (60s audio cap), and LOW-2 (lint rule). The whisper-hash bake (MUST-S-09) remains the single v1 outstanding item — unchanged in v2 and not re-flagged here.
**v2 verdict:** **APPROVED WITH CONDITIONS**.

---

## 1. Executive Summary

The v2 attack surface is large in count (~10 new modules, 8 new IPC channels, 3 new BrowserWindows) but disciplined in shape. Every new IPC handler runs `safeParse` or hand-validates at the boundary; the new BrowserWindows reuse the v1-hardened `webPreferences` block verbatim and apply `setIgnoreMouseEvents(true, { forward: true })`; the global CSP is enforced by the `webRequest.onHeadersReceived` filter on `session.defaultSession`, which is process-wide and therefore covers ghost.html and feedback.html as well as the main renderer; the ActionExecutor's `launch_app` and `open_url` paths reject the canonical attack patterns (shell-meta, UNC, non-http(s) protocols, NUL/CRLF in args) BEFORE spawn; `macro` enforces depth ≤1, steps ≤20, per-step delay ≤5000ms, and total wall-clock ≤30000ms, and the `BindingProfile` import path runs `BindingProfileSchema.safeParse` BEFORE merge, never logs file content.

Independent threat-hunt found **3** new findings: 1 MEDIUM (auto-launch toggle has no confirmation dialog), 2 LOW (unbounded `bindingProfiles` array, ghost-frame payload size not landmark-shape-checked). All are fixable with mechanical patches.

| Verdict | Count |
|---|---|
| v2 components PASS | 6 / 7 |
| v2 components PARTIAL | 1 / 7 (autoLaunch — no confirm dialog) |
| v2 components FAIL | 0 / 7 |
| Threat-hunt findings | 3 (0 critical, 0 high, 1 medium, 2 low) |

Conditions for unconditional APPROVED for v0.2.0:
1. **Add a confirmation dialog to `SET_AUTO_LAUNCH` enable path** in `src/main/AppShell.ts` (mirror the existing `SET_BACKGROUND_MODE` pattern). Without it, a hijacked renderer can flip auto-launch silently — a privacy/persistence escalation, not RCE, but easy to fix.
2. (Optional but recommended) **Bound `bindingProfiles` array** in `SettingsV2` (`.max(20)` is generous and aligns with the per-profile binding cap of 60).

Both conditions are mechanical; neither requires design changes.

---

## 2. v2 Attack Surface Map

| Area | New module(s) | New IPC channels | New BrowserWindow(s) | Trust boundary |
|---|---|---|---|---|
| v2-3 Calibration | `src/renderer/calibration/CalibrationWizard.ts` | none (uses existing `settings:set`) | none | renderer-only; persists summary statistics |
| v2-4 Ghost overlay | `src/main/ghost/GhostOverlayWindow.ts`, `src/renderer/ghost/{ghost.html,ghost-renderer.ts}` | `ghost:frame-update`, `ghost:frame-forward`, `ghost:state`, `ghost:config`, `lifecycle:background-mode-{entered,exited}`, `app:set-background-mode`, `app:set-auto-launch` | ghost (frameless, click-through, alwaysOnTop) | main `ipcMain.on` for frame, main `ipcMain.handle` for background/auto-launch |
| v2-5 Cursor feedback | `src/main/feedback/GlobalCursorFeedbackWindow.ts`, `src/renderer/feedback/{feedback.html,feedback-renderer.ts}` | `cursor:at`, `cursor:action-fired`, `cursor-feedback:config` | feedback (fullscreen frameless click-through) | listen-only renderer; main is sole sender |
| v2-6 Action Engine | `src/main/actions/{ActionExecutor.ts,ActionLogger.ts}` | `action:execute` | none | renderer-untrusted; main zod-validates EVERY descriptor |
| v2-7 Binding Dispatch | `src/renderer/bindings/BindingDispatcher.ts` | (none new — uses `action:execute`) | none | renderer→preload→main via `executeAction` RPC |
| v2-8 Bindings UI | `src/renderer/settings/{BindingsTab.ts,ActionEditor.ts}` | `dialog:pick-file`, `app:set-active-profile` | none | renderer-only DOM, calls main RPCs |
| v2-1/v2-9 Settings v2 | `src/shared/settings-v2.ts`, `src/main/settings/SettingsStore.ts` migration | none (extends `settings:get/set`) | none | main runs `migrateSettings` → `SettingsV2.parse` on every read; writes re-validate |

Network surface unchanged: still `connect-src 'self'` (no v2 module relaxes CSP). No telemetry, no model fetch, no analytics added in v2.

---

## 3. Per-Component Verification

### 3.1 ActionExecutor — `src/main/actions/ActionExecutor.ts` — **PASS**

Verified by direct read of lines 85–549.

**launch_app** (lines 274–338):
- Path validation rejects shell-meta `[& | ; < > $ \` " ' \n \r]` via `SHELL_META_REGEX = /[&|;<>$\`"'\n\r]/` (line 146; tested 281).
- UNC paths rejected: `rawPath.startsWith('\\\\') || rawPath.startsWith('//')` (line 296).
- Args rejected if non-string OR contain `[\n \r \0]` (line 290 — `/[\n\r\0]/`).
- Path existence verified via `fs.access(rawPath, fs.constants.F_OK)` (line 305).
- Spawn uses `defaultSpawn` (line 158–177) which sets `{ detached: true, stdio: 'ignore', shell: false, windowsHide: false }` — `shell:false` neutralises any shell-meta that survived validation (defense in depth), `stdio:'ignore'` denies pipe leaks, `detached:true` + `child.unref()` lets the parent exit without zombie. Logged hint is `path.basename(rawPath)` only — never the full path or args (line 322).
- PRIVACY: `console.warn` lines log `${msg}` from `err` only; no `path`/`args` content reaches the logger.

**open_url** (lines 340–378):
- `new URL(action.url)` throws on non-URL → caught → `url_invalid` (line 344–349).
- Protocol allow-list: `url.protocol !== 'http:' && url.protocol !== 'https:'` rejects `javascript:`, `file:`, `data:`, `vbscript:`, `chrome-extension:`, `ftp:`, `mailto:`, etc. (line 351).
- Logged hint is `url.hostname` only (line 363, 373).

**type_text** (lines 380–402):
- Length capped at 2000 by zod schema (`bindings.ts:86`: `text: z.string().max(2000)`).
- LOG: `len=${len}` only (line 387, 397) — text content never reaches the logger.

**macro** (lines 404–468):
- Depth ≤1 via `MACRO_MAX_DEPTH = 1` (line 143) and check at line 408 (`depth >= MACRO_MAX_DEPTH`). When recursion happens, `runMacro` is called with `depth + 1`, so a nested macro hits the gate.
- Steps ≤20 via `MACRO_MAX_STEPS = 20` (line 139, gate at 419) — matches zod `.max(20)` in `bindings.ts:98`.
- Per-step delay ≤5000ms via `MACRO_MAX_STEP_DELAY_MS = 5000` (line 140, gate at 427). Matches zod `.max(5000)` in `bindings.ts:94`.
- Total wall-clock ≤30000ms via `MACRO_MAX_TOTAL_MS = 30_000` (line 141, gate at 438) — checked BEFORE each step so a runaway sub-step still trips the cap.

**shortcut** (lines 247–272):
- Array shape (size 1–6, non-empty strings) enforced by zod (`bindings.ts:73`: `keys: z.array(z.string().min(1)).min(1).max(6)`).
- Key tokens are validated by `OSController.typeArbitraryShortcut` (per ActionExecutor file-level comment); Esc is reserved per v1 audit.

**Overall PASS** — every documented hardening check is implemented and matches the file-level header comments. `execute()` is wrapped in a top-level try/catch (line 192–223) that NEVER throws — every error path returns `{ok:false, error: <enum>}`.

### 3.2 BindingDispatcher + Profile import — `src/renderer/bindings/BindingDispatcher.ts` + `src/renderer/settings/BindingsTab.ts` — **PASS**

**BindingProfile import** (`BindingsTab.ts:311–361`):
- `JSON.parse(text)` is wrapped in try/catch — malformed JSON → `'JSON non valido.'` toast, NEVER logs the file content (line 319–325).
- `BindingProfileSchema.safeParse(parsed)` runs BEFORE any merge into `state.profiles` (line 327).
- On `result.success === false`: `'Profilo non valido.'` toast — file content never reaches logger or toast text (line 327–336; comment at 329 explicitly states "we deliberately do NOT log the file contents").
- Only on success: `state.profiles.push(fresh)` and `setSettings({...})` (line 343–344).
- ID is regenerated with `newId()` to prevent collisions (line 340).

**High-risk shortcut acknowledgement** (`bindings.ts:180–187`, enforced in `ActionEditor.ts:266–271`):
- `HIGH_RISK_SHORTCUTS` covers all 6 required chords: `[Win,L]`, `[Alt,F4]`, `[Ctrl,Alt,Delete]`, `[Win,D]`, `[Win,R]`, `[Ctrl,Shift,Esc]`.
- `isHighRiskShortcut` is case-insensitive AND order-sensitive AND length-strict (verified by tests in `src/shared/__tests__/bindings.test.ts:250–278`).
- `ActionEditor.validateAndBuild` rejects save if `isHighRiskShortcut(keys) && draft.highRiskAcknowledged !== true` (line 266) with a clear message. Acknowledgement checkbox state is bound to `draft.highRiskAcknowledged` (line 590–592).

**Privacy in dispatcher** (`BindingDispatcher.ts`):
- `console.warn` at line 252 logs `id`, `kind`, `error` code only — never payload contents (file header §"PRIVACY" at line 31–35 makes this an explicit invariant).

### 3.3 New Electron Windows — Ghost + Feedback — **PASS**

**Ghost** (`GhostOverlayWindow.ts:117–138`):
```ts
webPreferences: {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  preload: path.join(__dirname, '..', 'preload', 'index.js'),
}
```
Identical to the main window's hardening (`AppShell.ts:657–663`). `setIgnoreMouseEvents(true, { forward: true })` set at line 142.

**Feedback** (`GlobalCursorFeedbackWindow.ts:71–92`):
Same hardening block. `setIgnoreMouseEvents(true, { forward: true })` at line 97 + `setAlwaysOnTop(true, 'screen-saver')` at line 99.

**CSP coverage** — verified at `AppShell.ts:74–85`:
```ts
session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
  // ... strip existing CSP, set canonical CSP_POLICY ...
});
```
The filter is registered on `session.defaultSession` with no URL filter argument — Electron applies it to ALL HTTP/file responses for the default session. Both ghost.html and feedback.html load via `win.loadFile(...)` and use `session.defaultSession` (BrowserWindow doesn't override the session option — verified). They ALSO carry inline `<meta http-equiv="Content-Security-Policy">` tags in their HTML (`ghost.html:11–14`, `feedback.html:11–14`) that match the canonical policy verbatim. Defense in depth.

**Wire surface** (privacy):
- Ghost — `pushFrame(landmarks: number[][][])`, `pushState(state: string)`, `setConfig(GhostOverlayConfig)`. No transcripts, no audio, no PCM, no password-class data — TS surface enforces it (file header at line 17–22 makes this an explicit invariant).
- Feedback — `pushCursorAt(xPx, yPx)`, `pushAction(kind, xPx, yPx)`, `setConfig(CursorFeedbackConfig)`. Same posture — only screen-pixel coords + 5-element kind enum + bool toggles + 5 hex color strings. `feedback.html:24–28` adds `pointer-events: none` at the CSS layer as belt-and-braces in case the click-through flag is ever cleared.

### 3.4 Calibration Wizard — `src/renderer/calibration/CalibrationWizard.ts` — **PASS**

- Persisted `CalibrationData` (`settings-v2.ts:39–56`) contains only:
  - `activeRect` (4 numbers in [0,1]),
  - `pinchThreshold`, `openPalmRadius`, `referenceHandSize` (numbers),
  - `dominantHand` ('L'|'R'),
  - `completedAt` (ISO timestamp).
  No raw landmarks, no video frames, no per-frame trace.
- File header (lines 8–14) explicitly forbids `console.log` of landmark coords and `Date.now()` use.
- No network calls — wizard is pure DOM/Canvas. CSP `connect-src 'self'` would block any accidental `fetch` regardless.

### 3.5 Settings v2 / migration — `src/shared/settings-v2.ts` + `src/main/settings/SettingsStore.ts` — **PASS**

**`migrateSettings`** (`settings-v2.ts:174–210`):
- `null`/`undefined`/non-object input → `defaultSettingsV2()` (line 175–181).
- `schemaVersion === 2`: `SettingsV2.parse(input)` round-trip (line 187).
- Otherwise (v1 or pre-v1): copy known fields verbatim, fill rest from defaults via `SettingsV2.parse(merged)` (line 192–209).
- `parse` throws on out-of-schema input — caller (`SettingsStore.get`) bubbles it; the file-level doc at lines 167–172 promises the calling shell either falls back to defaults+toast or shows a dev-only crash dialog.
- File-level comment (line 170–172) explicitly forbids logging the raw payload (privacy: settings can include user paths via `launch_app`).

**`SettingsStore.update`** (`SettingsStore.ts:98–127`):
- Patch is shallow-merged + deep-merged on `filter` only.
- `SettingsV2.parse(merged)` runs BEFORE `store.set(...)` (line 112). Out-of-schema patches never reach disk.

**Default profile** (`bindings.ts:245–312`, `makeDefaultBindingProfile`):
- 8 bindings, all click / shortcut / ptt to `Ctrl+C`, `Ctrl+V`, `Alt+Tab`, `Alt+Shift+Tab`, `Ctrl+Tab`. **None of these are in `HIGH_RISK_SHORTCUTS`** (verified — `[Win,L]`, `[Alt,F4]`, `[Ctrl,Alt,Delete]`, `[Win,D]`, `[Win,R]`, `[Ctrl,Shift,Esc]` are all absent from the default).

**`bindingProfiles` array bound** — `settings-v2.ts:139–142`:
```ts
bindingProfiles: z.array(BindingProfile).min(1).default(...)
```
**There is NO `.max()` on the array.** Each profile is bound (`BindingProfile.bindings.max(60)` at `bindings.ts:162`, name max 60 chars), so the absolute on-disk worst case is bounded — but the count of profiles is unbounded. Flagged as **LOW-2** below.

### 3.6 New IPC channels — **PASS** (with caveat on auto-launch)

**`EXECUTE_ACTION`** (`AppShell.ts:253–263`):
- Hand-runs `ActionDescriptor.safeParse(payload)` before dispatch.
- On invalid: logs only the `path` field-name strings, never raw payload (line 256–259). Returns `{ok:false, error:'invalid_payload'}`.
- Handler is `async` and returns the executor's promise — `actionExecutor.execute()` itself never throws (audited above), so `ipcMain.handle` cannot reject.

**`SET_ACTIVE_PROFILE`** (`AppShell.ts:325–336`):
- Validates `typeof id === 'string' && id.length > 0`.
- Validates `id` exists in `settings.bindingProfiles` BEFORE persisting.
- Returns enum `error` codes — never echoes the raw input.

**`PICK_FILE`** (`AppShell.ts:344–384`):
- `properties` HARD-CLAMPED to `['openFile']` regardless of what the renderer sends (line 368). No `openDirectory`, no `multiSelections`.
- `filters` validated structurally (each entry must have `name: string` and `extensions: string[]` of strings) before being forwarded — malformed filters are dropped (line 350–363).
- Resolved path is returned to renderer but NEVER logged (only the "dialog failed" path logs an error message — line 381).

**`SET_BACKGROUND_MODE`** (`AppShell.ts:284–319`):
- Confirmation dialog shown when `enabled === true` (line 289–315). Dialog text explicitly explains the privacy implications.
- On disable: skip dialog (always safe to revert).

**`SET_AUTO_LAUNCH`** (`AppShell.ts:387–402`):
- Validates `typeof enabled === 'boolean'`.
- Calls `app.setLoginItemSettings({ openAtLogin, path: process.execPath, args: ['--autostarted'] })`.
- **NO confirmation dialog**. A hijacked renderer (or a malicious profile import that triggers a UI flow) can flip auto-launch silently. Flagged as **MEDIUM-1** below.

### 3.7 Independent threat hunt — see §4 below

---

## 4. New Threat-Hunt Findings (v0.2.0)

### MEDIUM-1 — `SET_AUTO_LAUNCH` has no confirmation dialog

**Location:** `src/main/AppShell.ts:387–402`
**Description:** `SET_BACKGROUND_MODE` (line 284) ships a `dialog.showMessageBox` confirmation when enabling because the privacy/UX surface is meaningful. `SET_AUTO_LAUNCH` does not — yet enabling auto-launch is a persistence escalation: a hijacked renderer or an imported malicious profile that drives the SettingsPanel could flip the user's machine to launch HandControl (with `--autostarted`) at every login without the user's awareness.
**Attack scenario:** a Chromium RCE in the renderer, OR a chained logic flaw that surfaces a UI control, calls `window.handcontrol.setAutoLaunch(true)`. The OS-level effect persists across reboots; the user's SmartScreen warning is bypassed because they accepted it once at first launch. Combined with an exfil binding in a profile, this becomes long-lived presence.
**Severity:** MEDIUM. Not RCE on its own; not a privilege escalation; but it crosses a "this app starts on login" trust boundary that the user should explicitly consent to.
**Fix:** mirror `SET_BACKGROUND_MODE`. Sketch:
```ts
ipcMain.handle(IPC_RPC_CHANNELS.SET_AUTO_LAUNCH, async (_e, enabled: unknown) => {
  if (typeof enabled !== 'boolean') return { ok: false };
  if (enabled) {
    const targetWindow = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const opts = {
      type: 'question' as const,
      buttons: ['Annulla', 'Attiva'],
      defaultId: 0,
      cancelId: 0,
      title: 'Avviare HandControl con Windows?',
      message: 'HandControl si avvierà automaticamente al login.',
      detail: 'Potrai disattivarlo in qualsiasi momento dalle Impostazioni.',
    };
    const res = targetWindow
      ? await dialog.showMessageBox(targetWindow, opts)
      : await dialog.showMessageBox(opts);
    if (res.response !== 1) return { ok: false };
  }
  // ... existing setLoginItemSettings + persist logic ...
});
```

### LOW-1 — `bindingProfiles` array is unbounded in `SettingsV2`

**Location:** `src/shared/settings-v2.ts:139–142`
**Description:** `BindingProfile.bindings` is bounded at 60, profile `name` at 60 chars, but the `bindingProfiles` array itself has only `.min(1)` — no upper bound. An attacker (or a slip in the import UI) could push thousands of profiles into settings, balooning the on-disk file and slowing every `migrateSettings` call (which runs on every `SettingsStore.get()`).
**Attack scenario:** repeated import of a malformed-but-valid profile JSON. Worst case: GBs of disk + multi-second settings parse on every read.
**Fix:** add `.max(20)` (or any sane number ≥ realistic user usage):
```ts
bindingProfiles: z.array(BindingProfile).min(1).max(20).default(...)
```
And surface a "profili massimi raggiunti" toast in `BindingsTab.ts` when the user attempts to add a 21st profile (new + duplicate + import).

### LOW-2 — Ghost frame payload size: only outer-array length is bounded, not landmark shape

**Location:** `src/main/AppShell.ts:450–457`
```ts
ipcMain.on(IPC_GHOST_CHANNELS.FRAME_UPDATE_FROM_RENDERER, (_e, payload: unknown) => {
  if (!Array.isArray(payload)) return;
  if (payload.length > 4) return;
  ghost.pushFrame(payload as number[][][]);
});
```
**Description:** the handler caps the outer array at 4 hands, but does not validate that each inner element is an array of 21 landmarks of exactly 4 numbers. A hijacked renderer could send `[arr_of_1_million_elements, ...]` x4 hands; the ghost renderer would receive it and try to draw it. The ghost is sandboxed and click-through, so the worst case is renderer memory pressure / stutter on the ghost — not RCE — but the budget is essentially unbounded.
**Attack scenario:** a compromised renderer floods the ghost with huge landmark arrays, causing main-process memory pressure (the IPC payload is structured-cloned through main) and ghost-renderer GC thrashing.
**Severity:** LOW. The ghost window is fully sandboxed (verified §3.3) and the channel is `ipcMain.on` not `handle`, so no return-value attack. Still, structural bounds match the existing defensive style elsewhere.
**Fix:** validate inner shape. Sketch:
```ts
const ok = (payload as unknown[]).every((hand) =>
  Array.isArray(hand) &&
  hand.length === 21 &&
  (hand as unknown[]).every((lm) =>
    Array.isArray(lm) && lm.length >= 2 && lm.length <= 4 &&
    (lm as unknown[]).every((n) => typeof n === 'number' && Number.isFinite(n))
  ),
);
if (!ok) return;
```

### Threat-hunt areas with NO new findings

- ✓ **Renderer crafted ActionDescriptor bypassing validation**: `AppShell.ts:254` runs `ActionDescriptor.safeParse(payload)` before dispatch. The schema's `z.lazy()` recursion is correctly typed (`bindings.ts:60`). Even if a renderer crafts a deeply-nested macro, the runtime depth gate (`MACRO_MAX_DEPTH = 1`, `ActionExecutor.ts:408`) catches it before any side-effect.
- ✓ **Profile-import escalation via macro of N launch_app calls**: macro `.max(20)` (zod) and `MACRO_MAX_TOTAL_MS = 30_000` (runtime) bound the blast radius. Each `launch_app` step still goes through path/UNC/shell-meta/F_OK validation. A malicious 19-app macro is functionally equivalent to a user manually clicking 19 launch_app bindings — they could do that anyway. No NEW privilege via the macro path.
- ✓ **Feedback / ghost windows injected events**: Both renderers are LISTEN-only (preload exposes `onCursorAt`, `onAction`, `onCursorFeedbackConfig`, `onGhostFrame`, `onGhostState`, `onGhostConfig` — no `send` to main). The ghost renderer DOES have `pushGhostFrame` exposed in preload, but it goes from the MAIN renderer (not the ghost) to main, so the ghost itself cannot inject — verified `src/preload/index.ts:179–212`.
- ✓ **`AppShell.ts` `ipcMain.handle('action:execute', ...)` async/await**: handler is `async`, returns `actionExecutor.execute(parsed.data)` which itself never throws (top-level try/catch at `ActionExecutor.ts:192–223`). No unhandled rejection path. v1 fix Fix-A added a `process.on('unhandledRejection', ...)` global net regardless (`AppShell.ts:607–621`).
- ✓ **`console.log` of `path`, `url`, `text`, `args`**: full repo grep with the privacy-sensitive identifiers comes back empty for v2 modules. Every `console.warn` in `ActionExecutor.ts` logs `${msg}` from the caught `err` and the action `kind` / pre-extracted `hint` (basename, hostname, chord, len=N) — never the raw payload field. `ActionLogger.ts` is constrained by its `ActionLogEntry` type (line 62–79) which has no `path`/`url`/`text`/`args` field — the type system is the enforcement.
- ✓ **`eval`, `Function` constructor, dynamic `require`, fs.write to user content**: empty grep across `src/`. Only `koffi` lazy-load in `PasswordFieldGuard.ts` (v1, audited PASS) is a static-string `require`. `ActionLogger` writes to `app.getPath('userData')/handcontrol-actions.log` — a controlled location, not user content; entries are JSON-Lines with the privacy-sanitized `ActionLogEntry` shape.
- ✓ **CSP defense in depth**: `webRequest.onHeadersReceived` registered on `session.defaultSession` is process-wide; both ghost.html and feedback.html load via the default session (no custom session option in BrowserWindow constructors — verified) and additionally carry inline `<meta http-equiv="Content-Security-Policy">` tags matching the canonical policy.
- ✓ **`bindingProfiles` import doesn't enable prototype pollution**: `BindingProfileSchema.safeParse` returns a freshly-constructed object via zod's pipeline (not a clone of the input); even a malicious `__proto__` key in the JSON would be ignored by zod's `z.object({...})` (only known keys survive).
- ✓ **No new `npm audit --omit=dev --audit-level=high` findings**: re-run today (2026-05-05) → exit 0. 7 production-tree `moderate` advisories in the `file-type → jimp → nut-js` chain (unchanged from v1; documented in v1 audit §MUST-S-11). No high-or-critical advisory. No v2 dependency added new vulnerabilities (the v2 work used only zod, electron, electron-store, koffi — all pre-existing).

---

## 5. Recommendations

### Blocker for v0.2.0
1. **Add confirmation dialog to `SET_AUTO_LAUNCH` enable path** (MEDIUM-1).

### Before v0.2.0 (strongly recommended)
2. **Bound `bindingProfiles` array** with `.max(20)` and surface a UI toast on overflow (LOW-1).
3. **Validate ghost-frame inner-array shape** at the IPC boundary (LOW-2).

### Carried forward from v1 (still outstanding)
4. **Bake real Whisper model SHA-256 hashes** into `WHISPER_MODEL_HASHES` (MUST-S-09 in v1 audit). Unchanged by v2 work — still the single v1 condition.

### Phase 2 (nice-to-have, out of scope)
5. Per-profile signing for imported JSON (HMAC-tagged exports + verify on import) — would let users distribute community profiles without trust footguns.
6. UI Automation Provider sniffing for browser password fields (v1 §5 #6 — still relevant).
7. Code-sign the .exe (v1 §5 #7 — still deferred per DEC-018).

---

## 6. Sign-off

v0.2.0 security audit completed 2026-05-05. Verdict: **APPROVED WITH CONDITIONS** (add `SET_AUTO_LAUNCH` confirm dialog; recommended also: bound `bindingProfiles.max(20)`, validate ghost-frame shape; v1 condition MUST-S-09 hash bake remains outstanding from v0.1.0). Auditor: security agent.

---

## 7. Post-Audit Fixes Applied (2026-05-05, backend-dev)

All three v0.2.0 conditions from §1 / §5 are closed. The original verdict above
is preserved verbatim; the post-fix verdict below supersedes it for v0.2.0
release-gate purposes only.

**MEDIUM-1 — `SET_AUTO_LAUNCH` confirmation dialog: CLOSED.**
- `src/main/AppShell.ts` `SET_AUTO_LAUNCH` handler now mirrors the
  `SET_BACKGROUND_MODE` pattern. When the renderer requests `enabled: true`
  AND the current setting is `false`, the handler awaits
  `dialog.showMessageBox` with buttons `['Attiva', 'Annulla']` (defaultId/cancelId
  = 1, type `'warning'`). Only on user-confirm does it call
  `app.setLoginItemSettings` and persist. On cancel the handler returns
  `{ ok: false, reason: 'user_cancelled' }` and settings are unchanged.
  Disabling (`enabled: false`) skips the dialog (always safe to revert). The
  re-enable case (already enabled) skips the dialog (idempotent).
- Verified by 5 new tests in `src/main/__tests__/AppShell-background.test.ts`
  (Attiva-confirms, Annulla-cancels, disable-skips-dialog, non-boolean rejected,
  re-enable-skips-dialog).

**LOW-1 — `bindingProfiles` array cap: CLOSED.**
- `src/shared/settings-v2.ts` `bindingProfiles` now has `.max(20)` with an
  explanatory comment.
- `src/renderer/settings/BindingsTab.ts` exports `MAX_BINDING_PROFILES = 20`
  internally and refuses with a category-only warn toast
  ("Hai raggiunto il limite di 20 profili — elimina un profilo prima di crearne
  un altro") for "Nuovo", "Duplica", and "Importa" when the user is at the cap.
  The import path checks the cap BEFORE reading file contents to avoid wasted
  parsing.
- Verified by 2 new tests in `src/shared/__tests__/settings-v2.test.ts`
  (20 passes, 21 throws) and 3 new tests in
  `src/renderer/__tests__/BindingsTab.test.ts` (Nuovo, Duplica, Importa each
  blocked at 20 with warn toast).

**LOW-2 — Ghost frame inner-shape validation: CLOSED.**
- `src/main/AppShell.ts` declares `GhostLandmarksFrame =
  z.array(z.array(z.tuple([z.number(), z.number()])).max(21)).max(4)` and runs
  `safeParse` on every `ghost:frame-update-from-renderer` payload. Invalid
  payloads (non-array, malformed landmarks, wrong tuple arity, >4 hands, >21
  landmarks/hand, gigantic flooded inner arrays) are dropped silently — no log,
  no echo. Only structurally-valid frames reach `ghost.pushFrame`.
- The schema matches the actual emit path verified in `src/renderer/AppRoot.ts`
  (`pushGhostFrame` emits `[x, y]` 2-tuples per landmark, not `[x, y, z]`).
- Verified by 11 new tests in `src/main/__tests__/AppShell-ghost-frame.test.ts`
  covering valid 1/2-hand frames, empty array, all rejection paths, and the
  flood-attack scenario (100k inner landmarks dropped).

**Test totals:** `npx vitest run` — 534/534 tests pass across 35 files
(513 prior + 21 new). `npm run typecheck` exit 0. `npm run lint` 0 errors
(3 pre-existing warnings outside this work).

**Post-fix verdict: APPROVED.**

The v0.1.0-carryforward whisper-hash bake (MUST-S-09) remains the single
outstanding security item; it is intentionally out of scope for the v0.2.0
release gate per the original audit §5.4.
