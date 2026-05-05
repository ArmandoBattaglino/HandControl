/**
 * ActionExecutor — TASK #v2.53. The dispatcher between BindingDispatcher
 * (AREA v2-7, renderer-side) and the OS actuation layer (OSController +
 * electron.shell + child_process).
 *
 * One method, `execute(action)`, switches on the discriminated `kind` field
 * of an `ActionDescriptor` (frozen contract in `src/shared/bindings.ts`,
 * 9 kinds) and dispatches to:
 *   - click          → OSController.click | clickMiddle
 *   - shortcut       → OSController.typeArbitraryShortcut
 *   - launch_app     → spawn(path, args, {detached, stdio:'ignore', shell:false})
 *   - open_url       → electron.shell.openExternal (http(s) only)
 *   - type_text      → OSController.typeText
 *   - macro          → recursive run with sleeps + caps
 *   - pause_toggle   → emitIntent('PAUSE_TOGGLE')   (synthetic FSM Intent)
 *   - ptt            → emitIntent('DICTATE_START')   (paired DICTATE_STOP comes
 *                      from the gesture release in BindingDispatcher AREA v2-7)
 *   - system         → OSController.sendSystemKey
 *
 * Public contract: `execute(action) -> {ok, error?}`. NEVER throws. Every
 * failure path returns a fixed-enum `error` string; the caller (BindingDispatcher
 * / dev test harness) reads `ok` and may emit a toast. The executor itself
 * also calls `deps.onToast` for user-visible failures (path_not_found, etc.).
 *
 * --- SECURITY ---
 *
 * 1. launch_app
 *    - `spawn(path, args, {shell:false})` — no shell, no expansion. We use the
 *      absolute path directly; no PATH lookup, no `cmd /c`.
 *    - The path is validated:
 *        a. must be a non-empty string
 *        b. must NOT contain shell-meta characters (& | ; < > $ ` " ' newlines)
 *           even though `shell:false` already neutralizes them — defense in
 *           depth: rejects suspicious bindings before they reach spawn.
 *        c. must NOT be a UNC path (`\\server\share\...`) — easy footgun for
 *           credential-fishing.
 *        d. must `fs.access(path, fs.constants.F_OK)` — file exists.
 *        Note: we deliberately do NOT enforce `X_OK` because Windows
 *        Node.js `fs.access` semantics for `X_OK` are not meaningful (returns
 *        true for every readable file). F_OK is sufficient — Windows decides
 *        executability at spawn time via the file's PE header.
 *    - args are an array (never a single string that a buggy caller could
 *      split). Each arg may be any string — they're passed as separate argv
 *      entries to the spawned process so quoting is the OS's responsibility.
 *    - LOG: only the basename. NEVER full path, NEVER args (could contain
 *      anything user-supplied).
 *
 * 2. open_url
 *    - URL parser must succeed AND `protocol` must be `http:` or `https:`.
 *      `javascript:`, `file:`, `data:`, `vbscript:`, etc. all rejected.
 *    - LOG: only the hostname.
 *
 * 3. shortcut
 *    - The OSController layer is the authoritative validator (it owns the
 *      Key allow-list AND the reserved-key list — Esc cannot be bound).
 *    - We catch the OSController throw and return `shortcut_invalid` /
 *      `shortcut_reserved`.
 *    - LOG: chord name (e.g. 'Ctrl+C') — no transcript content, no payload.
 *
 * 4. type_text
 *    - LOG: text length only. NEVER content. No `console.log(text)`. We don't
 *      even pass `text` to the logger — only `len=N`.
 *
 * 5. macro
 *    - Cap 20 steps (matches the zod schema in bindings.ts).
 *    - Cap 5000 ms per step delay (matches the zod schema).
 *    - Cap 30000 ms total elapsed wall-clock — runtime enforced.
 *    - Cap recursion depth = 1 — i.e. top-level macros run, but a macro
 *      step containing a `kind:'macro'` is rejected. The bindings.ts schema
 *      allows nesting via `z.lazy()` (the schema is frozen); the depth guard
 *      lives here. This avoids exponential blow-up + stack-overflow attacks.
 *
 * --- PRIVACY ---
 *
 * MUST-S-04 / MUST-S-05 / DEC-016: this module NEVER logs:
 *   - `action.text` (could be a password)
 *   - `action.path` full (basename only via the logger 'hint' field)
 *   - `action.args[*]` (could contain anything — passwords-as-args, file
 *     contents passed as args)
 *   - `action.url` full (hostname only)
 * Toast messages are CATEGORY-ONLY: 'Azione fallita: file non trovato', NEVER
 * 'Failed to launch /path/to/app.exe'.
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { ActionDescriptor } from '@shared/bindings';
import type { OSController } from '../os/OSController';
import type { ActionLogger, ActionErrorCode } from './ActionLogger';
import type { ControlStateService } from '../control/ControlStateService';

/**
 * Indirection over `electron.shell.openExternal` so unit tests don't have to
 * mock `electron`. AppShell injects the real `shell.openExternal` binding.
 */
