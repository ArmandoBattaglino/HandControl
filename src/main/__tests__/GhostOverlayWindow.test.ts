// HandControl — GhostOverlayWindow unit tests (TASK #v2.24).
//
// Verifies the main-process surface of GhostOverlayWindow:
//   - constructor + open() builds a BrowserWindow with the canonical options
//     for a click-through transparent overlay (frame:false, transparent:true,
//     alwaysOnTop:true, skipTaskbar:true, focusable:false, ...)
//   - open() calls setIgnoreMouseEvents(true, { forward: true }) — the
//     critical click-through invariant (TASK #v2.23 AC).
//   - setConfig() updates bounds + opacity + sends 'ghost:config' to webContents.
//   - pushFrame() / pushState() forward to webContents.send.
//   - close()/dispose() destroy the window; isOpen() reflects state.
//   - sentinel x=y=-1 → bottom-right of primary display computed from workArea.
//   - out-of-screen (x,y) → falls back to bottom-right.
//
// We mock `electron` so the test runs in pure node — no real BrowserWindow.

import { describe, it, expect, beforeEach, vi } from 'vitest';

// --- Hoisted electron mock ------------------------------------------------
const { browserWindowSpy, instances, screenMock, sendSpy, setIgnoreMouseEventsSpy } =
  vi.hoisted(() => {
    const sendSpy = vi.fn();
    const setIgnoreMouseEventsSpy = vi.fn();
    interface FakeWindow {
      _opts: Record<string, unknown>;
      destroyed: boolean;
      bounds: { x: number; y: number; width: number; height: number };
      opacity: number;
      shown: boolean;
      domReadyHandlers: Array<() => void>;
      webContents: {
        send: typeof sendSpy;
        once: (ev: string, cb: () => void) => void;
        setBackgroundThrottling: (v: boolean) => void;
      };
      setIgnoreMouseEvents: typeof setIgnoreMouseEventsSpy;
      setOpacity: (v: number) => void;
      setBounds: (b: { x: number; y: number; width: number; height: number }) => void;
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
        opacity: 1,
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
        setOpacity(v: number) { inst.opacity = v; },
        setBounds(b) { inst.bounds = b; },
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

    return { browserWindowSpy, instances, screenMock, sendSpy, setIgnoreMouseEventsSpy };
  });

vi.mock('electron', () => ({
  BrowserWindow: browserWindowSpy,
  screen: screenMock,
}));

// Import AFTER vi.mock so GhostOverlayWindow resolves the mocked electron.
import { GhostOverlayWindow, __testing as ghostInternals } from '../ghost/GhostOverlayWindow';
import type { GhostOverlayConfig } from '@shared/settings-v2';
import { IPC_GHOST_CHANNELS } from '@shared/ipc-channels';

beforeEach(() => {
  browserWindowSpy.mockClear();
  setIgnoreMouseEventsSpy.mockClear();
  sendSpy.mockClear();
  instances.length = 0;
});

function makeConfig(overrides: Partial<GhostOverlayConfig> = {}): GhostOverlayConfig {
  return {
    enabled: true,
    x: -1,
    y: -1,
    w: 200,
    h: 120,
    opacity: 0.85,
    showCamera: true,
    showSkeleton: true,
    showStateLabel: true,
    ...overrides,
  };
}

describe('GhostOverlayWindow.open', () => {
  it('constructs BrowserWindow with hardened transparent click-through options', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.open();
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
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.open();
    expect(setIgnoreMouseEventsSpy).toHaveBeenCalledWith(true, { forward: true });
  });

  it('disables Chromium backgroundThrottling (cursor-control plan AC-1, Bug 3)', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    const wp = opts['webPreferences'] as Record<string, unknown>;
    expect(wp['backgroundThrottling']).toBe(false);
    // Belt-and-braces runtime call.
    const setSpy = instances[0]!.webContents.setBackgroundThrottling as unknown as { mock: { calls: unknown[][] } };
    expect(setSpy.mock.calls).toEqual([[false]]);
  });

  it('uses bottom-right of primary display when (x,y) sentinel is -1,-1', () => {
    const ghost = new GhostOverlayWindow(makeConfig({ x: -1, y: -1, w: 200, h: 120 }));
    ghost.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    // workArea 1920×1080, margin 20 → x = 1920-200-20=1700, y = 1080-120-20=940
    expect(opts['x']).toBe(1700);
    expect(opts['y']).toBe(940);
  });

  it('clamps to bottom-right when persisted (x,y) lands off any display', () => {
    const ghost = new GhostOverlayWindow(makeConfig({ x: 5000, y: 5000, w: 200, h: 120 }));
    ghost.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    expect(opts['x']).toBe(1700);
    expect(opts['y']).toBe(940);
  });

  it('honors explicit on-screen (x,y) when persisted geometry is valid', () => {
    const ghost = new GhostOverlayWindow(makeConfig({ x: 100, y: 100, w: 200, h: 120 }));
    ghost.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    expect(opts['x']).toBe(100);
    expect(opts['y']).toBe(100);
  });

  it('isOpen() returns true after open and false after close', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    expect(ghost.isOpen()).toBe(false);
    ghost.open();
    expect(ghost.isOpen()).toBe(true);
    ghost.close();
    expect(ghost.isOpen()).toBe(false);
  });
});

