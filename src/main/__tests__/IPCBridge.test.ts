// HandControl — IPCBridge unit tests (TASK #29 sub-gate, PRD §11.8).
//
// Verifies:
//   - registerIntentHandlers() registers an `ipcMain.handle` for all 10 Intent
//     channels listed in IPC_INTENT_CHANNELS.
//   - Valid MOVE_CURSOR payload → handler called once → returns {ok:true}.
//   - Out-of-range MOVE_CURSOR (x=1.5) → invalid_payload, handler NOT called.
//   - Unknown CLICK button → invalid_payload, handler NOT called.
//   - Reverse-channel emitters call webContents.send with correct channel +
//     payload shape.
//   - Privacy: dictate:result payload contains zero transcript-like keys.
//
// We mock `electron` so the tests run in pure node — no real BrowserWindow,
// no IPC main loop. Each test installs a fresh `ipcMain` mock so handler
// registrations don't leak between tests.

import { describe, it, expect, beforeEach, vi } from 'vitest';

// --- Mock electron --------------------------------------------------------
// `vi.mock` is hoisted to the top of the file, so factory references must be
// declared via `vi.hoisted(...)`. We capture the handler functions registered
// against each channel so tests can directly invoke them and assert their
// return values.

const { handlers, sendSpy, ipcMainMock } = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
  const sendSpy = vi.fn();
  const ipcMainMock = {
    handle: vi.fn((channel: string, fn: (event: unknown, payload: unknown) => unknown) => {
      handlers.set(channel, fn);
    }),
    removeHandler: vi.fn((channel: string) => {
      handlers.delete(channel);
    }),
  };
  return { handlers, sendSpy, ipcMainMock };
});

vi.mock('electron', () => ({
  ipcMain: ipcMainMock,
  BrowserWindow: class {
    webContents = { send: sendSpy };
  },
}));

// Import AFTER vi.mock so the mock is active when IPCBridge resolves `electron`.
import { IPCBridge, type IntentAck } from '../ipc/IPCBridge';
import { IPC_INTENT_CHANNELS, IPC_EVENT_CHANNELS } from '@shared/ipc-channels';
import type { Intent } from '@shared/intents';

// Minimal stand-in for BrowserWindow — only `.webContents.send` is exercised.
function makeFakeWindow(): { webContents: { send: typeof sendSpy } } {
  return { webContents: { send: sendSpy } };
}

interface RecordingHandler {
  calls: Intent[];
  handleIntent: (intent: Intent) => IntentAck;
}

function makeRecordingHandler(ack: IntentAck = { ok: true }): RecordingHandler {
  const calls: Intent[] = [];
  return {
    calls,
    handleIntent(intent: Intent): IntentAck {
      calls.push(intent);
      return ack;
    },
  };
}

beforeEach(() => {
  handlers.clear();
  sendSpy.mockClear();
  ipcMainMock.handle.mockClear();
  ipcMainMock.removeHandler.mockClear();
});

// --- registerIntentHandlers ----------------------------------------------

describe('IPCBridge.registerIntentHandlers', () => {
  it('registers a handler on every Intent channel (10 total)', () => {
    const handler = makeRecordingHandler();
    const bridge = new IPCBridge(handler);
    bridge.registerIntentHandlers();

    const expected = Object.values(IPC_INTENT_CHANNELS);
    expect(expected.length).toBe(10);
    for (const channel of expected) {
      expect(handlers.has(channel)).toBe(true);
    }
    expect(ipcMainMock.handle).toHaveBeenCalledTimes(10);
  });
});

// --- Valid payload --------------------------------------------------------

