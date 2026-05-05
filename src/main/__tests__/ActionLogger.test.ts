/**
 * ActionLogger tests — TASK #v2.55 / #v2.56.
 *
 * Verifies:
 *   1. Append works (file is created lazily, lines are JSON-Lines).
 *   2. Rotation triggers when the log crosses 1 MB.
 *   3. No `text` / full-path / URL content can leak into the log file (privacy
 *      grep — even though that's the caller's responsibility, we sanity-check
 *      the logger never adds anything it wasn't given).
 *   4. Failure to write is swallowed (best-effort).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ActionLogger } from '../actions/ActionLogger';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'handcontrol-actionlogger-'));
});

afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

describe('ActionLogger.log', () => {
  it('writes a JSON-line entry to <userDataDir>/handcontrol-actions.log', () => {
    const logger = new ActionLogger(tmpDir);
    logger.log({ kind: 'click', ok: true, hint: 'LEFT' });
    const file = path.join(tmpDir, 'handcontrol-actions.log');
    expect(fs.existsSync(file)).toBe(true);
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.trim().split('\n');
    expect(lines.length).toBe(1);
    const parsed = JSON.parse(lines[0]!);
    expect(parsed.kind).toBe('click');
    expect(parsed.ok).toBe(true);
    expect(parsed.hint).toBe('LEFT');
    expect(typeof parsed.ts).toBe('string');
  });

  it('omits errorCode/hint fields when not provided', () => {
    const logger = new ActionLogger(tmpDir);
    logger.log({ kind: 'pause_toggle', ok: true });
    const file = path.join(tmpDir, 'handcontrol-actions.log');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').trim());
    expect(parsed.errorCode).toBeUndefined();
    expect(parsed.hint).toBeUndefined();
  });

  it('appends multiple entries one per line (JSON-Lines)', () => {
    const logger = new ActionLogger(tmpDir);
    logger.log({ kind: 'click', ok: true });
    logger.log({ kind: 'shortcut', ok: false, errorCode: 'shortcut_invalid' });
    logger.log({ kind: 'launch_app', ok: true, hint: 'notepad.exe' });
    const file = path.join(tmpDir, 'handcontrol-actions.log');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    expect(lines.length).toBe(3);
    for (const l of lines) {
      expect(() => JSON.parse(l)).not.toThrow();
    }
  });

  it('rotates at 1 MB → handcontrol-actions.log.1', () => {
    const file = path.join(tmpDir, 'handcontrol-actions.log');
    // Pre-populate the file with 1.05 MB of synthetic content so the next
    // append triggers a rotation.
    fs.writeFileSync(file, 'x'.repeat(1.05 * 1024 * 1024));
    const logger = new ActionLogger(tmpDir);
    logger.log({ kind: 'click', ok: true });
    const rotated = path.join(tmpDir, 'handcontrol-actions.log.1');
    expect(fs.existsSync(rotated)).toBe(true);
    // The fresh log file now contains only the new line.
    const fresh = fs.readFileSync(file, 'utf8').trim();
    expect(fresh.split('\n').length).toBe(1);
    const parsed = JSON.parse(fresh);
    expect(parsed.kind).toBe('click');
  });

  it('PRIVACY: never writes any field besides ts/kind/ok/errorCode/hint', () => {
    const logger = new ActionLogger(tmpDir);
    logger.log({ kind: 'launch_app', ok: true, hint: 'notepad.exe' });
    const file = path.join(tmpDir, 'handcontrol-actions.log');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').trim());
    const keys = Object.keys(parsed).sort();
    // Allow ts, kind, ok, hint (errorCode optional). Any other field is a leak.
    for (const k of keys) {
      expect(['ts', 'kind', 'ok', 'errorCode', 'hint']).toContain(k);
    }
  });

  it('swallows write errors (best-effort)', () => {
    // Construct a logger pointing at a directory that will fail to be
    // created (use a known-bad path on Windows). The log call must not
    // throw.
    const logger = new ActionLogger('Z:\\invalid\\path\\that\\does\\not\\exist');
    expect(() => logger.log({ kind: 'click', ok: true })).not.toThrow();
  });
});
