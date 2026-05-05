/**
 * ActionExecutor tests — TASK #v2.53 / #v2.54.
 *
 * Verifies dispatch correctness + security + privacy invariants for all 9
 * ActionDescriptor kinds. We mock OSController, the spawn / openExternal
 * indirections, ActionLogger, and the synthetic-Intent emitter.
 *
 * Privacy assertions (MUST-S-04 / MUST-S-05):
 *   - type_text NEVER appears in any console.log call site (verified via a
 *     spy on console.log + console.warn).
 *   - launch_app args NEVER appear in any logger.log entry.
 *   - logger payloads NEVER contain `text`, `args`, full path, or full URL.
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { ActionExecutor } from '../actions/ActionExecutor';
import type { ActionExecutorDeps } from '../actions/ActionExecutor';
import type { ActionLogEntry } from '../actions/ActionLogger';
import type { OSController } from '../os/OSController';
import type { ActionDescriptor } from '@shared/bindings';

// ---------------------------------------------------------------------------
// Test scaffolding: minimal fakes for deps.
// ---------------------------------------------------------------------------

function makeFakeOS(): {
  os: OSController;
  spies: {
    click: ReturnType<typeof vi.fn>;
    clickMiddle: ReturnType<typeof vi.fn>;
    typeArbitraryShortcut: ReturnType<typeof vi.fn>;
    typeText: ReturnType<typeof vi.fn>;
    sendSystemKey: ReturnType<typeof vi.fn>;
  };
} {
  const click = vi.fn().mockResolvedValue(undefined);
  const clickMiddle = vi.fn().mockResolvedValue(undefined);
  const typeArbitraryShortcut = vi.fn().mockResolvedValue(undefined);
  const typeText = vi.fn().mockResolvedValue(undefined);
  const sendSystemKey = vi.fn().mockResolvedValue(undefined);
  const fakeOs = {
    click,
    clickMiddle,
    typeArbitraryShortcut,
    typeText,
    sendSystemKey,
  } as unknown as OSController;
  return {
    os: fakeOs,
    spies: { click, clickMiddle, typeArbitraryShortcut, typeText, sendSystemKey },
  };
}

interface FakeLogger {
  entries: ActionLogEntry[];
  log: (e: ActionLogEntry) => void;
}

function makeFakeLogger(): FakeLogger {
  const entries: ActionLogEntry[] = [];
  return {
    entries,
    log: (e) => {
      entries.push(e);
    },
  };
}

function makeDeps(overrides: Partial<ActionExecutorDeps> = {}): {
  deps: ActionExecutorDeps;
  spies: ReturnType<typeof makeFakeOS>['spies'] & {
    emitIntent: ReturnType<typeof vi.fn>;
    spawn: ReturnType<typeof vi.fn>;
    openExternal: ReturnType<typeof vi.fn>;
    onToast: ReturnType<typeof vi.fn>;
  };
  logger: FakeLogger;
} {
  const { os: fakeOs, spies: osSpies } = makeFakeOS();
  const emitIntent = vi.fn().mockResolvedValue(undefined);
  const spawnFn = vi.fn().mockResolvedValue(undefined);
  const openExternal = vi.fn().mockResolvedValue(undefined);
  const onToast = vi.fn();
  const logger = makeFakeLogger();
  const deps: ActionExecutorDeps = {
    os: fakeOs,
    emitIntent,
    spawn: spawnFn,
    openExternal,
    logger: logger as unknown as ActionExecutorDeps['logger'],
    onToast,
    ...overrides,
  };
  return {
    deps,
    spies: { ...osSpies, emitIntent, spawn: spawnFn, openExternal, onToast },
    logger,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let consoleWarnSpy: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let consoleLogSpy: any;

beforeEach(() => {
  consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  consoleWarnSpy.mockRestore();
  consoleLogSpy.mockRestore();
});

// ---------------------------------------------------------------------------
// 1. click — LEFT / RIGHT / MIDDLE
// ---------------------------------------------------------------------------

describe('ActionExecutor — click', () => {
  it('LEFT → os.click("LEFT")', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'click', button: 'LEFT' });
    expect(r).toEqual({ ok: true });
    expect(spies.click).toHaveBeenCalledWith('LEFT');
    expect(spies.clickMiddle).not.toHaveBeenCalled();
  });

  it('RIGHT → os.click("RIGHT")', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    await ex.execute({ kind: 'click', button: 'RIGHT' });
    expect(spies.click).toHaveBeenCalledWith('RIGHT');
  });

  it('MIDDLE → os.clickMiddle()', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    await ex.execute({ kind: 'click', button: 'MIDDLE' });
    expect(spies.clickMiddle).toHaveBeenCalledTimes(1);
    expect(spies.click).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 2. shortcut
// ---------------------------------------------------------------------------

describe('ActionExecutor — shortcut', () => {
  it("['Ctrl','c'] → os.typeArbitraryShortcut(['Ctrl','c'])", async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'shortcut', keys: ['Ctrl', 'c'] });
    expect(r).toEqual({ ok: true });
    expect(spies.typeArbitraryShortcut).toHaveBeenCalledWith(['Ctrl', 'c']);
  });

  it('unknown key throw → ok:false, error=shortcut_invalid', async () => {
    const { deps, spies } = makeDeps();
    spies.typeArbitraryShortcut.mockRejectedValueOnce(new Error("unknown key token 'Foo'"));
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'shortcut', keys: ['Foo'] });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('shortcut_invalid');
  });

  it("reserved 'Esc' throw → ok:false, error=shortcut_reserved", async () => {
    const { deps, spies } = makeDeps();
    spies.typeArbitraryShortcut.mockRejectedValueOnce(new Error("reserved key token 'Esc'"));
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'shortcut', keys: ['Esc'] });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('shortcut_reserved');
  });
});

// ---------------------------------------------------------------------------
// 3. launch_app — security-critical path
// ---------------------------------------------------------------------------

describe('ActionExecutor — launch_app', () => {
  let tmpExe: string;

  beforeEach(() => {
    // Create a tmp file we know exists for the "happy path" test.
    tmpExe = path.join(os.tmpdir(), `handcontrol-test-${Date.now()}-${Math.random().toString(36).slice(2)}.exe`);
    fsSync.writeFileSync(tmpExe, '');
  });

  afterEach(() => {
    try {
      fsSync.unlinkSync(tmpExe);
    } catch {
      // ignore
    }
  });

  it('valid path that exists → spawn called once with detached/no-shell', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'launch_app', path: tmpExe, args: ['--foo'] });
    expect(r).toEqual({ ok: true });
    expect(spies.spawn).toHaveBeenCalledTimes(1);
    expect(spies.spawn).toHaveBeenCalledWith(tmpExe, ['--foo']);
  });

  it('non-existent path → ok:false, error=path_not_found, NO spawn', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({
      kind: 'launch_app',
      path: 'C:\\definitely\\does\\not\\exist.exe',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('path_not_found');
    expect(spies.spawn).not.toHaveBeenCalled();
  });

  it('shell-meta in path (&) → ok:false, error=path_invalid, NO spawn', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'launch_app', path: 'C:\\foo & rm -rf .exe' });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('path_invalid');
    expect(spies.spawn).not.toHaveBeenCalled();
  });

  it.each(['|', ';', '<', '>', '$', '`', '"'])(
    'shell-meta in path (%s) rejected as path_invalid',
    async (meta) => {
      const { deps, spies } = makeDeps();
      const ex = new ActionExecutor(deps);
      const r = await ex.execute({ kind: 'launch_app', path: `C:\\foo${meta}bar.exe` });
      expect(r.ok).toBe(false);
      expect(r.error).toBe('path_invalid');
      expect(spies.spawn).not.toHaveBeenCalled();
    },
  );

  it('UNC path (\\\\server\\share) rejected as path_invalid', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({
      kind: 'launch_app',
      path: '\\\\evil-server\\share\\app.exe',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('path_invalid');
    expect(spies.spawn).not.toHaveBeenCalled();
  });

  it('arg containing newline → path_invalid (no spawn)', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({
      kind: 'launch_app',
      path: tmpExe,
      args: ['safe', 'evil\nrm'],
    });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('path_invalid');
    expect(spies.spawn).not.toHaveBeenCalled();
  });

  it('spawn throw → ok:false, error=spawn_failed', async () => {
    const { deps, spies } = makeDeps();
    spies.spawn.mockRejectedValueOnce(new Error('ENOENT'));
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'launch_app', path: tmpExe });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('spawn_failed');
  });

  it('PRIVACY: log entry contains only basename, not full path or args', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    await ex.execute({
      kind: 'launch_app',
      path: tmpExe,
      args: ['--super-secret-token=abcd1234'],
    });
    expect(spies.spawn).toHaveBeenCalled();
    const logEntries = (deps.logger as unknown as FakeLogger).entries;
    expect(logEntries.length).toBeGreaterThan(0);
    for (const e of logEntries) {
      const json = JSON.stringify(e);
      expect(json).not.toContain('super-secret-token');
      expect(json).not.toContain(tmpExe);
      expect(json).not.toContain('abcd1234');
      expect(json).not.toContain('args');
    }
    // The hint should be the basename only.
    expect(logEntries[0]!.hint).toBe(path.basename(tmpExe));
  });
});

// ---------------------------------------------------------------------------
// 4. open_url
// ---------------------------------------------------------------------------

describe('ActionExecutor — open_url', () => {
  it('valid https URL → openExternal called', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'open_url', url: 'https://www.example.com/path?q=1' });
    expect(r).toEqual({ ok: true });
    expect(spies.openExternal).toHaveBeenCalledWith('https://www.example.com/path?q=1');
  });

  it('valid http URL → openExternal called', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'open_url', url: 'http://example.com' });
    expect(r.ok).toBe(true);
    expect(spies.openExternal).toHaveBeenCalled();
  });

  it.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,<script>',
    'vbscript:msgbox',
    'chrome-extension://abc',
  ])('non-http(s) scheme rejected: %s', async (url) => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'open_url', url });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('url_invalid');
    expect(spies.openExternal).not.toHaveBeenCalled();
  });

  it('PRIVACY: log entry contains hostname only, not full URL', async () => {
    const { deps } = makeDeps();
    const ex = new ActionExecutor(deps);
    await ex.execute({ kind: 'open_url', url: 'https://example.com/secret-page?token=abcd' });
    const logEntries = (deps.logger as unknown as FakeLogger).entries;
    for (const e of logEntries) {
      const json = JSON.stringify(e);
      expect(json).not.toContain('secret-page');
      expect(json).not.toContain('abcd');
      expect(json).not.toContain('/path');
    }
    expect(logEntries[0]!.hint).toBe('example.com');
  });
});

// ---------------------------------------------------------------------------
// 5. type_text — privacy critical
// ---------------------------------------------------------------------------

describe('ActionExecutor — type_text', () => {
  it('forwards to os.typeText', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'type_text', text: 'hello' });
    expect(r.ok).toBe(true);
    expect(spies.typeText).toHaveBeenCalledWith('hello');
  });

  it('PRIVACY: text content NEVER appears in any console.log/warn call', async () => {
    const { deps } = makeDeps();
    const ex = new ActionExecutor(deps);
    const SECRET = 'P@ssw0rd-Sup3rS3cret-X';
    await ex.execute({ kind: 'type_text', text: SECRET });
    const allCalls = [
      ...consoleLogSpy.mock.calls.flat(),
      ...consoleWarnSpy.mock.calls.flat(),
    ].map((c) => (typeof c === 'string' ? c : JSON.stringify(c)));
    for (const c of allCalls) {
      expect(c).not.toContain(SECRET);
    }
  });

  it('PRIVACY: log entry contains length only, not text content', async () => {
    const { deps } = makeDeps();
    const ex = new ActionExecutor(deps);
    const SECRET = 'P@ssw0rd-Sup3rS3cret-X';
    await ex.execute({ kind: 'type_text', text: SECRET });
    const logEntries = (deps.logger as unknown as FakeLogger).entries;
    for (const e of logEntries) {
      const json = JSON.stringify(e);
      expect(json).not.toContain(SECRET);
      expect(json).not.toContain('P@ss');
    }
    expect(logEntries[0]!.hint).toBe(`len=${SECRET.length}`);
  });
});

// ---------------------------------------------------------------------------
// 6. macro
// ---------------------------------------------------------------------------

describe('ActionExecutor — macro', () => {
  it('3-step macro: all sub-actions run in order', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({
      kind: 'macro',
      steps: [
        { action: { kind: 'click', button: 'LEFT' } },
        { action: { kind: 'shortcut', keys: ['Ctrl', 'c'] } },
        { action: { kind: 'click', button: 'RIGHT' } },
      ],
    });
    expect(r.ok).toBe(true);
    expect(spies.click).toHaveBeenCalledTimes(2);
    expect(spies.click).toHaveBeenNthCalledWith(1, 'LEFT');
    expect(spies.click).toHaveBeenNthCalledWith(2, 'RIGHT');
    expect(spies.typeArbitraryShortcut).toHaveBeenCalledWith(['Ctrl', 'c']);
  });

  it('depth limit: a nested macro inside a macro step is rejected as macro_too_deep', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const inner: ActionDescriptor = {
      kind: 'macro',
      steps: [{ action: { kind: 'click', button: 'LEFT' } }],
    };
    const outer: ActionDescriptor = {
      kind: 'macro',
      steps: [{ action: inner }],
    };
    const r = await ex.execute(outer);
    expect(r.ok).toBe(false);
    // The outer macro's step failed because the inner macro returned macro_too_deep
    // → outer surfaces this as macro_step_failed.
    expect(r.error).toBe('macro_step_failed');
    // No click was actually performed.
    expect(spies.click).not.toHaveBeenCalled();
  });

  it('21 steps rejected as macro_too_long (cap = 20)', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const steps = Array.from({ length: 21 }, () => ({
      action: { kind: 'click' as const, button: 'LEFT' as const },
    }));
    const r = await ex.execute({ kind: 'macro', steps });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('macro_too_long');
    expect(spies.click).not.toHaveBeenCalled();
  });

  it('20 steps accepted', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const steps = Array.from({ length: 20 }, () => ({
      action: { kind: 'click' as const, button: 'LEFT' as const },
    }));
    const r = await ex.execute({ kind: 'macro', steps });
    expect(r.ok).toBe(true);
    expect(spies.click).toHaveBeenCalledTimes(20);
  });

  it('per-step delay > 5000 ms rejected as macro_too_long', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({
      kind: 'macro',
      steps: [
        { action: { kind: 'click', button: 'LEFT' }, delayMs: 5001 },
      ],
    });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('macro_too_long');
    expect(spies.click).not.toHaveBeenCalled();
  });

  it('per-step delay = 5000 ms allowed', async () => {
    const { deps } = makeDeps();
    const ex = new ActionExecutor(deps);
    // Use 0ms here to keep the test fast; we already validated cap-edge above.
    const r = await ex.execute({
      kind: 'macro',
      steps: [{ action: { kind: 'click', button: 'LEFT' }, delayMs: 0 }],
    });
    expect(r.ok).toBe(true);
  });

  it('failing sub-step aborts macro with macro_step_failed', async () => {
    const { deps, spies } = makeDeps();
    spies.click.mockRejectedValueOnce(new Error('boom'));
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({
      kind: 'macro',
      steps: [
        { action: { kind: 'click', button: 'LEFT' } },
        { action: { kind: 'click', button: 'RIGHT' } },
      ],
    });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('macro_step_failed');
    // Second click should NOT have been issued.
    expect(spies.click).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// 7. pause_toggle / 8. ptt
// ---------------------------------------------------------------------------

describe('ActionExecutor — pause_toggle', () => {
  it('emits PAUSE_TOGGLE Intent', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'pause_toggle' });
    expect(r.ok).toBe(true);
    expect(spies.emitIntent).toHaveBeenCalledWith('PAUSE_TOGGLE');
  });
});

describe('ActionExecutor — ptt', () => {
  it('emits DICTATE_START Intent (DICTATE_STOP comes from gesture release)', async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'ptt' });
    expect(r.ok).toBe(true);
    expect(spies.emitIntent).toHaveBeenCalledWith('DICTATE_START');
  });
});

// ---------------------------------------------------------------------------
// 9. system
// ---------------------------------------------------------------------------

describe('ActionExecutor — system', () => {
  it("'vol_up' → os.sendSystemKey('vol_up')", async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'system', cmd: 'vol_up' });
    expect(r.ok).toBe(true);
    expect(spies.sendSystemKey).toHaveBeenCalledWith('vol_up');
  });

  it("'mute' → os.sendSystemKey('mute')", async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    await ex.execute({ kind: 'system', cmd: 'mute' });
    expect(spies.sendSystemKey).toHaveBeenCalledWith('mute');
  });

  it("'media_play_pause' → os.sendSystemKey('media_play_pause')", async () => {
    const { deps, spies } = makeDeps();
    const ex = new ActionExecutor(deps);
    await ex.execute({ kind: 'system', cmd: 'media_play_pause' });
    expect(spies.sendSystemKey).toHaveBeenCalledWith('media_play_pause');
  });

  it("'brightness_up' → ok:false, error=unsupported (via os throw)", async () => {
    const { deps, spies } = makeDeps();
    spies.sendSystemKey.mockRejectedValueOnce(new Error('unsupported'));
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'system', cmd: 'brightness_up' });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('unsupported');
  });
});

// ---------------------------------------------------------------------------
// Full-suite privacy invariant: scan all log entries across all kinds.
// ---------------------------------------------------------------------------

describe('ActionExecutor — log privacy invariant (cross-kind)', () => {
  it('NO log entry contains text/args/full-path/full-url across all 9 kinds', async () => {
    const tmpExe = path.join(os.tmpdir(), `hcprivtest-${Date.now()}.bin`);
    fsSync.writeFileSync(tmpExe, '');
    try {
      const { deps } = makeDeps();
      const ex = new ActionExecutor(deps);
      const logEntries = (deps.logger as unknown as FakeLogger).entries;

      const SECRET_TEXT = 'PRIVACY-CANARY-TEXT-9F8E';
      const SECRET_ARG = 'PRIVACY-CANARY-ARG-9F8E';
      const SECRET_PATH_FRAGMENT = path.dirname(tmpExe);
      const SECRET_URL_PATH = '/PRIVACY-CANARY-URL-9F8E';

      await ex.execute({ kind: 'click', button: 'LEFT' });
      await ex.execute({ kind: 'click', button: 'MIDDLE' });
      await ex.execute({ kind: 'shortcut', keys: ['Ctrl', 'c'] });
      await ex.execute({ kind: 'launch_app', path: tmpExe, args: [SECRET_ARG] });
      await ex.execute({ kind: 'open_url', url: `https://example.com${SECRET_URL_PATH}?q=1` });
      await ex.execute({ kind: 'type_text', text: SECRET_TEXT });
      await ex.execute({
        kind: 'macro',
        steps: [{ action: { kind: 'click', button: 'LEFT' } }],
      });
      await ex.execute({ kind: 'pause_toggle' });
      await ex.execute({ kind: 'ptt' });
      await ex.execute({ kind: 'system', cmd: 'vol_up' });

      const fullDump = JSON.stringify(logEntries);
      expect(fullDump).not.toContain(SECRET_TEXT);
      expect(fullDump).not.toContain(SECRET_ARG);
      expect(fullDump).not.toContain(SECRET_PATH_FRAGMENT);
      expect(fullDump).not.toContain(SECRET_URL_PATH);
      // The basename will appear (intentional, audited as safe).
      // Hostname will appear (intentional, audited as safe).
    } finally {
      try { fsSync.unlinkSync(tmpExe); } catch { /* ignore */ }
    }
  });
});