describe('IPCBridge — valid payloads', () => {
  it('accepts a valid MOVE_CURSOR and returns {ok:true}', async () => {
    const handler = makeRecordingHandler();
    const bridge = new IPCBridge(handler);
    bridge.registerIntentHandlers();

    const fn = handlers.get(IPC_INTENT_CHANNELS.MOVE_CURSOR)!;
    const result = (await fn(null, { type: 'MOVE_CURSOR', x: 0.5, y: 0.5 })) as IntentAck;

    expect(result).toEqual({ ok: true });
    expect(handler.calls.length).toBe(1);
    expect(handler.calls[0]).toEqual({ type: 'MOVE_CURSOR', x: 0.5, y: 0.5 });
  });

  it('accepts a valid CLICK with button=LEFT', async () => {
    const handler = makeRecordingHandler();
    const bridge = new IPCBridge(handler);
    bridge.registerIntentHandlers();

    const fn = handlers.get(IPC_INTENT_CHANNELS.CLICK)!;
    const result = (await fn(null, { type: 'CLICK', button: 'LEFT' })) as IntentAck;

    expect(result).toEqual({ ok: true });
    expect(handler.calls[0]).toEqual({ type: 'CLICK', button: 'LEFT' });
  });

  it('accepts an empty-payload Intent (PAUSE_TOGGLE)', async () => {
    const handler = makeRecordingHandler();
    const bridge = new IPCBridge(handler);
    bridge.registerIntentHandlers();

    const fn = handlers.get(IPC_INTENT_CHANNELS.PAUSE_TOGGLE)!;
    const result = (await fn(null, { type: 'PAUSE_TOGGLE' })) as IntentAck;

    expect(result).toEqual({ ok: true });
    expect(handler.calls[0]).toEqual({ type: 'PAUSE_TOGGLE' });
  });
});

// --- Invalid payload -----------------------------------------------------

describe('IPCBridge — invalid payloads', () => {
  it('rejects MOVE_CURSOR with x out of range and does NOT call handler', async () => {
    const handler = makeRecordingHandler();
    const bridge = new IPCBridge(handler);
    bridge.registerIntentHandlers();

    const fn = handlers.get(IPC_INTENT_CHANNELS.MOVE_CURSOR)!;
    const result = (await fn(null, { type: 'MOVE_CURSOR', x: 1.5, y: 0.5 })) as IntentAck;

    expect(result).toEqual({ ok: false, reason: 'invalid_payload' });
    expect(handler.calls.length).toBe(0);
  });

  it('rejects CLICK with button=MIDDLE (not in enum)', async () => {
    const handler = makeRecordingHandler();
    const bridge = new IPCBridge(handler);
    bridge.registerIntentHandlers();

    const fn = handlers.get(IPC_INTENT_CHANNELS.CLICK)!;
    const result = (await fn(null, { type: 'CLICK', button: 'MIDDLE' })) as IntentAck;

    expect(result).toEqual({ ok: false, reason: 'invalid_payload' });
    expect(handler.calls.length).toBe(0);
  });

  it('rejects payload with mismatched type discriminator', async () => {
    const handler = makeRecordingHandler();
    const bridge = new IPCBridge(handler);
    bridge.registerIntentHandlers();

    // Send a CLICK shape onto the MOVE_CURSOR channel — discriminator says
    // CLICK but the channel binding is incidental; what matters is the schema
    // rejects payloads whose `type` doesn't satisfy the discriminated union.
    const fn = handlers.get(IPC_INTENT_CHANNELS.MOVE_CURSOR)!;
    const result = (await fn(null, { type: 'NOT_A_REAL_TYPE', x: 0.5, y: 0.5 })) as IntentAck;

    expect(result).toEqual({ ok: false, reason: 'invalid_payload' });
    expect(handler.calls.length).toBe(0);
  });

  it('rejects null/undefined payload without throwing', async () => {
    const handler = makeRecordingHandler();
    const bridge = new IPCBridge(handler);
    bridge.registerIntentHandlers();

    const fn = handlers.get(IPC_INTENT_CHANNELS.MOVE_CURSOR)!;
    const result = (await fn(null, null)) as IntentAck;

    expect(result).toEqual({ ok: false, reason: 'invalid_payload' });
    expect(handler.calls.length).toBe(0);
  });

  it('catches handler exceptions and returns mode_invariant', async () => {
    const throwingHandler = {
      handleIntent(): IntentAck {
        throw new Error('reducer crash');
      },
    };
    const bridge = new IPCBridge(throwingHandler);
    bridge.registerIntentHandlers();

    const fn = handlers.get(IPC_INTENT_CHANNELS.MOVE_CURSOR)!;
    const result = (await fn(null, { type: 'MOVE_CURSOR', x: 0.5, y: 0.5 })) as IntentAck;

    expect(result).toEqual({ ok: false, reason: 'mode_invariant' });
  });
});

// --- Reverse-channel emitters --------------------------------------------

