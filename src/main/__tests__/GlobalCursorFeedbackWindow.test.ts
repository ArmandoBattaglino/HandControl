// HandControl — GlobalCursorFeedbackWindow unit tests (TASK #v2.36).
//
// Verifies the main-process surface of GlobalCursorFeedbackWindow:
//   - constructor + open() builds a BrowserWindow with the canonical hardened
//     options for a fullscreen click-through transparent overlay (frame:false,
//     transparent:true, alwaysOnTop:true, skipTaskbar:true, focusable:false,
//     resizable:false, movable:false, hasShadow:false).
//   - open() calls setIgnoreMouseEvents(true, { forward: true }) — the
//     load-bearing click-through invariant (TASK #v2.36 AC).
//   - open() bounds cover the primary display.
//   - setConfig() forwards the config via 'cursor-feedback:config'.
//   - pushCursorAt() sends 'cursor-feedback:cursor-at' with {xPx,yPx}.
//   - pushAction() sends 'cursor-feedback:action-fired' with {kind,xPx,yPx}.
//   - close()/dispose() destroy the window; isOpen() reflects state.
//   - PRIVACY: only the three documented channels are ever sent.
//
// We mock `electron` so the test runs in pure node — no real BrowserWindow.

import { describe, it, expect, beforeEach, vi } from 'vitest';

// --- Hoisted electron mock ------------------------------------------------
const {
  browserWindowSpy,
  instances,
  screenMock,
  sendSpy,
  setIgnoreMouseEventsSpy,
  setAlwaysOnTopSpy,
} = vi.hoisted(() => {
  const sendSpy = vi.fn();
  const setIgnoreMouseEventsSpy = vi.fn();
  const setAlwaysOnTopSpy = vi.fn();
  interface FakeWindow {
    _opts: Record<string, unknown>;
    destroyed: boolean;
    bounds: { x: number; y: number; width: number; height: number };
    shown: boolean;
    domReadyHandlers: Array<() => void>;
    webContents: {
      send: typeof sendSpy;
      once: (ev: string, cb: () => void) => void;
      setBackgroundThrottling: (v: boolean) => void;
    };
    setIgnoreMouseEvents: typeof setIgnoreMouseEventsSpy;
    setAlwaysOnTop: typeof setAlwaysOnTopSpy;
    loadURL: (url: string) => Promise<void>;
    loadFile: (p: string) => Promise<void>;
    isDestroyed: () => boolean;
    show: () => void;
    close: () => void;
  }
  const instances: FakeWindow[] = [];
  const browserWindowSpy = vi.fn(function (this: unknown, opts: Record<string, unknown>) {
    const inst: FakeWindow = {
      _opts: opts,
      destroyed: false,
      bounds: {
        x: typeof opts['x'] === 'number' ? (opts['x'] as number) : 0,
        y: typeof opts['y'] === 'number' ? (opts['y'] as number) : 0,
        width: (opts['width'] as number) ?? 0,
        height: (opts['height'] as number) ?? 0,
      },
      shown: false,
      domReadyHandlers: [],
      webContents: {
        send: sendSpy,
        once: (ev: string, cb: () => void) => {
          if (ev === 'dom-ready') inst.domReadyHandlers.push(cb);
        },
        setBackgroundThrottling: vi.fn(),
      },
      setIgnoreMouseEvents: setIgnoreMouseEventsSpy,
      setAlwaysOnTop: setAlwaysOnTopSpy,
      loadURL: vi.fn(async () => undefined),
      loadFile: vi.fn(async () => undefined),
      isDestroyed: () => inst.destroyed,
      show() { inst.shown = true; },
      close() { inst.destroyed = true; },
    };
    instances.push(inst);
    return inst;
  });

  const screenMock = {
    getPrimaryDisplay: vi.fn(() => ({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    })),
  };

  return {
    browserWindowSpy,
    instances,
    screenMock,
    sendSpy,
    setIgnoreMouseEventsSpy,
    setAlwaysOnTopSpy,
  };
});

vi.mock('electron', () => ({
  BrowserWindow: browserWindowSpy,
  screen: screenMock,
}));

// Import AFTER vi.mock so the module resolves the mocked electron.
import { GlobalCursorFeedbackWindow } from '../feedback/GlobalCursorFeedbackWindow';
import type { CursorFeedbackConfig } from '@shared/settings-v2';
import { IPC_FEEDBACK_CHANNELS } from '@shared/ipc-channels';

