/**
 * FSMReducer unit tests — TASK #34 sub-gate, PRD §11.9.
 *
 * Covers:
 *   - dispatch table for every Intent type from valid + invalid starting states
 *   - cooldown enforcement
 *   - PAUSED rejects everything except PAUSE_TOGGLE / PANIC_EXIT
 *   - password-field guard blocks DICTATE_START with a toast
 *   - bridge.emitFsmState fires on every transition with correct previous/next
 *   - watchdog.noteActivity is called on every Intent
 *
 * We mock collaborators (OSController / Watchdog / IPCBridge / PasswordFieldGuard)
 * so no native binding loads and no IPC channel registration occurs.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FSMReducer, type SttHandle } from '../fsm/FSMReducer';
import type { Intent } from '@shared/intents';

interface Mocks {
  os: {
    moveCursor: ReturnType<typeof vi.fn>;
    click: ReturnType<typeof vi.fn>;
    dragStart: ReturnType<typeof vi.fn>;
    dragEnd: ReturnType<typeof vi.fn>;
    sendShortcut: ReturnType<typeof vi.fn>;
    panicReleaseAll: ReturnType<typeof vi.fn>;
    getLastCursorPx: ReturnType<typeof vi.fn>;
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
      // Used by the cursorMonitor anchor path in MOVE_CURSOR (Step 2 /
      // minimize-control-fix.md). Returns a fixed pixel coord so tests can
      // assert `noteHandControlMove(xPx, yPx)` was forwarded correctly.
      getLastCursorPx: vi.fn().mockReturnValue({ x: 960, y: 540 }),
    },
    watchdog: { noteActivity: vi.fn() },
    bridge: {
      emitFsmState: vi.fn(),
      emitToast: vi.fn(),
    },
    passwordGuard: { isPasswordFieldLikelyFocused: vi.fn().mockReturnValue(false) },
    stt: {
      start: vi.fn(),
      stop: vi.fn(),
      pushChunk: vi.fn(),
    },
  };
}

function makeReducer(
  m: Mocks,
  cursorMonitor?: { noteHandControlMove: ReturnType<typeof vi.fn> },
): FSMReducer {
  // The reducer types are structural; cast through unknown to satisfy strict
  // dep types without re-declaring full interfaces in the test.
  const reducer = new FSMReducer(
    m.os as unknown as ConstructorParameters<typeof FSMReducer>[0],
    m.watchdog as unknown as ConstructorParameters<typeof FSMReducer>[1],
    m.bridge as unknown as ConstructorParameters<typeof FSMReducer>[2],
    m.passwordGuard as unknown as ConstructorParameters<typeof FSMReducer>[3],
    undefined, // controlState (unused in the legacy tests)
    cursorMonitor,
  );
  reducer.setSttHandle(m.stt);
  return reducer;
}

let mocks: Mocks;
let reducer: FSMReducer;

beforeEach(() => {
  mocks = makeMocks();
  reducer = makeReducer(mocks);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---- Activity tracking --------------------------------------------------

describe('FSMReducer — activity tracking', () => {
  it('calls watchdog.noteActivity on every Intent (even rejected ones)', async () => {
    await reducer.handleIntent({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
    await reducer.handleIntent({ type: 'PAUSE_TOGGLE' });
    // Now in PAUSED — a CLICK is rejected but watchdog still notes
    await reducer.handleIntent({ type: 'CLICK', button: 'LEFT' });
    expect(mocks.watchdog.noteActivity).toHaveBeenCalledTimes(3);
  });
});

// ---- MOVE_CURSOR + cursorMonitor anchor (Step 2 / minimize-control-fix) -

describe('FSMReducer — cursorMonitor anchor on MOVE_CURSOR', () => {
  it('calls cursorMonitor.noteHandControlMove with resolved px on every successful MOVE_CURSOR', async () => {
    const cursorMonitor = { noteHandControlMove: vi.fn() };
    const r = makeReducer(mocks, cursorMonitor);
    await r.handleIntent({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
    expect(cursorMonitor.noteHandControlMove).toHaveBeenCalledTimes(1);
    expect(cursorMonitor.noteHandControlMove).toHaveBeenCalledWith(960, 540);
  });

  it('omits the anchor call when cursorMonitor is not provided (back-compat)', async () => {
    // The original `reducer` (built without cursorMonitor) is used here; the
    // test verifies MOVE_CURSOR succeeds without throwing and that os.moveCursor
    // still fires.
    await reducer.handleIntent({ type: 'MOVE_CURSOR', x: 0.3, y: 0.7 });
    expect(mocks.os.moveCursor).toHaveBeenCalledWith(0.3, 0.7);
    // No cursor monitor wired → nothing else to assert.
  });

  it('skips the anchor call when MOVE_CURSOR is rejected (DICTATING)', async () => {
    const cursorMonitor = { noteHandControlMove: vi.fn() };
    const r = makeReducer(mocks, cursorMonitor);
    await r.handleIntent({ type: 'DICTATE_START' });
    cursorMonitor.noteHandControlMove.mockClear();
    const ack = await r.handleIntent({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
    expect(ack).toEqual({ ok: false, reason: 'mode_invariant' });
    expect(cursorMonitor.noteHandControlMove).not.toHaveBeenCalled();
  });
});

describe('FSMReducer — MOVE_CURSOR', () => {
  it('promotes IDLE → CURSOR on first move and emits fsm:state', async () => {
    const r = await reducer.handleIntent({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
    expect(r).toEqual({ ok: true });
    expect(mocks.os.moveCursor).toHaveBeenCalledWith(0.5, 0.5);
    expect(mocks.bridge.emitFsmState).toHaveBeenCalledWith('CURSOR', 'IDLE', 'cursor_move');
    expect(reducer.getState()).toBe('CURSOR');
  });

  it('rejected during DICTATING (cursor frozen)', async () => {
    await reducer.handleIntent({ type: 'DICTATE_START' });
    expect(reducer.getState()).toBe('DICTATING');
    const r = await reducer.handleIntent({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
    expect(r).toEqual({ ok: false, reason: 'mode_invariant' });
    expect(mocks.os.moveCursor).not.toHaveBeenCalled();
  });
});

// ---- CLICK + cooldown ---------------------------------------------------

describe('FSMReducer — CLICK', () => {
  it('first click ok; second click within 300 ms cooldown rejected', async () => {
    const r1 = await reducer.handleIntent({ type: 'CLICK', button: 'LEFT' });
    expect(r1).toEqual({ ok: true });
    expect(mocks.os.click).toHaveBeenCalledWith('LEFT');
    const r2 = await reducer.handleIntent({ type: 'CLICK', button: 'LEFT' });
    expect(r2).toEqual({ ok: false, reason: 'cooldown' });
    expect(mocks.os.click).toHaveBeenCalledTimes(1);
  });

  it('rejected during DRAGGING (mode invariant)', async () => {
    await reducer.handleIntent({ type: 'DRAG_START', x: 0.5, y: 0.5 });
    expect(reducer.getState()).toBe('DRAGGING');
    const r = await reducer.handleIntent({ type: 'CLICK', button: 'LEFT' });
    expect(r).toEqual({ ok: false, reason: 'mode_invariant' });
  });
});

// ---- DRAG_START / DRAG_END ----------------------------------------------

describe('FSMReducer — drag', () => {
  it('DRAG_START transitions IDLE → DRAGGING and emits fsm:state', async () => {
    const r = await reducer.handleIntent({ type: 'DRAG_START', x: 0.4, y: 0.4 });
    expect(r).toEqual({ ok: true });
    expect(mocks.os.dragStart).toHaveBeenCalledWith(0.4, 0.4);
    expect(mocks.bridge.emitFsmState).toHaveBeenCalledWith('DRAGGING', 'IDLE', 'drag_start');
    expect(reducer.getState()).toBe('DRAGGING');
  });

  it('DRAG_END from DRAGGING returns to CURSOR', async () => {
    await reducer.handleIntent({ type: 'DRAG_START', x: 0.4, y: 0.4 });
    const r = await reducer.handleIntent({ type: 'DRAG_END', x: 0.6, y: 0.6 });
    expect(r).toEqual({ ok: true });
    expect(mocks.os.dragEnd).toHaveBeenCalledWith(0.6, 0.6);
    expect(reducer.getState()).toBe('CURSOR');
  });

  it('DRAG_END outside DRAGGING rejected', async () => {
    const r = await reducer.handleIntent({ type: 'DRAG_END', x: 0.6, y: 0.6 });
    expect(r).toEqual({ ok: false, reason: 'mode_invariant' });
    expect(mocks.os.dragEnd).not.toHaveBeenCalled();
  });
});

// ---- SHORTCUT + cooldown -------------------------------------------------

describe('FSMReducer — SHORTCUT', () => {
  it('first ok; second within 500 ms cooldown rejected', async () => {
    const r1 = await reducer.handleIntent({ type: 'SHORTCUT', kind: 'alt+tab' });
    expect(r1).toEqual({ ok: true });
    const r2 = await reducer.handleIntent({ type: 'SHORTCUT', kind: 'ctrl+c' });
    expect(r2).toEqual({ ok: false, reason: 'cooldown' });
  });

  it('rejected during DICTATING and DRAGGING', async () => {
    // DICTATING
    await reducer.handleIntent({ type: 'DICTATE_START' });
    let r = await reducer.handleIntent({ type: 'SHORTCUT', kind: 'ctrl+c' });
    expect(r).toEqual({ ok: false, reason: 'mode_invariant' });
    // out of DICTATING and back to IDLE
    await reducer.handleIntent({ type: 'DICTATE_STOP' });
    // back to IDLE → DRAG_START
    await reducer.handleIntent({ type: 'DRAG_START', x: 0.5, y: 0.5 });
    r = await reducer.handleIntent({ type: 'SHORTCUT', kind: 'ctrl+v' });
    expect(r).toEqual({ ok: false, reason: 'mode_invariant' });
  });
});

// ---- DICTATE_* + password guard -----------------------------------------

describe('FSMReducer — dictation', () => {
  it('DICTATE_START transitions to DICTATING and notifies STT', async () => {
    const r = await reducer.handleIntent({ type: 'DICTATE_START' });
    expect(r).toEqual({ ok: true });
    expect(mocks.stt.start).toHaveBeenCalledTimes(1);
    expect(reducer.getState()).toBe('DICTATING');
    expect(mocks.bridge.emitFsmState).toHaveBeenCalledWith('DICTATING', 'IDLE', 'ptt_start');
  });

  it('DICTATE_START rejected when password field is detected; toast emitted', async () => {
    mocks.passwordGuard.isPasswordFieldLikelyFocused.mockReturnValue(true);
    const r = await reducer.handleIntent({ type: 'DICTATE_START' });
    expect(r).toEqual({ ok: false, reason: 'mode_invariant' });
    expect(mocks.stt.start).not.toHaveBeenCalled();
    expect(reducer.getState()).toBe('IDLE');
    expect(mocks.bridge.emitToast).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'warn',
        message: expect.stringMatching(/password/i),
      }),
    );
  });

  it('DICTATE_START rejected during DRAGGING', async () => {
    await reducer.handleIntent({ type: 'DRAG_START', x: 0.5, y: 0.5 });
    const r = await reducer.handleIntent({ type: 'DICTATE_START' });
    expect(r).toEqual({ ok: false, reason: 'mode_invariant' });
  });

  it('DICTATE_AUDIO_CHUNK only accepted in DICTATING', async () => {
    const buf = new ArrayBuffer(8);
    let r = await reducer.handleIntent({
      type: 'DICTATE_AUDIO_CHUNK',
      pcm: buf,
      sampleRate: 16000,
      channels: 1,
    });
    expect(r).toEqual({ ok: false, reason: 'mode_invariant' });
    await reducer.handleIntent({ type: 'DICTATE_START' });
    r = await reducer.handleIntent({
      type: 'DICTATE_AUDIO_CHUNK',
      pcm: buf,
      sampleRate: 16000,
      channels: 1,
    });
    expect(r).toEqual({ ok: true });
    expect(mocks.stt.pushChunk).toHaveBeenCalledWith(buf);
  });

  it('DICTATE_STOP transitions DICTATING → IDLE and stops STT', async () => {
    await reducer.handleIntent({ type: 'DICTATE_START' });
    const r = await reducer.handleIntent({ type: 'DICTATE_STOP' });
    expect(r).toEqual({ ok: true });
    expect(mocks.stt.stop).toHaveBeenCalled();
    expect(reducer.getState()).toBe('IDLE');
  });
});

// ---- PAUSE_TOGGLE -------------------------------------------------------

describe('FSMReducer — pause', () => {
  it('PAUSE_TOGGLE from IDLE → PAUSED, calls panicReleaseAll', async () => {
    const r = await reducer.handleIntent({ type: 'PAUSE_TOGGLE' });
    expect(r).toEqual({ ok: true });
    expect(reducer.getState()).toBe('PAUSED');
    expect(mocks.os.panicReleaseAll).toHaveBeenCalledTimes(1);
    expect(mocks.bridge.emitFsmState).toHaveBeenCalledWith('PAUSED', 'IDLE', 'pause');
  });

  it('PAUSED rejects all Intents except PAUSE_TOGGLE / PANIC_EXIT', async () => {
    await reducer.handleIntent({ type: 'PAUSE_TOGGLE' });
    expect(reducer.getState()).toBe('PAUSED');

    const rejected: Intent[] = [
      { type: 'MOVE_CURSOR', x: 0.5, y: 0.5 },
      { type: 'CLICK', button: 'LEFT' },
      { type: 'DRAG_START', x: 0.5, y: 0.5 },
      { type: 'DRAG_END', x: 0.5, y: 0.5 },
      { type: 'SHORTCUT', kind: 'alt+tab' },
      { type: 'DICTATE_START' },
      { type: 'DICTATE_STOP' },
    ];
    for (const intent of rejected) {
      const r = await reducer.handleIntent(intent);
      expect(r).toEqual({ ok: false, reason: 'paused' });
    }
    expect(mocks.os.moveCursor).not.toHaveBeenCalled();
    expect(mocks.os.click).not.toHaveBeenCalled();
    expect(mocks.os.dragStart).not.toHaveBeenCalled();
  });

  it('PAUSE_TOGGLE from PAUSED → IDLE (resume)', async () => {
    // Skip cooldown by using two reducers in sequence; here we have to
    // simulate cooldown elapsed. The cooldown for PAUSE is 1500 ms.
    // We exploit performance.now to advance — easier: spy and bump.
    const realNow = performance.now;
    let t = 1_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => t);
    await reducer.handleIntent({ type: 'PAUSE_TOGGLE' });
    expect(reducer.getState()).toBe('PAUSED');
    t += 2000; // exceed 1500ms cooldown
    const r = await reducer.handleIntent({ type: 'PAUSE_TOGGLE' });
    expect(r).toEqual({ ok: true });
    expect(reducer.getState()).toBe('IDLE');
    vi.spyOn(performance, 'now').mockImplementation(realNow);
  });
});

// ---- PANIC_EXIT ---------------------------------------------------------

describe('FSMReducer — panic', () => {
  it('PANIC_EXIT calls panicReleaseAll and emits a toast (no app.quit here)', async () => {
    const r = await reducer.handleIntent({ type: 'PANIC_EXIT' });
    expect(r).toEqual({ ok: true });
    expect(mocks.os.panicReleaseAll).toHaveBeenCalled();
    expect(mocks.bridge.emitToast).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'warn', message: 'Panic exit' }),
    );
  });

  it('PANIC_EXIT works even from PAUSED (pause does not gate panic)', async () => {
    await reducer.handleIntent({ type: 'PAUSE_TOGGLE' });
    const r = await reducer.handleIntent({ type: 'PANIC_EXIT' });
    expect(r).toEqual({ ok: true });
    expect(mocks.os.panicReleaseAll).toHaveBeenCalled();
  });
});
