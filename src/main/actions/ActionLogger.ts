/**
 * ActionLogger — TASK #v2.55. Append-only JSON-Lines log for Action engine
 * dispatch outcomes. One line per action:
 *   { ts: ISO, kind, ok, errorCode?, hint? }
 *
 * Privacy invariants (MUST-S-04 / MUST-S-05 / DEC-016):
 *   - NEVER log `text` content for `type_text` (could be a password).
 *   - NEVER log full `path` for `launch_app` (basename only via the `hint`
 *     field — callers MUST extract the basename before passing it in).
 *   - NEVER log `url` content for `open_url` (hostname only via `hint`).
 *   - NEVER log `args[*]` for `launch_app`.
 * The logger trusts callers to honour these — ActionExecutor is the single
 * caller in the codebase and is audited.
 *
 * Storage: `<app.getPath('userData')>/handcontrol-actions.log`. Rotates at
 * 1 MB → `.log.1` (single rotation, older replaced — we never grow beyond
 * 2 MB on disk). Lazy directory creation on first append. All file IO is
 * fire-and-forget so the action dispatch path never blocks on logging.
 *
 * The logger is purely informational — failure to write a log line MUST NOT
 * cause the action to fail. Errors during write are swallowed and reported
 * via `console.warn` once per session (we don't spam warnings on every
 * subsequent failure).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

/** Fixed enum of error codes produced by ActionExecutor. */
export type ActionErrorCode =
  | 'invalid_action'
  | 'path_not_found'
  | 'path_invalid'
  | 'url_invalid'
  | 'shortcut_invalid'
  | 'shortcut_reserved'
  | 'macro_too_long'
  | 'macro_step_failed'
  | 'macro_too_deep'
  | 'unsupported'
  | 'spawn_failed'
  | 'ptt_requires_hold'
  | 'open_url_failed'
  | 'click_failed'
  | 'shortcut_failed'
  | 'system_failed'
  | 'type_text_failed'
  | 'pause_toggle_failed'
  // BUG-02 / Policy A: surfaced when the executor is gated because
  // ControlSource === 'MOUSE'. The action did NOT run.
  | 'mouse_control_active';

/** Discriminator union of ActionDescriptor.kind. Kept loose — bindings.ts owns the canon. */
type ActionKind =
  | 'click'
  | 'shortcut'
  | 'launch_app'
  | 'open_url'
  | 'type_text'
  | 'macro'
  | 'pause_toggle'
  | 'ptt'
  | 'system';

export interface ActionLogEntry {
  /** Action kind (the discriminator). */
  kind: ActionKind;
  /** Did the action succeed? */
  ok: boolean;
  /** Optional error code from the fixed enum. Set iff ok=false. */
  errorCode?: ActionErrorCode;
  /**
   * Optional privacy-safe hint:
   *   - launch_app: basename of the executable (NEVER full path).
   *   - open_url: hostname (NEVER full URL).
   *   - shortcut: chord name (e.g. 'Ctrl+C').
   *   - type_text: text length as a string ('len=12').
   *   - system: cmd name (e.g. 'vol_up').
   * Callers (ActionExecutor) are audited to honour the privacy contract.
   */
  hint?: string;
}

const MAX_LOG_BYTES = 1 * 1024 * 1024; // 1 MB

export class ActionLogger {
  private logPath: string;
  private rotatedPath: string;
  private warned = false;
  private dirEnsured = false;

  /**
   * @param userDataDir directory containing the log file. In production,
   *   `app.getPath('userData')`. In tests, a tmp dir.
   */
  constructor(userDataDir: string) {
    this.logPath = path.join(userDataDir, 'handcontrol-actions.log');
    this.rotatedPath = path.join(userDataDir, 'handcontrol-actions.log.1');
  }

  /**
   * Append a single JSON-line entry to the log file. Best-effort — all errors
   * are swallowed so the action dispatch path never throws via the logger.
   *
   * Rotation check: synchronous `statSync` on every append would be wasteful
   * but logs are rare (one per dispatched action — typical workload <10/s).
   * We keep this synchronous to preserve ordering without an internal queue.
   */
  log(entry: ActionLogEntry): void {
    try {
      this.ensureDir();
      this.maybeRotate();
      const line = JSON.stringify({
        ts: new Date().toISOString(),
        kind: entry.kind,
        ok: entry.ok,
        ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
        ...(entry.hint ? { hint: entry.hint } : {}),
      });
      fs.appendFileSync(this.logPath, line + '\n', { encoding: 'utf8' });
    } catch (err) {
      if (!this.warned) {
        this.warned = true;
        const msg = err instanceof Error ? err.message : 'unknown';
        // eslint-disable-next-line no-console
        console.warn(`[ActionLogger] write failed (further warnings suppressed): ${msg}`);
      }
    }
  }

  private ensureDir(): void {
    if (this.dirEnsured) return;
    fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
    this.dirEnsured = true;
  }

  private maybeRotate(): void {
    let size = 0;
    try {
      size = fs.statSync(this.logPath).size;
    } catch {
      // file doesn't exist yet — first append, no rotation needed
      return;
    }
    if (size < MAX_LOG_BYTES) return;
    try {
      // Replace previous rotation slot (single rotation only — we never grow
      // beyond 2 MB on disk).
      try {
        fs.unlinkSync(this.rotatedPath);
      } catch {
        // .log.1 may not exist on first rotation — fine.
      }
      fs.renameSync(this.logPath, this.rotatedPath);
    } catch (err) {
      if (!this.warned) {
        this.warned = true;
        const msg = err instanceof Error ? err.message : 'unknown';
        // eslint-disable-next-line no-console
        console.warn(`[ActionLogger] rotate failed: ${msg}`);
      }
    }
  }
}