beforeEach(() => {
  browserWindowSpy.mockClear();
  setIgnoreMouseEventsSpy.mockClear();
  setAlwaysOnTopSpy.mockClear();
  sendSpy.mockClear();
  instances.length = 0;
});

function makeConfig(overrides: Partial<CursorFeedbackConfig> = {}): CursorFeedbackConfig {
  return {
    enabled: true,
    ring: true,
    trail: false,
    aura: false,
    ripple: true,
    flash: false,
    sound: true,
    colors: {
      LEFT: '#00E5FF',
      RIGHT: '#FF2EC4',
      DRAG: '#FFB020',
      COPY: '#3CFF8E',
      PASTE: '#B85CFF',
    },
    ...overrides,
  };
}

describe('GlobalCursorFeedbackWindow.open', () => {
  it('constructs BrowserWindow with hardened transparent click-through options', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    expect(browserWindowSpy).toHaveBeenCalledTimes(1);
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    expect(opts['frame']).toBe(false);
    expect(opts['transparent']).toBe(true);
    expect(opts['alwaysOnTop']).toBe(true);
    expect(opts['skipTaskbar']).toBe(true);
    expect(opts['resizable']).toBe(false);
    expect(opts['movable']).toBe(false);
    expect(opts['focusable']).toBe(false);
    expect(opts['hasShadow']).toBe(false);
    const wp = opts['webPreferences'] as Record<string, unknown>;
    expect(wp['contextIsolation']).toBe(true);
    expect(wp['sandbox']).toBe(true);
    expect(wp['nodeIntegration']).toBe(false);
  });

  it('calls setIgnoreMouseEvents(true, { forward: true }) for click-through behavior', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    expect(setIgnoreMouseEventsSpy).toHaveBeenCalledWith(true, { forward: true });
  });

  it('disables Chromium backgroundThrottling (cursor-control plan AC-1, Bug 3)', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    const wp = opts['webPreferences'] as Record<string, unknown>;
    expect(wp['backgroundThrottling']).toBe(false);
    const setSpy = instances[0]!.webContents.setBackgroundThrottling as unknown as { mock: { calls: unknown[][] } };
    expect(setSpy.mock.calls).toEqual([[false]]);
  });

  it('pins window above task switcher via setAlwaysOnTop("screen-saver")', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    expect(setAlwaysOnTopSpy).toHaveBeenCalledWith(true, 'screen-saver');
  });

  it('window bounds cover the primary display', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    expect(opts['x']).toBe(0);
    expect(opts['y']).toBe(0);
    expect(opts['width']).toBe(1920);
    expect(opts['height']).toBe(1080);
  });

  it('isOpen() returns true after open and false after close', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    expect(fb.isOpen()).toBe(false);
    fb.open();
    expect(fb.isOpen()).toBe(true);
    fb.close();
    expect(fb.isOpen()).toBe(false);
  });

  it('sends initial config on dom-ready', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig({ flash: true }));
    fb.open();
    sendSpy.mockClear();
    // Trigger dom-ready handlers captured by the fake.
    instances[0]!.domReadyHandlers.forEach((cb) => cb());
    expect(sendSpy).toHaveBeenCalledWith(
      IPC_FEEDBACK_CHANNELS.CONFIG_TO_FEEDBACK,
      expect.objectContaining({
        enabled: true,
        flash: true,
        colors: expect.objectContaining({ LEFT: '#00E5FF' }),
      }),
    );
  });
});