export type OpenExternalFn = (url: string) => Promise<void>;

/**
 * Indirection over `child_process.spawn` for testability. Default
 * implementation in `defaultSpawn` below uses the real spawn with the
 * security-hardened option set (`shell:false`, `detached:true`,
 * `stdio:'ignore'`).
 */
export type SpawnFn = (cmd: string, args: readonly string[]) => Promise<void>;

export interface SyntheticIntentEmitter {
  /**
   * Dispatch a synthetic Intent into FSMReducer. AppShell wires this to
   * `reducer.handleIntent({type})`. We pass the Intent as a string token
   * (not the typed Intent object) because ActionExecutor MUST NOT depend on
   * the full Intent shape — it only emits PAUSE_TOGGLE / DICTATE_START /
   * DICTATE_STOP, and growing the surface here would tempt callers to
   * bypass FSMReducer.
   */
  (kind: 'PAUSE_TOGGLE' | 'DICTATE_START' | 'DICTATE_STOP'): Promise<void>;
}

export interface ActionExecutorDeps {
  os: OSController;
  /** Synthetic Intent dispatcher — used by pause_toggle and ptt. */
  emitIntent: SyntheticIntentEmitter;
  /** electron.shell.openExternal injected by AppShell. */
  openExternal: OpenExternalFn;
  /** child_process.spawn wrapped to enforce {shell:false, detached:true, stdio:'ignore'}. */
  spawn: SpawnFn;
  /** Append-only logger. */
  logger: ActionLogger;
  /** Optional toast emitter for user-visible failures. */
  onToast?: (toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }) => void;
  /**
   * BUG-02 / Policy A — when supplied AND `controlState.getSource()` is
   * MOUSE, every action is rejected before any side effect with
   * `error: 'mouse_control_active'`. This closes the bypass that used to
   * let custom binding actions (`click`, `shortcut`, `type_text`,
   * `launch_app`, `open_url`, `macro`, `pause_toggle`, `ptt`, `system`)
   * fire while the user was driving the cursor with the physical mouse.
   *
   * Optional for backward-compat with existing tests that build the
   * executor without a ControlStateService.
   */
  controlState?: ControlStateService;
}

/** Public result shape for `execute()`. */
export interface ActionResult {
  ok: boolean;
  error?: ActionErrorCode;
}

/** Hard caps for macro safety. Match (or are stricter than) the zod schema. */
const MACRO_MAX_STEPS = 20;
const MACRO_MAX_STEP_DELAY_MS = 5000;
const MACRO_MAX_TOTAL_MS = 30_000;
/** Max recursion depth = 1: top-level macros allowed, nested macros rejected. */
const MACRO_MAX_DEPTH = 1;