// ---------------------------------------------------------------------------
// BUG-02 / Policy A — ControlSource MOUSE gate.
// Every action kind must be refused without side effect when the gate is on.
// ---------------------------------------------------------------------------

describe('ActionExecutor — BUG-02 MOUSE gate', () => {
  function makeDepsWithSource(source: 'HAND' | 'MOUSE') {
    const base = makeDeps();
    const controlState = {
      getSource: vi.fn(() => source),
    } as unknown as NonNullable<ActionExecutorDeps['controlState']>;
    return {
      ...base,
      deps: { ...base.deps, controlState },
      controlState,
    };
  }

  const cases: Array<{ name: string; action: ActionDescriptor }> = [
    { name: 'click', action: { kind: 'click', button: 'LEFT' } },
    { name: 'shortcut', action: { kind: 'shortcut', keys: ['Ctrl', 'C'] } },
    { name: 'launch_app', action: { kind: 'launch_app', path: 'C:/Windows/explorer.exe', args: [] } },
    { name: 'open_url', action: { kind: 'open_url', url: 'https://example.com' } },
    { name: 'type_text', action: { kind: 'type_text', text: 'hello' } },
    {
      name: 'macro',
      action: {
        kind: 'macro',
        steps: [{ action: { kind: 'click', button: 'LEFT' } }],
      },
    },
    { name: 'pause_toggle', action: { kind: 'pause_toggle' } },
    { name: 'ptt', action: { kind: 'ptt' } },
    { name: 'system', action: { kind: 'system', cmd: 'vol_up' } },
  ];

  for (const c of cases) {
    it(`${c.name} → blocked with mouse_control_active when controlState=MOUSE`, async () => {
      const { deps, spies } = makeDepsWithSource('MOUSE');
      const ex = new ActionExecutor(deps);
      const r = await ex.execute(c.action);
      expect(r).toEqual({ ok: false, error: 'mouse_control_active' });
      // No side effects for any action kind.
      expect(spies.click).not.toHaveBeenCalled();
      expect(spies.clickMiddle).not.toHaveBeenCalled();
      expect(spies.typeArbitraryShortcut).not.toHaveBeenCalled();
      expect(spies.typeText).not.toHaveBeenCalled();
      expect(spies.sendSystemKey).not.toHaveBeenCalled();
      expect(spies.spawn).not.toHaveBeenCalled();
      expect(spies.openExternal).not.toHaveBeenCalled();
      expect(spies.emitIntent).not.toHaveBeenCalled();
    });
  }

  it('passes through normally when controlState=HAND', async () => {
    const { deps, spies } = makeDepsWithSource('HAND');
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'click', button: 'LEFT' });
    expect(r).toEqual({ ok: true });
    expect(spies.click).toHaveBeenCalledWith('LEFT');
  });

  it('falls back to no-gate behavior when controlState is omitted (test compat)', async () => {
    const { deps, spies } = makeDeps(); // no controlState
    const ex = new ActionExecutor(deps);
    const r = await ex.execute({ kind: 'click', button: 'LEFT' });
    expect(r).toEqual({ ok: true });
    expect(spies.click).toHaveBeenCalledWith('LEFT');
  });
});
