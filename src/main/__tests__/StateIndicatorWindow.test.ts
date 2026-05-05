// HandControl — StateIndicatorWindow unit tests (Blocco 6).
//
// Mirrors the GhostOverlayWindow test pattern: hoisted electron mock so
// `BrowserWindow` constructor calls + setIgnoreMouseEvents + send are
// observable. Verifies:
//   - constructor + open() builds a BrowserWindow with the canonical options
//     for a click-through transparent overlay.
//   - open() calls setIgnoreMouseEvents(true, { forward: true }) — Blocco 6 AC.
//   - open() promotes alwaysOnTop to 'screen-saver' and disables backgroundThrottling.
//   - sentinel x=y=-1 → top-right of primary display computed from workArea.
//   - out-of-screen (x,y) → falls back to top-right.
//   - setState() sends 'indicator:state' to webContents.
//   - close() / dispose() destroy the window; isOpen() reflects state.

import { describe, it, expect, beforeEach, vi } from 'vitest';

// --- Hoisted electron mock ------------------------------------------------
const {
  browserWindowSpy,
  instances,
  screenMock,
  sendSpy,
  setIgnoreMouseEventsSpy,
  setAlwaysOnTopSpy,
  setSizeSpy,
  setPositionSpy,
} = vi.hoisted(() => {
  const sendSpy = vi.fn();
  const setIgnoreMouseEventsSpy = vi.fn();
  const setAlwaysOnTopSpy = vi.fn();
  const setSizeSpy = vi.fn();
  const setPositionSpy = vi.fn();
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
    setBounds: (b: { x: number; y: number; width: number; height: number }) => void;
    setSize: typeof setSizeSpy;
    setPosition: typeof setPositionSpy;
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
      setBounds(b) { inst.bounds = b; },
      setSize: setSizeSpy,
      setPosition: setPositionSpy,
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
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      bounds:   { x: 0, y: 0, width: 1920, height: 1080 },
    })),
    getAllDisplays: vi.fn(() => [
      {
        workArea: { x: 0, y: 0, width: 1920, height: 1080 },
        bounds:   { x: 0, y: 0, width: 1920, height: 1080 },
      },
    ]),
  };

  return {
    browserWindowSpy,
    instances,
    screenMock,
    sendSpy,
    setIgnoreMouseEventsSpy,
    setAlwaysOnTopSpy,
    setSizeSpy,
    setPositionSpy,
  };
});

vi.mock('electron', () => ({
  BrowserWindow: browserWindowSpy,
  screen: screenMock,
}));

// Import AFTER vi.mock so StateIndicatorWindow resolves the mocked electron.
import { StateIndicatorWindow, __testing as indicatorInternals } from '../indicator/StateIndicatorWindow';
import type { StateIndicatorWindowConfig } from '../indicator/StateIndicatorWindow';
import { IPC_INDICATOR_CHANNELS } from '@shared/ipc-channels';

beforeEach(() => {
  browserWindowSpy.mockClear();
  setIgnoreMouseEventsSpy.mockClear();
  setAlwaysOnTopSpy.mockClear();
  setSizeSpy.mockClear();
  setPositionSpy.mockClear();
  sendSpy.mockClear();
  instances.length = 0;
});

function makeConfig(overrides: Partial<StateIndicatorWindowConfig> = {}): StateIndicatorWindowConfig {
  return {
    enabled: true,
    x: -1,
    y: -1,
    ...overrides,
  };
}

describe('StateIndicatorWindow.open', () => {
  it('constructs BrowserWindow with hardened transparent click-through options', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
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
    expect(wp['webSecurity']).toBe(true);
  });

  it('calls setIgnoreMouseEvents(true, { forward: true }) for click-through behavior', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    expect(setIgnoreMouseEventsSpy).toHaveBeenCalledWith(true, { forward: true });
  });

  it('promotes alwaysOnTop to screen-saver level', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    expect(setAlwaysOnTopSpy).toHaveBeenCalledWith(true, 'screen-saver');
  });

  it('disables Chromium backgroundThrottling (cursor-control plan AC-1, Bug 3)', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    const wp = opts['webPreferences'] as Record<string, unknown>;
    expect(wp['backgroundThrottling']).toBe(false);
    const setSpy = instances[0]!.webContents.setBackgroundThrottling as unknown as { mock: { calls: unknown[][] } };
    expect(setSpy.mock.calls).toEqual([[false]]);
  });

  it('uses top-right of primary display when (x,y) sentinel is -1,-1', () => {
    const ind = new StateIndicatorWindow(makeConfig({ x: -1, y: -1 }));
    ind.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    // workArea 1920×1080, w=140 h=44, margin 20 → x = 1920-140-20=1760, y = 0+20=20
    expect(opts['x']).toBe(1760);
    expect(opts['y']).toBe(20);
    expect(opts['width']).toBe(140);
    expect(opts['height']).toBe(44);
  });

  it('clamps to top-right when persisted (x,y) lands off any display', () => {
    const ind = new StateIndicatorWindow(makeConfig({ x: 5000, y: 5000 }));
    ind.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    expect(opts['x']).toBe(1760);
    expect(opts['y']).toBe(20);
  });

  it('honors explicit on-screen (x,y) when persisted geometry is valid', () => {
    const ind = new StateIndicatorWindow(makeConfig({ x: 100, y: 50 }));
    ind.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    expect(opts['x']).toBe(100);
    expect(opts['y']).toBe(50);
  });

  it('isOpen() returns true after open and false after close', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    expect(ind.isOpen()).toBe(false);
    ind.open();
    expect(ind.isOpen()).toBe(true);
    ind.close();
    expect(ind.isOpen()).toBe(false);
  });

  it('open() is idempotent — second call does not create a second BrowserWindow', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    ind.open();
    expect(browserWindowSpy).toHaveBeenCalledTimes(1);
  });
});