describe('IPCBridge — reverse-channel emitters', () => {
  it('emitFsmState sends fsm:state with state/previous/reason', () => {
    const bridge = new IPCBridge(makeRecordingHandler());
    // BrowserWindow is mocked, so cast through unknown to satisfy TS.
    bridge.attachWindow(makeFakeWindow() as unknown as Parameters<typeof bridge.attachWindow>[0]);

    bridge.emitFsmState('CURSOR', 'IDLE', 'right_hand_visible');

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(IPC_EVENT_CHANNELS.FSM_STATE, {
      state: 'CURSOR',
      previous: 'IDLE',
      reason: 'right_hand_visible',
    });
  });

  it('emitToast sends toast:show with level/message/durationMs', () => {
    const bridge = new IPCBridge(makeRecordingHandler());
    bridge.attachWindow(makeFakeWindow() as unknown as Parameters<typeof bridge.attachWindow>[0]);

    const toast = { level: 'info' as const, message: 'Hello', durationMs: 2000 };
    bridge.emitToast(toast);

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(IPC_EVENT_CHANNELS.TOAST_SHOW, toast);
  });

  it('emitDictateResult sends dictate:result with success boolean', () => {
    const bridge = new IPCBridge(makeRecordingHandler());
    bridge.attachWindow(makeFakeWindow() as unknown as Parameters<typeof bridge.attachWindow>[0]);

    bridge.emitDictateResult({ success: true });

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(IPC_EVENT_CHANNELS.DICTATE_RESULT, { success: true });
  });

  it('emitSettingsUpdated sends settings:updated wrapped in {settings}', () => {
    const bridge = new IPCBridge(makeRecordingHandler());
    bridge.attachWindow(makeFakeWindow() as unknown as Parameters<typeof bridge.attachWindow>[0]);

    const settings = { mouseSensitivity: 1.5, smoothingBeta: 0.007 };
    bridge.emitSettingsUpdated(settings);

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(IPC_EVENT_CHANNELS.SETTINGS_UPDATED, { settings });
  });

  it('emit* without an attached window is a silent no-op (no throw)', () => {
    const bridge = new IPCBridge(makeRecordingHandler());
    // No attachWindow() call.
    expect(() => bridge.emitFsmState('IDLE', 'IDLE', 'boot')).not.toThrow();
    expect(() => bridge.emitToast({ level: 'info', message: 'x' })).not.toThrow();
    expect(() => bridge.emitDictateResult({ success: false })).not.toThrow();
    expect(() => bridge.emitSettingsUpdated({})).not.toThrow();
    expect(sendSpy).not.toHaveBeenCalled();
  });
});

// --- Privacy assertion (DEC-016 / MUST-S-04 / MUST-S-05) -----------------

describe('IPCBridge — privacy invariants', () => {
  it('emitDictateResult payload has NO transcript/text/content/pcm key', () => {
    const bridge = new IPCBridge(makeRecordingHandler());
    bridge.attachWindow(makeFakeWindow() as unknown as Parameters<typeof bridge.attachWindow>[0]);

    bridge.emitDictateResult({ success: true });
    bridge.emitDictateResult({ success: false, error: 'no_speech' });

    for (const call of sendSpy.mock.calls) {
      const channel = call[0] as string;
      const payload = call[1] as Record<string, unknown>;
      expect(channel).toBe(IPC_EVENT_CHANNELS.DICTATE_RESULT);

      // Sniff the payload for any forbidden key (case-insensitive).
      const forbidden = /transcript|text|content|pcm/i;
      const offendingKeys = Object.keys(payload).filter((k) => forbidden.test(k));
      expect(offendingKeys).toEqual([]);

      // Also sniff stringified values in case some adapter coerced fields.
      const serialized = JSON.stringify(payload);
      // The literal word "transcript" or "pcm" should never appear.
      expect(/transcript/i.test(serialized)).toBe(false);
      expect(/pcm/i.test(serialized)).toBe(false);
    }
  });
});

// --- dispose -------------------------------------------------------------

describe('IPCBridge.dispose', () => {
  it('removes all registered Intent handlers', () => {
    const bridge = new IPCBridge(makeRecordingHandler());
    bridge.registerIntentHandlers();

    expect(handlers.size).toBe(10);

    bridge.dispose();

    expect(handlers.size).toBe(0);
    expect(ipcMainMock.removeHandler).toHaveBeenCalledTimes(10);
  });
});