describe('GhostOverlayWindow.setConfig', () => {
  it('updates bounds + opacity + sends ghost:config to webContents', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.open();
    sendSpy.mockClear();
    ghost.setConfig(makeConfig({
      w: 300,
      h: 180,
      x: 50,
      y: 50,
      opacity: 0.5,
      showCamera: false,
      showSkeleton: true,
      showStateLabel: false,
    }));
    const inst = instances[0]!;
    expect(inst.bounds).toEqual({ x: 50, y: 50, width: 300, height: 180 });
    expect(inst.opacity).toBeCloseTo(0.5, 3);
    expect(sendSpy).toHaveBeenCalledWith(
      IPC_GHOST_CHANNELS.CONFIG_TO_GHOST,
      expect.objectContaining({
        showCamera: false,
        showSkeleton: true,
        showStateLabel: false,
        opacity: 0.5,
      }),
    );
  });

  it('idempotent — identical setConfig does not call setBounds or webContents.send a second time (ghost-lag fix)', () => {
    const ghost = new GhostOverlayWindow(makeConfig({ x: 100, y: 100, w: 200, h: 120 }));
    ghost.open();
    const inst = instances[0]!;
    const setBoundsSpy = vi.spyOn(inst, 'setBounds');
    sendSpy.mockClear();
    const cfg = makeConfig({ x: 100, y: 100, w: 200, h: 120, opacity: 0.85 });
    ghost.setConfig(cfg);
    ghost.setConfig(cfg);
    expect(setBoundsSpy).not.toHaveBeenCalled();
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('non-idempotent — setConfig with a changed field DOES call setBounds + send (ghost-lag fix)', () => {
    const ghost = new GhostOverlayWindow(makeConfig({ x: 100, y: 100, w: 200, h: 120 }));
    ghost.open();
    const inst = instances[0]!;
    const setBoundsSpy = vi.spyOn(inst, 'setBounds');
    sendSpy.mockClear();
    const c1 = makeConfig({ x: 100, y: 100, w: 200, h: 120 });
    ghost.setConfig(c1);
    const c2 = makeConfig({ x: 110, y: 100, w: 200, h: 120 }); // x shifted
    ghost.setConfig(c2);
    expect(setBoundsSpy).toHaveBeenCalledTimes(1); // only the c2 call
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it('stores new config silently when window is closed (applied on next open)', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.setConfig(makeConfig({ w: 400, h: 240, x: 10, y: 20 }));
    expect(browserWindowSpy).not.toHaveBeenCalled(); // no early creation
    ghost.open();
    const opts = browserWindowSpy.mock.calls[0]![0] as Record<string, unknown>;
    expect(opts['width']).toBe(400);
    expect(opts['height']).toBe(240);
    expect(opts['x']).toBe(10);
    expect(opts['y']).toBe(20);
  });
});

describe('GhostOverlayWindow.pushFrame / pushState', () => {
  it('pushFrame sends ghost:frame to webContents when open', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.open();
    sendSpy.mockClear();
    const lm = [[[0.1, 0.2], [0.3, 0.4]]];
    ghost.pushFrame(lm);
    expect(sendSpy).toHaveBeenCalledWith(IPC_GHOST_CHANNELS.FRAME_FORWARD_TO_GHOST, lm);
  });

  it('pushFrame is a no-op when window is not open', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.pushFrame([[[0, 0]]]);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('pushState sends ghost:state to webContents when open', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.open();
    sendSpy.mockClear();
    ghost.pushState('CURSOR');
    expect(sendSpy).toHaveBeenCalledWith(IPC_GHOST_CHANNELS.STATE_TO_GHOST, 'CURSOR');
  });
});

describe('GhostOverlayWindow.close / dispose', () => {
  it('close destroys the BrowserWindow', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.open();
    expect(ghost.isOpen()).toBe(true);
    ghost.close();
    expect(instances[0]!.destroyed).toBe(true);
    expect(ghost.isOpen()).toBe(false);
  });

  it('close is idempotent', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.open();
    ghost.close();
    expect(() => ghost.close()).not.toThrow();
    expect(ghost.isOpen()).toBe(false);
  });

  it('dispose closes the window', () => {
    const ghost = new GhostOverlayWindow(makeConfig());
    ghost.open();
    ghost.dispose();
    expect(ghost.isOpen()).toBe(false);
  });
});

describe('GhostOverlayWindow internals', () => {
  it('computeBottomRight subtracts size + 20px margin from primary workArea', () => {
    const r = ghostInternals.computeBottomRight(200, 120);
    expect(r).toEqual({ x: 1700, y: 940 });
  });

  it('isOnAnyDisplay returns true for an on-screen rect and false for off-screen', () => {
    expect(ghostInternals.isOnAnyDisplay(0, 0, 200, 120)).toBe(true);
    expect(ghostInternals.isOnAnyDisplay(5000, 5000, 200, 120)).toBe(false);
  });
});
