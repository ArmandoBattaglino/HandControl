// HandControl — OSController event-emit tests (TASK #v2.41, AREA v2-5).
//
// Verifies the OSEvent hook surface (cursor-moved + action) added to
// OSController for the global cursor-feedback overlay:
//
//   - moveCursor emits {kind:'cursor-moved', xPx, yPx} with screen-resolved
//     pixel coordinates.
//   - click('LEFT') emits {kind:'action', action:'LEFT', xPx, yPx}.
//   - click('RIGHT') emits {kind:'action', action:'RIGHT', xPx, yPx}.
//   - dragStart emits {kind:'action', action:'DRAG', xPx, yPx}.
//   - sendShortcut('ctrl+c') emits {kind:'action', action:'COPY', ...}.
//   - sendShortcut('ctrl+v') emits {kind:'action', action:'PASTE', ...}.
//   - sendShortcut('alt+tab') does NOT emit any feedback action.
//   - listener unsubscribe works.
//   - cursor-moved emissions are throttled at the source (≤30/sec).
//
// We mock @nut-tree-fork/nut-js entirely so no native binding loads.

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
      setPosition, click, pressButton, releaseButton,
      type, pressKey, releaseKey,
      screenWidth, screenHeight,
      getContent, setContent,
    },
  };
});

vi.mock('@nut-tree-fork/nut-js', () => {
  const Key = {
    Tab: 50, LeftShift: 87, C: 90, V: 91, RightShift: 98,
    LeftControl: 104, LeftSuper: 105, LeftAlt: 108,
    RightControl: 110, RightSuper: 111, RightAlt: 113,
  } as const;
  const Button = { LEFT: 0, MIDDLE: 1, RIGHT: 2 } as const;
  class Point { constructor(public x: number, public y: number) {} }
  return {
    Key, Button, Point,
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
    screen: { width: mocks.screenWidth, height: mocks.screenHeight },
    clipboard: { getContent: mocks.getContent, setContent: mocks.setContent },
  };
});

import { OSController } from '../os/OSController';
import type { OSEvent } from '../os/OSController';

beforeEach(() => {
  Object.values(mocks).forEach((fn) => fn.mockClear());
  mocks.screenWidth.mockResolvedValue(1920);
  mocks.screenHeight.mockResolvedValue(1080);
});

describe('OSController.onAction — cursor-moved emission', () => {
  it('emits {kind:"cursor-moved"} after moveCursor with screen-resolved pixel coords', async () => {
    const os = new OSController();
    const events: OSEvent[] = [];
    os.onAction((e) => events.push(e));
    await os.moveCursor(0.5, 0.5);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ kind: 'cursor-moved', xPx: 960, yPx: 540 });
  });

  it('throttles cursor-moved emissions to ≤30/sec at the source', async () => {
    const os = new OSController();
    const events: OSEvent[] = [];
    os.onAction((e) => events.push(e));
    // Simulate two rapid moves within ~5 ms — only the first should emit
    // because the throttle gate is 1000/30 ≈ 33 ms.
    let nowVal = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowVal);
    nowVal = 1000;
    await os.moveCursor(0.1, 0.1);
    nowVal = 1005;
    await os.moveCursor(0.2, 0.2);
    nowVal = 1010;
    await os.moveCursor(0.3, 0.3);
    // Now jump past the throttle window (>33 ms) — should emit.
    nowVal = 1100;
    await os.moveCursor(0.4, 0.4);
    nowSpy.mockRestore();
    const cursorMoved = events.filter((e) => e.kind === 'cursor-moved');
    expect(cursorMoved).toHaveLength(2);
  });
});

describe('OSController.onAction — action emission', () => {
  it('click("LEFT") emits {kind:"action", action:"LEFT"}', async () => {
    const os = new OSController();
    const events: OSEvent[] = [];
    os.onAction((e) => events.push(e));
    await os.moveCursor(0.5, 0.5);
    await os.click('LEFT');
    const actions = events.filter((e) => e.kind === 'action');
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ kind: 'action', action: 'LEFT', xPx: 960, yPx: 540 });
  });

  it('click("RIGHT") emits {kind:"action", action:"RIGHT"}', async () => {
    const os = new OSController();
    const events: OSEvent[] = [];
    os.onAction((e) => events.push(e));
    await os.moveCursor(0.25, 0.25);
    await os.click('RIGHT');
    const actions = events.filter((e) => e.kind === 'action');
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ kind: 'action', action: 'RIGHT' });
  });

  it('dragStart emits {kind:"action", action:"DRAG"}', async () => {
    const os = new OSController();
    const events: OSEvent[] = [];
    os.onAction((e) => events.push(e));
    await os.dragStart(0.5, 0.5);
    const actions = events.filter((e) => e.kind === 'action');
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ kind: 'action', action: 'DRAG' });
  });

  it('sendShortcut("ctrl+c") emits {kind:"action", action:"COPY"}', async () => {
    const os = new OSController();
    const events: OSEvent[] = [];
    os.onAction((e) => events.push(e));
    await os.sendShortcut('ctrl+c');
    const actions = events.filter((e) => e.kind === 'action');
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ kind: 'action', action: 'COPY' });
  });

  it('sendShortcut("ctrl+v") emits {kind:"action", action:"PASTE"}', async () => {
    const os = new OSController();
    const events: OSEvent[] = [];
    os.onAction((e) => events.push(e));
    await os.sendShortcut('ctrl+v');
    const actions = events.filter((e) => e.kind === 'action');
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ kind: 'action', action: 'PASTE' });
  });

  it('sendShortcut("alt+tab") does NOT emit any feedback action', async () => {
    const os = new OSController();
    const events: OSEvent[] = [];
    os.onAction((e) => events.push(e));
    await os.sendShortcut('alt+tab');
    await os.sendShortcut('alt+shift+tab');
    await os.sendShortcut('ctrl+tab');
    const actions = events.filter((e) => e.kind === 'action');
    expect(actions).toHaveLength(0);
  });
});

describe('OSController.onAction — subscription lifecycle', () => {
  it('unsubscribe stops the listener from receiving further events', async () => {
    const os = new OSController();
    const events: OSEvent[] = [];
    const unsub = os.onAction((e) => events.push(e));
    await os.moveCursor(0.5, 0.5);
    expect(events).toHaveLength(1);
    unsub();
    await os.moveCursor(0.6, 0.6);
    await os.click('LEFT');
    expect(events).toHaveLength(1);
  });

  it('a throwing listener does not block other listeners', async () => {
    const os = new OSController();
    const ok: OSEvent[] = [];
    os.onAction(() => { throw new Error('boom'); });
    os.onAction((e) => ok.push(e));
    await os.moveCursor(0.5, 0.5);
    expect(ok).toHaveLength(1);
  });
});

describe('OSController.onAction — privacy invariant', () => {
  it('emitted events carry only kind/action/xPx/yPx — no transcript-like fields', async () => {
    const os = new OSController();
    const events: OSEvent[] = [];
    os.onAction((e) => events.push(e));
    await os.moveCursor(0.5, 0.5);
    await os.click('LEFT');
    await os.sendShortcut('ctrl+c');
    await os.sendShortcut('ctrl+v');
    const SENSITIVE = /transcript|text|content|pcm|audio|samples/i;
    for (const e of events) {
      for (const k of Object.keys(e)) {
        expect(SENSITIVE.test(k)).toBe(false);
      }
    }
  });
});
