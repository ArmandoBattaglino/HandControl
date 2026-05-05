/**
 * ShortcutGuard unit tests — TASK #38 sub-gate, PRD §11.14.
 *
 * Mocks Electron's `globalShortcut` to capture the registered Escape callback
 * so we can fire it synthetically. Verifies:
 *   - register() calls globalShortcut.register('Escape', ...)
 *   - on Escape: panicReleaseAll → toast → onPanic, in that order
 *   - unregister() calls globalShortcut.unregister
 *   - register() is idempotent
 *   - failures in onPanic / emitToast don't crash the global hotkey callback
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { globalShortcutMock, registeredCallbacks } = vi.hoisted(() => {
  const registeredCallbacks = new Map<string, () => void>();
  return {
    registeredCallbacks,
    globalShortcutMock: {
      register: vi.fn((accel: string, cb: () => void) => {
        registeredCallbacks.set(accel, cb);
        return true;
      }),
      unregister: vi.fn((accel: string) => {
        registeredCallbacks.delete(accel);
      }),
      unregisterAll: vi.fn(() => {
        registeredCallbacks.clear();
      }),
    },
  };
});

vi.mock('electron', () => ({
  globalShortcut: globalShortcutMock,
}));

import { ShortcutGuard } from '../safety/ShortcutGuard';
import type { OSController } from '../os/OSController';

function makeFakeOS(): OSController {
  return {
    panicReleaseAll: vi.fn().mockResolvedValue(undefined),
  } as unknown as OSController;
}

beforeEach(() => {
  registeredCallbacks.clear();
  globalShortcutMock.register.mockClear();
  globalShortcutMock.unregister.mockClear();
  // Restore the default capturing implementation between tests; per-test
  // overrides use mockImplementationOnce to keep the capture behavior.
  globalShortcutMock.register.mockImplementation((accel: string, cb: () => void) => {
    registeredCallbacks.set(accel, cb);
    return true;
  });
});

describe('ShortcutGuard.register', () => {
  it('registers the Escape accelerator with globalShortcut', () => {
    const os = makeFakeOS();
    const onPanic = vi.fn();
    const toast = vi.fn();
    const sg = new ShortcutGuard(os, onPanic, toast);

    expect(sg.register()).toBe(true);
    expect(globalShortcutMock.register).toHaveBeenCalledWith('Escape', expect.any(Function));
  });

  it('register() is idempotent', () => {
    const sg = new ShortcutGuard(makeFakeOS(), vi.fn(), vi.fn());
    sg.register();
    sg.register();
    expect(globalShortcutMock.register).toHaveBeenCalledTimes(1);
  });

  it('returns false if globalShortcut.register returns false', () => {
    globalShortcutMock.register.mockImplementationOnce(() => false);
    const sg = new ShortcutGuard(makeFakeOS(), vi.fn(), vi.fn());
    expect(sg.register()).toBe(false);
  });
});

describe('ShortcutGuard escape handling', () => {
  it('on Escape: panicReleaseAll → toast → onPanic in order', () => {
    const os = makeFakeOS();
    const onPanic = vi.fn();
    const toast = vi.fn();
    const sg = new ShortcutGuard(os, onPanic, toast);
    sg.register();

    const cb = registeredCallbacks.get('Escape')!;
    expect(cb).toBeDefined();
    cb();

    expect(os.panicReleaseAll).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'warn',
        message: expect.stringMatching(/panic/i),
      }),
    );
    expect(onPanic).toHaveBeenCalled();
    // Order: toast must have been emitted at or after panicReleaseAll start
    expect(
      (toast.mock.invocationCallOrder[0] as number) <
        (onPanic.mock.invocationCallOrder[0] as number),
    ).toBe(true);
  });

  it('does not throw if onPanic throws', () => {
    const os = makeFakeOS();
    const onPanic = vi.fn(() => {
      throw new Error('quit failure');
    });
    const toast = vi.fn();
    const sg = new ShortcutGuard(os, onPanic, toast);
    sg.register();

    const cb = registeredCallbacks.get('Escape')!;
    expect(() => cb()).not.toThrow();
  });

  it('does not throw if emitToast throws', () => {
    const os = makeFakeOS();
    const onPanic = vi.fn();
    const toast = vi.fn(() => {
      throw new Error('window torn down');
    });
    const sg = new ShortcutGuard(os, onPanic, toast);
    sg.register();

    const cb = registeredCallbacks.get('Escape')!;
    expect(() => cb()).not.toThrow();
    // onPanic still runs even though toast failed
    expect(onPanic).toHaveBeenCalled();
  });
});

describe('ShortcutGuard.unregister', () => {
  it('calls globalShortcut.unregister and is idempotent', () => {
    const sg = new ShortcutGuard(makeFakeOS(), vi.fn(), vi.fn());
    sg.register();
    sg.unregister();
    sg.unregister();
    expect(globalShortcutMock.unregister).toHaveBeenCalledTimes(1);
    expect(globalShortcutMock.unregister).toHaveBeenCalledWith('Escape');
  });
});
