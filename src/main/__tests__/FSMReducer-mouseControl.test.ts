/**
 * FSMReducer Mouse Control gate — `cursor-control-and-state-indicator.md`
 * Step 12 (Blocco 4).
 *
 * Verifies that when ControlStateService reports MOUSE:
 *   - MOVE_CURSOR returns {ok:false, reason:'mouse_control_active'} and does
 *     NOT call OSController.moveCursor.
 *   - DRAG_START / DRAG_END are similarly rejected.
 *   - CLICK still fires (clicks are user-explicit gestures; we suppress only
 *     cursor movement).
 *   - SHORTCUT still fires.
 *   - DICTATE_START still works (PTT is user-explicit too).
 *
 * Verifies that when source is HAND (default):
 *   - All Intents work as today (regression guard).
 *
 * Mocks all collaborators so no native bindings load.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FSMReducer, type SttHandle } from '../fsm/FSMReducer';
import { ControlStateService } from '../control/ControlStateService';

interface Mocks {
  os: {
    moveCursor: ReturnType<typeof vi.fn>;
    click: ReturnType<typeof vi.fn>;
    dragStart: ReturnType<typeof vi.fn>;
    dragEnd: ReturnType<typeof vi.fn>;
    sendShortcut: ReturnType<typeof vi.fn>;
    panicReleaseAll: ReturnType<typeof vi.fn>;
  };
  watchdog: { noteActivity: ReturnType<typeof vi.fn> };
  bridge: {
    emitFsmState: ReturnType<typeof vi.fn>;
    emitToast: ReturnType<typeof vi.fn>;
  };
  passwordGuard: { isPasswordFieldLikelyFocused: ReturnType<typeof vi.fn> };
  stt: SttHandle & {
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    pushChunk: ReturnType<typeof vi.fn>;
  };
}

function makeMocks(): Mocks {
  return {
    os: {
      moveCursor: vi.fn().mockResolvedValue(undefined),
      click: vi.fn().mockResolvedValue(undefined),
      dragStart: vi.fn().mockResolvedValue(undefined),
      dragEnd: vi.fn().mockResolvedValue(undefined),
      sendShortcut: vi.fn().mockResolvedValue(undefined),
      panicReleaseAll: vi.fn().mockResolvedValue(undefined),
    },
    watchdog: { noteActivity: vi.fn() },
    bridge: { emitFsmState: vi.fn(), emitToast: vi.fn() },
    passwordGuard: { isPasswordFieldLikelyFocused: vi.fn().mockReturnValue(false) },
    stt: { start: vi.fn(), stop: vi.fn(), pushChunk: vi.fn() },
  };
}

function makeReducer(m: Mocks, controlState?: ControlStateService): FSMReducer {
  const reducer = new FSMReducer(
    m.os as unknown as ConstructorParameters<typeof FSMReducer>[0],
    m.watchdog as unknown as ConstructorParameters<typeof FSMReducer>[1],
    m.bridge as unknown as ConstructorParameters<typeof FSMReducer>[2],
    m.passwordGuard as unknown as ConstructorParameters<typeof FSMReducer>[3],
    controlState,
  );
  reducer.setSttHandle(m.stt);
  return reducer;
}

let mocks: Mocks;
let controlState: ControlStateService;
let reducer: FSMReducer;

beforeEach(() => {
  mocks = makeMocks();
  controlState = new ControlStateService();
  reducer = makeReducer(mocks, controlState);
});

afterEach(() => {
  controlState.dispose();
  vi.restoreAllMocks();
});

describe('FSMReducer — Mouse Control gate (rejects)', () => {
  beforeEach(() => {
    controlState.setSource('MOUSE', 'test');
  });

  it('MOVE_CURSOR returns {ok:false, reason:"mouse_control_active"}', async () => {
    const ack = await reducer.handleIntent({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
    expect(ack).toEqual({ ok: false, reason: 'mouse_control_active' });
    expect(mocks.os.moveCursor).not.toHaveBeenCalled();
  });

  it('DRAG_START returns {ok:false, reason:"mouse_control_active"}', async () => {
    const ack = await reducer.handleIntent({ type: 'DRAG_START', x: 0.5, y: 0.5 });
    expect(ack).toEqual({ ok: false, reason: 'mouse_control_active' });
    expect(mocks.os.dragStart).not.toHaveBeenCalled();
  });

  it('DRAG_END returns {ok:false, reason:"mouse_control_active"}', async () => {
    const ack = await reducer.handleIntent({ type: 'DRAG_END', x: 0.5, y: 0.5 });
    expect(ack).toEqual({ ok: false, reason: 'mouse_control_active' });
    expect(mocks.os.dragEnd).not.toHaveBeenCalled();
  });
});

// BUG-02 / Policy A (2026-05-05): Hard gate completo in MOUSE mode.
// Previously CLICK / SHORTCUT / DICTATE_* / PAUSE_TOGGLE passed through "as
// explicit user acts". User report 2026-05-05 made it clear this UX was
// confusing: in MOUSE the cursor is frozen, so a CLICK fires on whatever
// pixel the cursor was parked at — never where the hand is pointing now.
// New policy: only PANIC_EXIT (the global Esc safety hatch) bypasses the
// MOUSE gate. Reclaim is the deliberate exit via SET_CONTROL_SOURCE RPC.
describe('FSMReducer — Mouse Control gate (Policy A — hard block)', () => {
  beforeEach(() => {
    controlState.setSource('MOUSE', 'test');
  });

  it('CLICK is blocked in MOUSE mode (Policy A)', async () => {
    const ack = await reducer.handleIntent({ type: 'CLICK', button: 'LEFT' });
    expect(ack).toEqual({ ok: false, reason: 'mouse_control_active' });
    expect(mocks.os.click).not.toHaveBeenCalled();
  });

  it('SHORTCUT is blocked in MOUSE mode (Policy A)', async () => {
    const ack = await reducer.handleIntent({ type: 'SHORTCUT', kind: 'ctrl+c' });
    expect(ack).toEqual({ ok: false, reason: 'mouse_control_active' });
    expect(mocks.os.sendShortcut).not.toHaveBeenCalled();
  });

  it('DICTATE_START is blocked in MOUSE mode (Policy A)', async () => {
    const ack = await reducer.handleIntent({ type: 'DICTATE_START' });
    expect(ack).toEqual({ ok: false, reason: 'mouse_control_active' });
    expect(mocks.stt.start).not.toHaveBeenCalled();
  });

  it('PAUSE_TOGGLE is blocked in MOUSE mode (Policy A)', async () => {
    const ack = await reducer.handleIntent({ type: 'PAUSE_TOGGLE' });
    expect(ack).toEqual({ ok: false, reason: 'mouse_control_active' });
  });

  it('PANIC_EXIT still fires in MOUSE mode (Esc is the global safety hatch)', async () => {
    const ack = await reducer.handleIntent({ type: 'PANIC_EXIT' });
    expect(ack).toEqual({ ok: true });
    expect(mocks.os.panicReleaseAll).toHaveBeenCalled();
  });
});

describe('FSMReducer — HAND mode is unchanged (regression guard)', () => {
  it('MOVE_CURSOR works when source is HAND', async () => {
    const ack = await reducer.handleIntent({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
    expect(ack).toEqual({ ok: true });
    expect(mocks.os.moveCursor).toHaveBeenCalledWith(0.5, 0.5);
  });

  it('DRAG_START → DRAG_END flow works when source is HAND', async () => {
    const a1 = await reducer.handleIntent({ type: 'DRAG_START', x: 0.4, y: 0.4 });
    expect(a1).toEqual({ ok: true });
    const a2 = await reducer.handleIntent({ type: 'DRAG_END', x: 0.6, y: 0.6 });
    expect(a2).toEqual({ ok: true });
    expect(mocks.os.dragStart).toHaveBeenCalled();
    expect(mocks.os.dragEnd).toHaveBeenCalled();
  });

  it('reverts: flipping back HAND re-enables MOVE_CURSOR', async () => {
    controlState.setSource('MOUSE', 'test');
    const r1 = await reducer.handleIntent({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
    expect(r1).toEqual({ ok: false, reason: 'mouse_control_active' });
    controlState.setSource('HAND', 'test-reclaim');
    const r2 = await reducer.handleIntent({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
    expect(r2).toEqual({ ok: true });
  });
});

describe('FSMReducer — gate without ControlStateService', () => {
  it('omitting controlState (legacy ctor) still allows MOVE_CURSOR', async () => {
    const m = makeMocks();
    const r = makeReducer(m, undefined);
    const ack = await r.handleIntent({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
    expect(ack).toEqual({ ok: true });
  });
});