describe('GlobalCursorFeedbackWindow.setConfig', () => {
  it('sends cursor-feedback:config to webContents on update', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    sendSpy.mockClear();
    fb.setConfig(makeConfig({
      ring: false,
      trail: true,
      colors: {
        LEFT: '#111111',
        RIGHT: '#222222',
        DRAG: '#333333',
        COPY: '#444444',
        PASTE: '#555555',
      },
    }));
    expect(sendSpy).toHaveBeenCalledWith(
      IPC_FEEDBACK_CHANNELS.CONFIG_TO_FEEDBACK,
      expect.objectContaining({
        ring: false,
        trail: true,
        colors: expect.objectContaining({ LEFT: '#111111', PASTE: '#555555' }),
      }),
    );
  });

  it('idempotent — identical setConfig does not call webContents.send a second time (ghost-lag fix)', () => {
    const cfg = makeConfig();
    const fb = new GlobalCursorFeedbackWindow(cfg);
    fb.open();
    sendSpy.mockClear();
    fb.setConfig(makeConfig());
    fb.setConfig(makeConfig());
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('non-idempotent — setConfig with a flipped boolean DOES emit (ghost-lag fix)', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig({ aura: false }));
    fb.open();
    sendSpy.mockClear();
    fb.setConfig(makeConfig({ aura: false }));   // identical → no send
    fb.setConfig(makeConfig({ aura: true }));    // changed → 1 send
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it('stores new config silently when window is closed (applied on next open dom-ready)', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.setConfig(makeConfig({ aura: true }));
    expect(browserWindowSpy).not.toHaveBeenCalled();
    fb.open();
    instances[0]!.domReadyHandlers.forEach((cb) => cb());
    const sentConfigs = sendSpy.mock.calls.filter(
      (c) => c[0] === IPC_FEEDBACK_CHANNELS.CONFIG_TO_FEEDBACK,
    );
    expect(sentConfigs.length).toBeGreaterThanOrEqual(1);
    const lastCfg = sentConfigs[sentConfigs.length - 1]![1] as { aura: boolean };
    expect(lastCfg.aura).toBe(true);
  });
});

describe('GlobalCursorFeedbackWindow.pushCursorAt / pushAction', () => {
  it('pushCursorAt sends cursor-feedback:cursor-at with xPx + yPx', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    sendSpy.mockClear();
    fb.pushCursorAt(123, 456);
    expect(sendSpy).toHaveBeenCalledWith(
      IPC_FEEDBACK_CHANNELS.CURSOR_AT,
      { xPx: 123, yPx: 456 },
    );
  });

  it('pushCursorAt is a no-op when window is not open', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.pushCursorAt(10, 20);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('pushAction sends cursor-feedback:action-fired with kind + xPx + yPx', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    sendSpy.mockClear();
    fb.pushAction('LEFT', 100, 200);
    fb.pushAction('PASTE', 300, 400);
    expect(sendSpy).toHaveBeenNthCalledWith(
      1,
      IPC_FEEDBACK_CHANNELS.ACTION_FIRED,
      { kind: 'LEFT', xPx: 100, yPx: 200 },
    );
    expect(sendSpy).toHaveBeenNthCalledWith(
      2,
      IPC_FEEDBACK_CHANNELS.ACTION_FIRED,
      { kind: 'PASTE', xPx: 300, yPx: 400 },
    );
  });
});

describe('GlobalCursorFeedbackWindow.close / dispose', () => {
  it('close destroys the BrowserWindow', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    expect(fb.isOpen()).toBe(true);
    fb.close();
    expect(instances[0]!.destroyed).toBe(true);
    expect(fb.isOpen()).toBe(false);
  });

  it('close is idempotent', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    fb.close();
    expect(() => fb.close()).not.toThrow();
    expect(fb.isOpen()).toBe(false);
  });

  it('dispose closes the window', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    fb.dispose();
    expect(fb.isOpen()).toBe(false);
  });
});

describe('GlobalCursorFeedbackWindow privacy invariant (DEC-016 / MUST-S-04)', () => {
  it('only sends the three documented feedback channels — never any reverse-channel reaches the renderer', () => {
    const fb = new GlobalCursorFeedbackWindow(makeConfig());
    fb.open();
    instances[0]!.domReadyHandlers.forEach((cb) => cb());
    fb.setConfig(makeConfig());
    fb.pushCursorAt(10, 20);
    fb.pushAction('COPY', 30, 40);

    const allowed = new Set<string>([
      IPC_FEEDBACK_CHANNELS.CURSOR_AT,
      IPC_FEEDBACK_CHANNELS.ACTION_FIRED,
      IPC_FEEDBACK_CHANNELS.CONFIG_TO_FEEDBACK,
    ]);
    for (const call of sendSpy.mock.calls) {
      const ch = call[0] as string;
      expect(allowed.has(ch)).toBe(true);
    }
    // No payload may contain transcript-like field names.
    const SENSITIVE = /transcript|text|content|pcm|audio|samples/i;
    for (const call of sendSpy.mock.calls) {
      const payload = call[1] as Record<string, unknown> | undefined;
      if (!payload || typeof payload !== 'object') continue;
      for (const k of Object.keys(payload)) {
        expect(SENSITIVE.test(k)).toBe(false);
      }
    }
  });
});
