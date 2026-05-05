/**
 * OSController extension tests — TASK #v2.51 / #v2.52.
 *
 * Covers the three new methods added for AREA v2-6 (Action Engine):
 *   - clickMiddle()        → mouse.click(Button.MIDDLE)
 *   - typeArbitraryShortcut(keys[]) → keyboard.type(...mappedKeys) ATOMICALLY
 *   - sendSystemKey(cmd)   → keyboard.type(Key.Audio*) for media/volume keys;
 *                            throws Error('unsupported') for brightness.
 *
 * Mocks `@nut-tree-fork/nut-js` end-to-end (same hoisted-mock pattern as
 * `OSController.test.ts`) so no native binding loads at test time.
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
  const getContent = vi.fn().mockResolvedValue('');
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

// Key enum mirror — values must be unique. We expose every Key the
// OSController references (covers the new methods' mappings).
vi.mock('@nut-tree-fork/nut-js', () => {
  const Key = {
    // Modifiers (keep parity with OSController.test.ts)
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
    // Letters
    A: 200, B: 201, D: 202, E: 203, F: 204, G: 205, H: 206, I: 207,
    J: 208, K: 209, L: 210, M: 211, N: 212, O: 213, P: 214, Q: 215,
    R: 216, S: 217, T: 218, U: 219, W: 220, X: 221, Y: 222, Z: 223,
    // Digits
    Num0: 300, Num1: 301, Num2: 302, Num3: 303, Num4: 304,
    Num5: 305, Num6: 306, Num7: 307, Num8: 308, Num9: 309,
    // Function keys
    F1: 400, F2: 401, F3: 402, F4: 403, F5: 404, F6: 405,
    F7: 406, F8: 407, F9: 408, F10: 409, F11: 410, F12: 411,
    F13: 412, F14: 413, F15: 414, F16: 415, F17: 416, F18: 417,
    F19: 418, F20: 419, F21: 420, F22: 421, F23: 422, F24: 423,
    // Whitespace / specials
    Enter: 500, Escape: 501, Space: 502, Backspace: 503, Delete: 504,
    Insert: 505, Home: 506, End: 507, PageUp: 508, PageDown: 509,
    // Arrows
    Up: 600, Down: 601, Left: 602, Right: 603,
    // Punctuation
    Minus: 700, Equal: 701, Comma: 702, Period: 703, Slash: 704,
    Backslash: 705, Semicolon: 706, Quote: 707, Grave: 708,
    // Audio / Media
    AudioMute: 800, AudioVolDown: 801, AudioVolUp: 802, AudioPlay: 803,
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
});

describe('OSController.clickMiddle (TASK #v2.51)', () => {
  it('forwards to mouse.click(Button.MIDDLE)', async () => {
    const os = new OSController();
    await os.clickMiddle();
    expect(mocks.click).toHaveBeenCalledTimes(1);
    expect(mocks.click).toHaveBeenCalledWith(1); // Button.MIDDLE
  });

  it('is a no-op after dispose()', async () => {
    const os = new OSController();
    await os.dispose();
    mocks.click.mockClear();
    await os.clickMiddle();
    expect(mocks.click).not.toHaveBeenCalled();
  });
});

describe('OSController.typeArbitraryShortcut (TASK #v2.51)', () => {
  it("['Ctrl','c'] → keyboard.type(LeftControl, C) atomically (single call)", async () => {
    const os = new OSController();
    await os.typeArbitraryShortcut(['Ctrl', 'c']);
    expect(mocks.type).toHaveBeenCalledTimes(1);
    expect(mocks.type).toHaveBeenCalledWith(104, 90); // LeftControl, C
  });

  it("4-key chord ['Ctrl','Shift','Alt','P'] mapped + atomic", async () => {
    const os = new OSController();
    await os.typeArbitraryShortcut(['Ctrl', 'Shift', 'Alt', 'P']);
    expect(mocks.type).toHaveBeenCalledTimes(1);
    expect(mocks.type).toHaveBeenCalledWith(104, 87, 108, 214); // LCtrl, LShift, LAlt, P
  });

  it("'Win' / 'Super' / 'Meta' / 'Cmd' all map to LeftSuper", async () => {
    const os = new OSController();
    await os.typeArbitraryShortcut(['Win', 'L']);
    expect(mocks.type).toHaveBeenLastCalledWith(105, 210); // LeftSuper, L
    await os.typeArbitraryShortcut(['Super', 'L']);
    expect(mocks.type).toHaveBeenLastCalledWith(105, 210);
    await os.typeArbitraryShortcut(['Meta', 'L']);
    expect(mocks.type).toHaveBeenLastCalledWith(105, 210);
    await os.typeArbitraryShortcut(['Cmd', 'L']);
    expect(mocks.type).toHaveBeenLastCalledWith(105, 210);
  });

  it('F-keys F1..F12 all mapped', async () => {
    const os = new OSController();
    await os.typeArbitraryShortcut(['F1']);
    expect(mocks.type).toHaveBeenLastCalledWith(400);
    await os.typeArbitraryShortcut(['F12']);
    expect(mocks.type).toHaveBeenLastCalledWith(411);
  });

  it('throws on unknown key token (NEVER silently no-ops)', async () => {
    const os = new OSController();
    await expect(os.typeArbitraryShortcut(['Ctrl', 'NotARealKey'])).rejects.toThrow(
      /unknown key token 'NotARealKey'/,
    );
    expect(mocks.type).not.toHaveBeenCalled();
  });

  it('throws on empty key list', async () => {
    const os = new OSController();
    await expect(os.typeArbitraryShortcut([])).rejects.toThrow(/empty key list/);
    expect(mocks.type).not.toHaveBeenCalled();
  });

  it("throws on reserved 'Esc' / 'Escape' (panic accelerator protection)", async () => {
    const os = new OSController();
    await expect(os.typeArbitraryShortcut(['Esc'])).rejects.toThrow(/reserved key token 'Esc'/);
    await expect(os.typeArbitraryShortcut(['Escape'])).rejects.toThrow(
      /reserved key token 'Escape'/,
    );
    expect(mocks.type).not.toHaveBeenCalled();
  });

  it('NEVER calls pressKey/releaseKey (atomic-chord guarantee)', async () => {
    const os = new OSController();
    await os.typeArbitraryShortcut(['Ctrl', 'Alt', 'Delete']);
    expect(mocks.pressKey).not.toHaveBeenCalled();
    expect(mocks.releaseKey).not.toHaveBeenCalled();
  });

  it('case-insensitive token matching (CTRL == ctrl == Ctrl)', async () => {
    const os = new OSController();
    await os.typeArbitraryShortcut(['CTRL', 'C']);
    expect(mocks.type).toHaveBeenLastCalledWith(104, 90);
    await os.typeArbitraryShortcut(['ctrl', 'c']);
    expect(mocks.type).toHaveBeenLastCalledWith(104, 90);
  });

  it('digits 0-9 mapped to Num0..Num9', async () => {
    const os = new OSController();
    await os.typeArbitraryShortcut(['Ctrl', '0']);
    expect(mocks.type).toHaveBeenLastCalledWith(104, 300);
    await os.typeArbitraryShortcut(['Ctrl', '9']);
    expect(mocks.type).toHaveBeenLastCalledWith(104, 309);
  });

  it('arrow keys mapped', async () => {
    const os = new OSController();
    await os.typeArbitraryShortcut(['Ctrl', 'Up']);
    expect(mocks.type).toHaveBeenLastCalledWith(104, 600);
  });

  it('is a no-op after dispose()', async () => {
    const os = new OSController();
    await os.dispose();
    mocks.type.mockClear();
    await os.typeArbitraryShortcut(['Ctrl', 'C']);
    expect(mocks.type).not.toHaveBeenCalled();
  });
});

describe('OSController.sendSystemKey (TASK #v2.51)', () => {
  it("'vol_up' → keyboard.type(Key.AudioVolUp)", async () => {
    const os = new OSController();
    await os.sendSystemKey('vol_up');
    expect(mocks.type).toHaveBeenCalledWith(802); // AudioVolUp
  });

  it("'vol_down' → keyboard.type(Key.AudioVolDown)", async () => {
    const os = new OSController();
    await os.sendSystemKey('vol_down');
    expect(mocks.type).toHaveBeenCalledWith(801); // AudioVolDown
  });

  it("'mute' → keyboard.type(Key.AudioMute)", async () => {
    const os = new OSController();
    await os.sendSystemKey('mute');
    expect(mocks.type).toHaveBeenCalledWith(800); // AudioMute
  });

  it("'media_play_pause' → keyboard.type(Key.AudioPlay)", async () => {
    const os = new OSController();
    await os.sendSystemKey('media_play_pause');
    expect(mocks.type).toHaveBeenCalledWith(803); // AudioPlay
  });

  it("'brightness_up' throws Error('unsupported') and does NOT actuate", async () => {
    const os = new OSController();
    await expect(os.sendSystemKey('brightness_up')).rejects.toThrow(/unsupported/);
    expect(mocks.type).not.toHaveBeenCalled();
  });

  it("'brightness_down' throws Error('unsupported') and does NOT actuate", async () => {
    const os = new OSController();
    await expect(os.sendSystemKey('brightness_down')).rejects.toThrow(/unsupported/);
    expect(mocks.type).not.toHaveBeenCalled();
  });

  it('is a no-op after dispose()', async () => {
    const os = new OSController();
    await os.dispose();
    mocks.type.mockClear();
    await os.sendSystemKey('vol_up');
    expect(mocks.type).not.toHaveBeenCalled();
  });
});