/** Shell-meta characters refused in `launch_app` paths. */
const SHELL_META_REGEX = /[&|;<>$`"'\n\r]/;

/**
 * Default spawn wrapper — production use. Locks the security-relevant
 * options that must never be flipped: `shell:false` (no expansion),
 * `detached:true` + `child.unref()` (parent exit doesn't kill the child),
 * `stdio:'ignore'` (no pipe handles to leak).
 *
 * Note: spawn returns a ChildProcess synchronously; the Promise resolves
 * once we've registered the unref. We do NOT await child exit — launch_app
 * is fire-and-forget by design.
 */
export function defaultSpawn(cmd: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(cmd, args.slice(), {
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: false,
      });
      child.on('error', (err) => {
        reject(err);
      });
      // Detach so the spawned process keeps running after we exit.
      child.unref();
      resolve();
    } catch (err) {
      reject(err);
    }
  });
}

export class ActionExecutor {
  constructor(private readonly deps: ActionExecutorDeps) {}

  /**
   * Execute an `ActionDescriptor`. Never throws. Every error returns a
   * fixed-enum `error` code (see `ActionErrorCode` in ActionLogger).
   *
   * @param action  the validated descriptor (callers MUST run zod parse first
   *                — we do NOT re-validate here for performance, but every
   *                field access is defensive against malformed inputs).
   * @param depth   internal recursion depth for macros. Callers should not
   *                pass this; default 0.
   */
  async execute(action: ActionDescriptor, depth = 0): Promise<ActionResult> {
    // BUG-02 / Policy A: hard gate at the entry point. When ControlSource is
    // MOUSE no binding action runs — it would clash with the FSMReducer's
    // own MOUSE gate (which now blocks every Intent except PANIC_EXIT) and
    // would let a renderer-side BindingDispatcher dispatch reach the OS
    // even though the user has clearly delegated control to the physical
    // mouse. Logged + never throws + no side effect.
    if (this.deps.controlState && this.deps.controlState.getSource() === 'MOUSE') {
      if (process.env['HANDCONTROL_LOG_LEVEL'] === 'debug') {
        // eslint-disable-next-line no-console
        console.warn(`[bug02-action] gate kind=${action.kind} → blocked`);
      }
      this.deps.logger.log({ kind: action.kind, ok: false, errorCode: 'mouse_control_active' });
      return { ok: false, error: 'mouse_control_active' };
    }
    try {
      switch (action.kind) {
        case 'click':
          return await this.runClick(action);
        case 'shortcut':
          return await this.runShortcut(action);
        case 'launch_app':
          return await this.runLaunchApp(action);
        case 'open_url':
          return await this.runOpenUrl(action);
        case 'type_text':
          return await this.runTypeText(action);
        case 'macro':
          return await this.runMacro(action, depth);
        case 'pause_toggle':
          return await this.runPauseToggle();
        case 'ptt':
          return await this.runPtt();
        case 'system':
          return await this.runSystem(action);
      }
    } catch (err) {
      // Belt-and-braces: every branch already wraps its own try/catch and
      // returns `{ok:false}`. If something escapes anyway, log and translate
      // to a generic invalid_action — never let an exception escape.
      const msg = err instanceof Error ? err.message : 'unknown';
      // eslint-disable-next-line no-console
      console.warn(`[ActionExecutor] uncaught: ${msg}`);
      this.deps.logger.log({ kind: action.kind, ok: false, errorCode: 'invalid_action' });
      return { ok: false, error: 'invalid_action' };
    }
  }

  // ---- Per-kind dispatchers --------------------------------------------

  private async runClick(action: Extract<ActionDescriptor, { kind: 'click' }>): Promise<ActionResult> {
    try {
      if (action.button === 'MIDDLE') {
        await this.deps.os.clickMiddle();
      } else {
        await this.deps.os.click(action.button);
      }
      this.deps.logger.log({ kind: 'click', ok: true, hint: action.button });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      // eslint-disable-next-line no-console
      console.warn(`[ActionExecutor] click failed: ${msg}`);
      this.deps.logger.log({ kind: 'click', ok: false, errorCode: 'click_failed' });
      this.toast('warn', 'Azione fallita: click');
      return { ok: false, error: 'click_failed' };
    }
  }

  private async runShortcut(
    action: Extract<ActionDescriptor, { kind: 'shortcut' }>,
  ): Promise<ActionResult> {
    if (!Array.isArray(action.keys) || action.keys.length === 0) {
      this.deps.logger.log({ kind: 'shortcut', ok: false, errorCode: 'shortcut_invalid' });
      return { ok: false, error: 'shortcut_invalid' };
    }
    const hint = action.keys.join('+');
    try {
      await this.deps.os.typeArbitraryShortcut(action.keys);
      this.deps.logger.log({ kind: 'shortcut', ok: true, hint });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      const code: ActionErrorCode = msg.includes('reserved')
        ? 'shortcut_reserved'
        : msg.includes('unknown') || msg.includes('empty')
        ? 'shortcut_invalid'
        : 'shortcut_failed';
      // eslint-disable-next-line no-console
      console.warn(`[ActionExecutor] shortcut '${hint}' rejected: ${code}`);
      this.deps.logger.log({ kind: 'shortcut', ok: false, errorCode: code, hint });
      this.toast('warn', 'Scorciatoia non valida');
      return { ok: false, error: code };
    }
  }

  private async runLaunchApp(
    action: Extract<ActionDescriptor, { kind: 'launch_app' }>,
  ): Promise<ActionResult> {
    const rawPath = typeof action.path === 'string' ? action.path : '';
    const args = Array.isArray(action.args) ? action.args : [];
    // 1. Defense-in-depth: reject shell-meta characters (even though
    // shell:false neutralizes them, refuse the binding outright).
    if (rawPath.length === 0 || SHELL_META_REGEX.test(rawPath)) {
      this.deps.logger.log({ kind: 'launch_app', ok: false, errorCode: 'path_invalid' });
      this.toast('error', 'Percorso applicazione non valido');
      return { ok: false, error: 'path_invalid' };
    }
    // Reject any arg containing newlines or NUL — those break argv parsing on
    // some Windows wrappers. We allow other chars (filenames-as-args may
    // legitimately contain spaces/quotes — spawn handles quoting).
    for (const a of args) {
      if (typeof a !== 'string' || /[\n\r\0]/.test(a)) {
        this.deps.logger.log({ kind: 'launch_app', ok: false, errorCode: 'path_invalid' });
        return { ok: false, error: 'path_invalid' };
      }
    }
    // 2. Reject UNC paths — easy credential-fishing surface.
    if (rawPath.startsWith('\\\\') || rawPath.startsWith('//')) {
      this.deps.logger.log({ kind: 'launch_app', ok: false, errorCode: 'path_invalid' });
      this.toast('error', 'Percorso UNC non consentito');
      return { ok: false, error: 'path_invalid' };
    }
    // 3. Existence check — fs.access F_OK. Windows X_OK semantics are not
    // meaningful (always passes for readable files); the OS decides
    // executability at spawn time.
    try {
      await fs.access(rawPath, fs.constants.F_OK);
    } catch {
      this.deps.logger.log({
        kind: 'launch_app',
        ok: false,
        errorCode: 'path_not_found',
        hint: path.basename(rawPath),
      });
      this.toast('warn', 'File non trovato');
      return { ok: false, error: 'path_not_found' };
    }
    // 4. Spawn — args passed as array (never as a single string).
    try {
      await this.deps.spawn(rawPath, args);
      this.deps.logger.log({
        kind: 'launch_app',
        ok: true,
        hint: path.basename(rawPath),
      });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      // eslint-disable-next-line no-console
      console.warn(`[ActionExecutor] spawn failed: ${msg}`);
      this.deps.logger.log({
        kind: 'launch_app',
        ok: false,
        errorCode: 'spawn_failed',
        hint: path.basename(rawPath),
      });
      this.toast('error', 'Avvio applicazione fallito');
      return { ok: false, error: 'spawn_failed' };
    }
  }

  private async runOpenUrl(
    action: Extract<ActionDescriptor, { kind: 'open_url' }>,
  ): Promise<ActionResult> {
    let url: URL;
    try {
      url = new URL(action.url);
    } catch {
      this.deps.logger.log({ kind: 'open_url', ok: false, errorCode: 'url_invalid' });
      this.toast('warn', 'URL non valido');
      return { ok: false, error: 'url_invalid' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      this.deps.logger.log({
        kind: 'open_url',
        ok: false,
        errorCode: 'url_invalid',
        hint: url.protocol,
      });
      this.toast('warn', 'Schema URL non consentito');
      return { ok: false, error: 'url_invalid' };
    }
    try {
      await this.deps.openExternal(action.url);
      this.deps.logger.log({ kind: 'open_url', ok: true, hint: url.hostname });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      // eslint-disable-next-line no-console
      console.warn(`[ActionExecutor] openExternal failed: ${msg}`);
      this.deps.logger.log({
        kind: 'open_url',
        ok: false,
        errorCode: 'open_url_failed',
        hint: url.hostname,
      });
      this.toast('warn', 'Apertura URL fallita');
      return { ok: false, error: 'open_url_failed' };
    }
  }

  private async runTypeText(
    action: Extract<ActionDescriptor, { kind: 'type_text' }>,
  ): Promise<ActionResult> {
    // PRIVACY: never log content. Only the length.
    const len = typeof action.text === 'string' ? action.text.length : 0;
    try {
      await this.deps.os.typeText(action.text);
      this.deps.logger.log({ kind: 'type_text', ok: true, hint: `len=${len}` });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      // eslint-disable-next-line no-console
      console.warn(`[ActionExecutor] typeText failed: ${msg}`);
      this.deps.logger.log({
        kind: 'type_text',
        ok: false,
        errorCode: 'type_text_failed',
        hint: `len=${len}`,
      });
      this.toast('warn', 'Digitazione testo fallita');
      return { ok: false, error: 'type_text_failed' };
    }
  }

  private async runMacro(
    action: Extract<ActionDescriptor, { kind: 'macro' }>,
    depth: number,
  ): Promise<ActionResult> {
    if (depth >= MACRO_MAX_DEPTH) {
      // A macro step that itself is a macro: we are at depth=1 attempting
      // to recurse into a sub-macro. Reject before any side-effect.
      this.deps.logger.log({ kind: 'macro', ok: false, errorCode: 'macro_too_deep' });
      this.toast('warn', 'Macro annidata non consentita');
      return { ok: false, error: 'macro_too_deep' };
    }
    if (!Array.isArray(action.steps) || action.steps.length === 0) {
      this.deps.logger.log({ kind: 'macro', ok: false, errorCode: 'invalid_action' });
      return { ok: false, error: 'invalid_action' };
    }
    if (action.steps.length > MACRO_MAX_STEPS) {
      this.deps.logger.log({ kind: 'macro', ok: false, errorCode: 'macro_too_long' });
      this.toast('warn', 'Macro troppo lunga');
      return { ok: false, error: 'macro_too_long' };
    }
    // Pre-validate per-step delay caps before running anything.
    for (const step of action.steps) {
      const d = step.delayMs ?? 0;
      if (typeof d !== 'number' || d < 0 || d > MACRO_MAX_STEP_DELAY_MS) {
        this.deps.logger.log({ kind: 'macro', ok: false, errorCode: 'macro_too_long' });
        this.toast('warn', 'Macro: ritardo per passo troppo elevato');
        return { ok: false, error: 'macro_too_long' };
      }
    }
    const startedAt = Date.now();
    for (let i = 0; i < action.steps.length; i++) {
      const step = action.steps[i]!;
      // Total-elapsed cap — checked BEFORE each step so the cap is enforced
      // even if a sub-step itself takes a long time.
      if (Date.now() - startedAt > MACRO_MAX_TOTAL_MS) {
        this.deps.logger.log({
          kind: 'macro',
          ok: false,
          errorCode: 'macro_too_long',
          hint: `step=${i}`,
        });
        this.toast('warn', 'Macro: durata massima superata');
        return { ok: false, error: 'macro_too_long' };
      }
      const result = await this.execute(step.action, depth + 1);
      if (!result.ok) {
        this.deps.logger.log({
          kind: 'macro',
          ok: false,
          errorCode: 'macro_step_failed',
          hint: `step=${i}`,
        });
        this.toast('warn', 'Macro: passo fallito');
        return { ok: false, error: 'macro_step_failed' };
      }
      const delay = step.delayMs ?? 0;
      if (delay > 0) await sleep(delay);
    }
    this.deps.logger.log({
      kind: 'macro',
      ok: true,
      hint: `n=${action.steps.length}`,
    });
    return { ok: true };
  }

  private async runPauseToggle(): Promise<ActionResult> {
    try {
      await this.deps.emitIntent('PAUSE_TOGGLE');
      this.deps.logger.log({ kind: 'pause_toggle', ok: true });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      // eslint-disable-next-line no-console
      console.warn(`[ActionExecutor] pause_toggle failed: ${msg}`);
      this.deps.logger.log({
        kind: 'pause_toggle',
        ok: false,
        errorCode: 'pause_toggle_failed',
      });
      return { ok: false, error: 'pause_toggle_failed' };
    }
  }

  /**
   * PTT-as-action emits a synthetic DICTATE_START. The matching DICTATE_STOP
   * must come from the gesture release; that pairing is BindingDispatcher's
   * job (AREA v2-7), which detects hold→release on the gesture and emits
   * DICTATE_STOP directly. ActionExecutor's responsibility ends at start.
   */
  private async runPtt(): Promise<ActionResult> {
    try {
      await this.deps.emitIntent('DICTATE_START');
      this.deps.logger.log({ kind: 'ptt', ok: true });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      // eslint-disable-next-line no-console
      console.warn(`[ActionExecutor] ptt failed: ${msg}`);
      this.deps.logger.log({ kind: 'ptt', ok: false, errorCode: 'invalid_action' });
      return { ok: false, error: 'invalid_action' };
    }
  }

  private async runSystem(
    action: Extract<ActionDescriptor, { kind: 'system' }>,
  ): Promise<ActionResult> {
    try {
      await this.deps.os.sendSystemKey(action.cmd);
      this.deps.logger.log({ kind: 'system', ok: true, hint: action.cmd });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      const code: ActionErrorCode =
        msg === 'unsupported' ? 'unsupported' : 'system_failed';
      // eslint-disable-next-line no-console
      console.warn(`[ActionExecutor] system '${action.cmd}' failed: ${code}`);
      this.deps.logger.log({
        kind: 'system',
        ok: false,
        errorCode: code,
        hint: action.cmd,
      });
      if (code === 'unsupported') {
        this.toast('info', 'Comando non supportato su questo PC');
      } else {
        this.toast('warn', 'Comando di sistema fallito');
      }
      return { ok: false, error: code };
    }
  }

  private toast(level: 'info' | 'warn' | 'error', message: string): void {
    if (this.deps.onToast) {
      try {
        this.deps.onToast({ level, message, durationMs: 2500 });
      } catch {
        // toast emitter throwing is non-fatal
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
