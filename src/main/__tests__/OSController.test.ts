/**
 * OSController unit tests — TASK #32 sub-gate, PRD §11.10.
 *
 * Verifies the 4 load-bearing behaviors:
 *   - moveCursor maps [0,1] → screen pixels using cached screen.width/height.
 *   - sendShortcut('alt+tab') calls keyboard.type(LeftAlt, Tab) ATOMICALLY.
 *   - panicReleaseAll calls keyboard.releaseKey for ALL 8 modifier keys.
 *   - pasteWithClipboardRestore reads → writes → Ctrl+V → restores.
 *
 * We mock `@nut-tree-fork/nut-js` entirely so no native binding loads at
 * test time. The mocks capture call sequences for assertion.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mocks } = vi.hoisted(() => {
  const setPosition = vi.fn().mockResolvedValue(undefined);
  const click = vi.fn().mockResolvedValue(undefined);
  const pressButton = vi.fn().mockResolvedValue(undefined);
  const releaseButton = vi.fn().mockResolvedValue(undefined);
  const type = vi.fn().mockResolvedValue(undefined);
  const pressKey = vi.fn().mockResolvedValue(undefined);
  const releaseKey = vi.fn().mockResolvedValue(undefined);
  const screenWidth = vi.fn().mockResolvedValue(1920);
  const screenHeight = vi.fn().mockResolvedValue(1080);
  const getContent = vi.fn().mockResolvedValue('OLD_CLIP');
  const setContent = vi.fn().mockResolvedValue(undefined);

  return {
    mocks: {
      setPosition,
      click,
      pressButton,
      releaseButton,
      type,
      pressKey,
      releaseKey,
      screenWidth,
      screenHeight,
      getContent,
      setContent,
    },
  };
});

vi.mock('@nut-tree-fork/nut-js', () => {
  // Mirror the Key + Button enums we use. Values just need to be unique.
  const Key = {
    Tab: 50,
    LeftShift: 87,
    C: 90,
    V: 91,
    RightShift: 98,
    LeftControl: 104,
    LeftSuper: 105,
    LeftAlt: 108,
    RightControl: 110,
    RightSuper: 111,
    RightAlt: 113,
  } as const;
  const Button = { LEFT: 0, MIDDLE: 1, RIGHT: 2 } as const;

  class Point {
    constructor(public x: number, public y: number) {}
  }

  return {
    Key,
    Button,
    Point,
    mouse: {
      config: { mouseSpeed: 0 },
      setPosition: mocks.setPosition,
      click: mocks.click,
      pressButton: mocks.pressButton,
      releaseButton: mocks.releaseButton,
    },
    keyboard: {
      config: { autoDelayMs: 0 },
      type: mocks.type,
      pressKey: mocks.pressKey,
      releaseKey: mocks.releaseKey,
    },
    screen: {
      width: mocks.screenWidth,
      height: mocks.screenHeight,
    },
    clipboard: {
      getContent: mocks.getContent,
      setContent: mocks.setContent,
    },
  };
});

import { OSController } from '../os/OSController';

beforeEach(() => {
  Object.values(mocks).forEach((fn) => fn.mockClear());
  mocks.screenWidth.mockResolvedValue(1920);
  mocks.screenHeight.mockResolvedValue(1080);
  mocks.getContent.mockResolvedValue('OLD_CLIP');
});

describe('OSController.moveCursor', () => {
  it('maps [0,1] to screen pixels using cached width/height', async () => {
    const os = new OSController();
    await os.moveCursor(0.5, 0.5);
    expect(mocks.setPosition).toHaveBeenCalledTimes(1);
    const arg = mocks.setPosition.mock.calls[0]![0] as { x: number; y: number };
    // 0.5 * (1920-1) ≈ 959.5 → rounded 960; 0.5 * (1080-1) ≈ 539.5 → 540
    expect(arg.x).toBe(960);
    expect(arg.y).toBe(540);
  });

  it('clamps inputs out of [0,1]', async () => {
    const os = new OSController();
    await os.moveCursor(-0.5, 1.5);
    const arg = mocks.setPosition.mock.calls[0]![0] as { x: number; y: number };
    expect(arg.x).toBe(0);
    expect(arg.y).toBe(1079);
  });

  it('caches screen size after first call', async () => {
    const os = new OSController();
    await os.moveCursor(0.1, 0.1);
    await os.moveCursor(0.9, 0.9);
    expect(mocks.screenWidth).toHaveBeenCalledTimes(1);
    expect(mocks.screenHeight).toHaveBeenCalledTimes(1);
  });
});

describe('OSController.click', () => {
  it('forwards LEFT and RIGHT to nut-js mouse.click', async () => {
    const os = new OSController();
    await os.click('LEFT');
    await os.click('RIGHT');
    expect(mocks.click).toHaveBeenCalledTimes(2);
    expect(mocks.click).toHaveBeenNthCalledWith(1, 0); // Button.LEFT
    expect(mocks.click).toHaveBeenNthCalledWith(2, 2); // Button.RIGHT
  });
});

describe('OSController.dragStart / dragEnd', () => {
  it('press + move on start; release on end; held state tracked', async () => {
    const os = new OSController();
    await os.dragStart(0.5, 0.5);
    expect(mocks.pressButton).toHaveBeenCalledWith(0); // LEFT
    expect(os.getHeldMouseButton()).toBe('LEFT');

    await os.dragEnd(0.6, 0.6);
    expect(mocks.releaseButton).toHaveBeenCalledWith(0);
    expect(os.getHeldMouseButton()).toBeNull();
  });
});

describe('OSController.sendShortcut', () => {
  it('alt+tab: keyboard.type(LeftAlt, Tab) atomically (ONE call)', async () => {
    const os = new OSController();
    await os.sendShortcut('alt+tab');
    expect(mocks.type).toHaveBeenCalledTimes(1);
    expect(mocks.type).toHaveBeenCalledWith(108, 50); // LeftAlt, Tab
  });

  it('alt+shift+tab: 3-key chord (LeftAlt, LeftShift, Tab)', async () => {
    const os = new OSController();
    await os.sendShortcut('alt+shift+tab');
    expect(mocks.type).toHaveBeenCalledTimes(1);
    expect(mocks.type).toHaveBeenCalledWith(108, 87, 50);
  });

  it('ctrl+c: LeftControl + C', async () => {
    const os = new OSController();
    await os.sendShortcut('ctrl+c');
    expect(mocks.type).toHaveBeenCalledWith(104, 90);
  });

  it('ctrl+v: LeftControl + V', async () => {
    const os = new OSController();
    await os.sendShortcut('ctrl+v');
    expect(mocks.type).toHaveBeenCalledWith(104, 91);
  });

  it('ctrl+tab: LeftControl + Tab', async () => {
    const os = new OSController();
    await os.sendShortcut('ctrl+tab');
    expect(mocks.type).toHaveBeenCalledWith(104, 50);
  });

  it('NEVER calls pressKey/releaseKey for shortcuts (atomicity guarantee)', async () => {
    const os = new OSController();
    await os.sendShortcut('alt+tab');
    await os.sendShortcut('ctrl+c');
    await os.sendShortcut('alt+shift+tab');
    expect(mocks.pressKey).not.toHaveBeenCalled();
    expect(mocks.releaseKey).not.toHaveBeenCalled();
  });
});

describe('OSController.panicReleaseAll', () => {
  it('calls keyboard.releaseKey for each of the 8 modifier keys', async () => {
    const os = new OSController();
    await os.panicReleaseAll();
    expect(mocks.releaseKey).toHaveBeenCalledTimes(8);
    // Spot-check that all 8 expected modifier values were issued.
    const calledWith = mocks.releaseKey.mock.calls.map((c) => c[0]);
    const expected = [108, 113, 104, 110, 87, 98, 105, 111]; // LAlt, RAlt, LCtrl, RCtrl, LShift, RShift, LSuper, RSuper
    for (const k of expected) {
      expect(calledWith).toContain(k);
    }
  });

  it('swallows individual releaseKey failures (best-effort)', async () => {
    mocks.releaseKey.mockRejectedValueOnce(new Error('boom'));
    mocks.releaseKey.mockResolvedValue(undefined);
    const os = new OSController();
    await expect(os.panicReleaseAll()).resolves.toBeUndefined();
    expect(mocks.releaseKey).toHaveBeenCalledTimes(8);
  });

  it('also releases held mouse button if drag was in flight', async () => {
    const os = new OSController();
    await os.dragStart(0.5, 0.5);
    expect(os.getHeldMouseButton()).toBe('LEFT');
    await os.panicReleaseAll();
    expect(mocks.releaseButton).toHaveBeenCalledWith(0);
    expect(os.getHeldMouseButton()).toBeNull();
  });

  it('clears held modifiers set', async () => {
    const os = new OSController();
    await os.panicReleaseAll();
    expect(os.getHeldModifiers()).toEqual([]);
  });
});

describe('OSController.pasteWithClipboardRestore', () => {
  it('reads clipboard → writes text → Ctrl+V → restores', async () => {
    const os = new OSController();
    await os.pasteWithClipboardRestore('hello world');
    // Order assertion: getContent was called once before setContent ran.
    expect(mocks.getContent).toHaveBeenCalledTimes(1);
    const getOrder = mocks.getContent.mock.invocationCallOrder[0]!;
    const firstSetOrder = mocks.setContent.mock.invocationCallOrder[0]!;
    expect(getOrder).toBeLessThan(firstSetOrder);
    // First setContent: write text. Last setContent: restore old.
    expect(mocks.setContent).toHaveBeenCalledTimes(2);
    expect(mocks.setContent).toHaveBeenNthCalledWith(1, 'hello world');
    expect(mocks.setContent).toHaveBeenNthCalledWith(2, 'OLD_CLIP');
    // Ctrl+V should have been typed exactly once
    expect(mocks.type).toHaveBeenCalledTimes(1);
    expect(mocks.type).toHaveBeenCalledWith(104, 91); // LeftControl, V
  });

  it('still attempts restore if clipboard read failed', async () => {
    mocks.getContent.mockRejectedValueOnce(new Error('clipboard locked'));
    const os = new OSController();
    await os.pasteWithClipboardRestore('text');
    // Restore was attempted with empty string (best effort fallback)
    expect(mocks.setContent).toHaveBeenCalledTimes(2);
    expect(mocks.setContent).toHaveBeenNthCalledWith(2, '');
  });
});

describe('OSController.dispose', () => {
  it('calls panicReleaseAll and refuses subsequent calls', async () => {
    const os = new OSController();
    await os.dispose();
    expect(mocks.releaseKey).toHaveBeenCalledTimes(8);
    mocks.releaseKey.mockClear();
    // After dispose, further actuation is a no-op
    await os.click('LEFT');
    await os.moveCursor(0.5, 0.5);
    expect(mocks.click).not.toHaveBeenCalled();
    expect(mocks.setPosition).not.toHaveBeenCalled();
  });
});