describe('StateIndicatorWindow.setState', () => {
  it('sends indicator:state with the new state to webContents when open', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    sendSpy.mockClear();
    ind.setState('Mouse Control');
    expect(sendSpy).toHaveBeenCalledWith(IPC_INDICATOR_CHANNELS.STATE_TO_INDICATOR, 'Mouse Control');
  });

  it('caches the state and replays it on dom-ready after open', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    // First call setState while closed — must not throw, must not send.
    ind.setState('Dictating');
    expect(sendSpy).not.toHaveBeenCalled();
    ind.open();
    // Trigger dom-ready handler manually (the mock captures it).
    const inst = instances[0]!;
    expect(inst.domReadyHandlers.length).toBeGreaterThan(0);
    inst.domReadyHandlers.forEach((cb) => cb());
    expect(sendSpy).toHaveBeenCalledWith(IPC_INDICATOR_CHANNELS.STATE_TO_INDICATOR, 'Dictating');
  });

  it('all four IndicatorState values flow through setState', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    sendSpy.mockClear();
    ind.setState('Hand Control');
    ind.setState('Mouse Control');
    ind.setState('Paused');
    ind.setState('Dictating');
    expect(sendSpy.mock.calls.map((c) => c[1])).toEqual([
      'Hand Control', 'Mouse Control', 'Paused', 'Dictating',
    ]);
  });
});

describe('StateIndicatorWindow.close / dispose', () => {
  it('close destroys the BrowserWindow', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    expect(ind.isOpen()).toBe(true);
    ind.close();
    expect(instances[0]!.destroyed).toBe(true);
    expect(ind.isOpen()).toBe(false);
  });

  it('close is idempotent', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    ind.close();
    expect(() => ind.close()).not.toThrow();
    expect(ind.isOpen()).toBe(false);
  });

  it('dispose closes the window', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    ind.dispose();
    expect(ind.isOpen()).toBe(false);
  });
});

describe('StateIndicatorWindow.setState — Paused amplification (minimize-control-fix AC-4)', () => {
  it('AC-4.1 — setState("Paused") resizes the window to 280×80', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    setSizeSpy.mockClear();
    setPositionSpy.mockClear();
    ind.setState('Paused');
    expect(setSizeSpy).toHaveBeenCalledWith(280, 80);
    // Also reposition to top-right with the new size: 1920-280-20=1620, y=20.
    expect(setPositionSpy).toHaveBeenCalledWith(1620, 20);
  });

  it('AC-4.1 — setState back to non-Paused resizes back to 140×44', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    ind.setState('Paused');
    setSizeSpy.mockClear();
    setPositionSpy.mockClear();
    ind.setState('Hand Control');
    expect(setSizeSpy).toHaveBeenCalledWith(140, 44);
    expect(setPositionSpy).toHaveBeenCalledWith(1760, 20);
  });

  it('AC-4.1 — repeated setState("Paused") does not re-resize (idempotent)', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.open();
    ind.setState('Paused');
    setSizeSpy.mockClear();
    ind.setState('Paused');
    expect(setSizeSpy).not.toHaveBeenCalled();
  });

  it('does not resize when window is closed (state cached for next open)', () => {
    const ind = new StateIndicatorWindow(makeConfig());
    ind.setState('Paused');
    expect(setSizeSpy).not.toHaveBeenCalled();
  });
});

describe('StateIndicatorWindow internals', () => {
  it('computeTopRight subtracts width + 20px margin from primary workArea right edge', () => {
    const r = indicatorInternals.computeTopRight(140, 44);
    expect(r).toEqual({ x: 1760, y: 20 });
  });

  it('isOnAnyDisplay returns true for an on-screen rect and false for off-screen', () => {
    expect(indicatorInternals.isOnAnyDisplay(0, 0, 140, 44)).toBe(true);
    expect(indicatorInternals.isOnAnyDisplay(5000, 5000, 140, 44)).toBe(false);
  });
});
