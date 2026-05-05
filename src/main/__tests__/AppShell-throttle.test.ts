// HandControl — AppShell.createWindow backgroundThrottling test (Blocco 2 / Bug 3).
//
// Verifies the main HUD BrowserWindow is constructed with `backgroundThrottling:
// false` AND that webContents.setBackgroundThrottling(false) is called as a
// belt-and-braces runtime guarantee. Without this, Chromium throttles
// requestAnimationFrame + setTimeout to ~1 Hz when the window is minimized,
// breaking gesture detection in background mode (per
// docs/plans/cursor-control-and-state-indicator.md AC-1).
//
// We don't bootstrap the full AppShell here — we mock `electron` and pluck
// `createWindow` out of the `__testing` export, calling it with a minimal
// bridge stub.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const {
  browserWindowSpy,
  instances,
  setBackgroundThrottlingSpy,
} = vi.hoisted(() => {
  const setBackgroundThrottlingSpy = vi.fn();
  interface FakeWindow {
    _opts: Record<string, unknown>;
    webContents: {
      setBackgroundThrottling: typeof setBackgroundThrottlingSpy;
      once: (ev: string, cb: () => void) => void;
      send: (ch: string, payload?: unknown) => void;
      openDevTools: (opts?: unknown) => void;
    };
    isMinimized: () => boolean;
    restore: () => void;
    show: () => void;
    focus: () => void;
    close: () => void;
    isDestroyed: () => boolean;
    loadURL: (url: string) => Promise<void>;
    loadFile: (p: string) => Promise<void>;
    on: (ev: string, cb: () => void) => void;
  }
  const instances: FakeWindow[] = [];
  const browserWindowSpy = vi.fn(function (this: unknown, opts: Record<string, unknown>) {
    const inst: FakeWindow = {
      _opts: opts,
      webContents: {
        setBackgroundThrottling: setBackgroundThrottlingSpy,
        once: () => undefined,
        send: () => undefined,
        openDevTools: () => undefined,
      },
      isMinimized: () => false,
      restore: () => undefined,
      show: () => undefined,
      focus: () => undefined,
      close: () => undefined,
      isDestroyed: () => false,
      loadURL: vi.fn(async () => undefined),
      loadFile: vi.fn(async () => undefined),
      on: () => undefined,
    };
    instances.push(inst);
    return inst;
  });

  return { browserWindowSpy, instances, setBackgroundThrottlingSpy };
});

vi.mock('electron', () => ({
  BrowserWindow: browserWindowSpy,
  app: {
    whenReady: vi.fn(async () => undefined),
    quit: vi.fn(),
    getPath: vi.fn(() => '/tmp'),
    setLoginItemSettings: vi.fn(),
    on: vi.fn(),
  },
  session: { defaultSession: { webRequest: { onHeadersReceived: vi.fn() } } },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
  shell: { openExternal: vi.fn() },
  screen: {
    getPrimaryDisplay: vi.fn(() => ({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    })),
    getAllDisplays: vi.fn(() => [
      {
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      },
    ]),
  },
}));

import { __testing } from '../AppShell';

beforeEach(() => {
  browserWindowSpy.mockClear();
  setBackgroundThrottlingSpy.mockClear();
  instances.length = 0;
});

describe('AppShell.createWindow — backgroundThrottling (Blocco 2 / Bug 3)', () => {
  it('passes backgroundThrottling: false in webPreferences', () => {
    // Minimal bridge stub — createWindow only invokes attachWindow + emitFsmState.
    const bridge = {
      attachWindow: vi.fn(),
      emitFsmState: vi.fn(),
    } as unknown as Parameters<typeof __testing.createWindow>[0];

    __testing.createWindow(bridge);
    expect(browserWindowSpy).toHaveBeenCalledTimes(1);
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    const wp = opts['webPreferences'] as Record<string, unknown>;
    expect(wp['backgroundThrottling']).toBe(false);
  });

  it('also calls webContents.setBackgroundThrottling(false) as belt-and-braces', () => {
    const bridge = {
      attachWindow: vi.fn(),
      emitFsmState: vi.fn(),
    } as unknown as Parameters<typeof __testing.createWindow>[0];

    __testing.createWindow(bridge);
    expect(setBackgroundThrottlingSpy).toHaveBeenCalledWith(false);
  });
});
