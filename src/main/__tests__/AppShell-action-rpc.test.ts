// HandControl — AppShell `action:execute` + `profile:set-active` RPC tests
// (TASK #v2.63, #v2.67, AREA v2-7).
//
// We don't bootstrap the full AppShell (its dep graph is heavy: whisper, nut-js,
// electron, etc.). Instead we mirror the EXACT handler bodies AppShell.ts uses
// — small pure functions — and pin them down with unit tests. This is the
// same pattern AppShell-background.test.ts uses for the v2-4 RPCs.

import { describe, it, expect, vi } from 'vitest';
import { ActionDescriptor } from '@shared/bindings';
import type { ActionDescriptor as ActionDescriptorT } from '@shared/bindings';

// ---------------------------------------------------------------------------
// action:execute handler — mirrors src/main/AppShell.ts inline definition.
// ---------------------------------------------------------------------------

interface FakeExecutor {
  execute: (action: ActionDescriptorT) => Promise<{ ok: boolean; error?: string }>;
}

function makeExecutor(result: { ok: boolean; error?: string } = { ok: true }): FakeExecutor {
  return { execute: vi.fn(async (_a: ActionDescriptorT) => result) };
}

async function executeActionImpl(
  payload: unknown,
  executor: FakeExecutor,
): Promise<{ ok: boolean; error?: string }> {
  const parsed = ActionDescriptor.safeParse(payload);
  if (!parsed.success) {
    // mirrors AppShell — log only field paths, not payload
    return { ok: false, error: 'invalid_payload' };
  }
  return executor.execute(parsed.data);
}

describe('AppShell action:execute RPC (TASK #v2.63)', () => {
  it('valid click payload → calls executor.execute and returns its result', async () => {
    const executor = makeExecutor({ ok: true });
    const action: ActionDescriptorT = { kind: 'click', button: 'LEFT' };
    const res = await executeActionImpl(action, executor);
    expect(res).toEqual({ ok: true });
    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(executor.execute).toHaveBeenCalledWith(action);
  });

  it('valid shortcut payload → forwarded to executor', async () => {
    const executor = makeExecutor({ ok: true });
    const action: ActionDescriptorT = { kind: 'shortcut', keys: ['Ctrl', 'c'] };
    const res = await executeActionImpl(action, executor);
    expect(res).toEqual({ ok: true });
    expect(executor.execute).toHaveBeenCalledWith(action);
  });

  it('valid macro payload → forwarded; depth-bombing is ActionExecutor concern', async () => {
    // The bridge does NOT enforce macro depth; ActionExecutor's depth guard
    // is the authoritative defense. Verify the bridge passes through.
    const executor = makeExecutor({ ok: false, error: 'macro_too_deep' });
    const nested: ActionDescriptorT = {
      kind: 'macro',
      steps: [
        {
          action: {
            kind: 'macro',
            steps: [{ action: { kind: 'click', button: 'LEFT' } }],
          },
        },
      ],
    };
    const res = await executeActionImpl(nested, executor);
    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ ok: false, error: 'macro_too_deep' });
  });

  it('invalid payload (unknown kind) → invalid_payload, executor NOT called', async () => {
    const executor = makeExecutor();
    const res = await executeActionImpl({ kind: 'NOT_A_KIND' }, executor);
    expect(res).toEqual({ ok: false, error: 'invalid_payload' });
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('invalid payload (missing required field) → invalid_payload', async () => {
    const executor = makeExecutor();
    // shortcut requires `keys` array
    const res = await executeActionImpl({ kind: 'shortcut' }, executor);
    expect(res).toEqual({ ok: false, error: 'invalid_payload' });
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('null/undefined payload → invalid_payload', async () => {
    const executor = makeExecutor();
    expect(await executeActionImpl(null, executor)).toEqual({
      ok: false,
      error: 'invalid_payload',
    });
    expect(await executeActionImpl(undefined, executor)).toEqual({
      ok: false,
      error: 'invalid_payload',
    });
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('invalid open_url (non-URL string) → invalid_payload', async () => {
    const executor = makeExecutor();
    const res = await executeActionImpl(
      { kind: 'open_url', url: 'not-a-url' },
      executor,
    );
    expect(res).toEqual({ ok: false, error: 'invalid_payload' });
    expect(executor.execute).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// profile:set-active handler — mirrors src/main/AppShell.ts inline definition.
// ---------------------------------------------------------------------------

interface FakeSettings {
  bindingProfiles: Array<{ id: string; name: string }>;
  activeProfileId: string;
}
interface FakeSettingsStore {
  state: FakeSettings;
  get: () => FakeSettings;
  update: (patch: Partial<FakeSettings>) => FakeSettings;
}

function makeStore(initial: FakeSettings): FakeSettingsStore {
  const state = { ...initial };
  return {
    state,
    get: () => state,
    update: vi.fn((patch: Partial<FakeSettings>) => {
      Object.assign(state, patch);
      return state;
    }),
  };
}

function setActiveProfileImpl(
  id: unknown,
  store: FakeSettingsStore,
): { ok: boolean; error?: string } {
  if (typeof id !== 'string' || id.length === 0) {
    return { ok: false, error: 'invalid_id' };
  }
  const settings = store.get();
  const exists = settings.bindingProfiles.some((p) => p.id === id);
  if (!exists) {
    return { ok: false, error: 'profile_not_found' };
  }
  store.update({ activeProfileId: id });
  return { ok: true };
}

describe('AppShell profile:set-active RPC (TASK #v2.67)', () => {
  it('valid id matching a profile → ok, settings.activeProfileId updated', () => {
    const store = makeStore({
      bindingProfiles: [
        { id: 'p1', name: 'Default' },
        { id: 'p2', name: 'Gaming' },
      ],
      activeProfileId: 'p1',
    });
    const res = setActiveProfileImpl('p2', store);
    expect(res).toEqual({ ok: true });
    expect(store.update).toHaveBeenCalledWith({ activeProfileId: 'p2' });
    expect(store.state.activeProfileId).toBe('p2');
  });

  it('id not in profiles → ok:false, error:profile_not_found, no update', () => {
    const store = makeStore({
      bindingProfiles: [{ id: 'p1', name: 'Default' }],
      activeProfileId: 'p1',
    });
    const res = setActiveProfileImpl('does-not-exist', store);
    expect(res).toEqual({ ok: false, error: 'profile_not_found' });
    expect(store.update).not.toHaveBeenCalled();
    expect(store.state.activeProfileId).toBe('p1');
  });

  it('non-string id → ok:false, error:invalid_id', () => {
    const store = makeStore({
      bindingProfiles: [{ id: 'p1', name: 'D' }],
      activeProfileId: 'p1',
    });
    expect(setActiveProfileImpl(42, store)).toEqual({ ok: false, error: 'invalid_id' });
    expect(setActiveProfileImpl(null, store)).toEqual({ ok: false, error: 'invalid_id' });
    expect(setActiveProfileImpl(undefined, store)).toEqual({ ok: false, error: 'invalid_id' });
    expect(setActiveProfileImpl({}, store)).toEqual({ ok: false, error: 'invalid_id' });
    expect(store.update).not.toHaveBeenCalled();
  });

  it('empty string id → ok:false, error:invalid_id', () => {
    const store = makeStore({
      bindingProfiles: [{ id: 'p1', name: 'D' }],
      activeProfileId: 'p1',
    });
    expect(setActiveProfileImpl('', store)).toEqual({ ok: false, error: 'invalid_id' });
    expect(store.update).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// SET_CONTROL_SOURCE handler — mirrors src/main/AppShell.ts. Bug A fix:
// when source flips MOUSE→HAND we must (1) snap the cursor monitor's baseline
// to the OS cursor's CURRENT pixel, and (2) open a 1500 ms one-shot extended
// settle window so the next monitor tick doesn't immediately re-flip back.
// ---------------------------------------------------------------------------

interface FakeControlState {
  source: 'HAND' | 'MOUSE';
  getSource: () => 'HAND' | 'MOUSE';
  setSource: (s: 'HAND' | 'MOUSE', reason: string) => boolean;
}
interface FakeCursorMonitor {
  noteHandControlMove: (x: number, y: number) => void;
  extendSettleOnce: (ms: number) => void;
}

function makeControlState(initial: 'HAND' | 'MOUSE'): FakeControlState {
  const state = { source: initial };
  return {
    get source() {
      return state.source;
    },
    set source(v) {
      state.source = v;
    },
    getSource: vi.fn(() => state.source),
    setSource: vi.fn((s: 'HAND' | 'MOUSE', _reason: string) => {
      if (state.source === s) return false;
      state.source = s;
      return true;
    }),
  };
}

function setControlSourceImpl(
  source: unknown,
  controlState: FakeControlState,
  cursorMonitor: FakeCursorMonitor,
  getCursor: () => { x: number; y: number },
): { ok: boolean } {
  if (source !== 'HAND' && source !== 'MOUSE') {
    return { ok: false };
  }
  const previousSource = controlState.getSource();
  const changed = controlState.setSource(source, 'rpc');
  if (changed && source === 'HAND' && previousSource === 'MOUSE') {
    try {
      const cur = getCursor();
      cursorMonitor.noteHandControlMove(cur.x, cur.y);
    } catch {
      // mirrors AppShell — defensive when screen is unavailable
    }
    cursorMonitor.extendSettleOnce(1500);
  }
  return { ok: true };
}

describe('AppShell SET_CONTROL_SOURCE RPC (Bug A — DoublePinchReclaim)', () => {
  it('MOUSE → HAND: snaps cursor monitor baseline AND extends settle by 1500ms', () => {
    const cs = makeControlState('MOUSE');
    const monitor: FakeCursorMonitor = {
      noteHandControlMove: vi.fn(),
      extendSettleOnce: vi.fn(),
    };
    const getCursor = vi.fn(() => ({ x: 1234, y: 567 }));
    const res = setControlSourceImpl('HAND', cs, monitor, getCursor);
    expect(res).toEqual({ ok: true });
    expect(monitor.noteHandControlMove).toHaveBeenCalledTimes(1);
    expect(monitor.noteHandControlMove).toHaveBeenCalledWith(1234, 567);
    expect(monitor.extendSettleOnce).toHaveBeenCalledTimes(1);
    expect(monitor.extendSettleOnce).toHaveBeenCalledWith(1500);
  });

  it('HAND → HAND (idempotent): does NOT re-arm baseline or extended settle', () => {
    const cs = makeControlState('HAND');
    const monitor: FakeCursorMonitor = {
      noteHandControlMove: vi.fn(),
      extendSettleOnce: vi.fn(),
    };
    const getCursor = vi.fn(() => ({ x: 1, y: 2 }));
    const res = setControlSourceImpl('HAND', cs, monitor, getCursor);
    expect(res).toEqual({ ok: true });
    expect(monitor.noteHandControlMove).not.toHaveBeenCalled();
    expect(monitor.extendSettleOnce).not.toHaveBeenCalled();
  });

  it('HAND → MOUSE: does NOT call noteHandControlMove or extendSettleOnce', () => {
    const cs = makeControlState('HAND');
    const monitor: FakeCursorMonitor = {
      noteHandControlMove: vi.fn(),
      extendSettleOnce: vi.fn(),
    };
    const getCursor = vi.fn(() => ({ x: 0, y: 0 }));
    const res = setControlSourceImpl('MOUSE', cs, monitor, getCursor);
    expect(res).toEqual({ ok: true });
    expect(monitor.noteHandControlMove).not.toHaveBeenCalled();
    expect(monitor.extendSettleOnce).not.toHaveBeenCalled();
  });

  it('invalid source → ok:false, no monitor calls', () => {
    const cs = makeControlState('MOUSE');
    const monitor: FakeCursorMonitor = {
      noteHandControlMove: vi.fn(),
      extendSettleOnce: vi.fn(),
    };
    const getCursor = vi.fn(() => ({ x: 0, y: 0 }));
    expect(setControlSourceImpl('NOPE', cs, monitor, getCursor)).toEqual({ ok: false });
    expect(setControlSourceImpl(null, cs, monitor, getCursor)).toEqual({ ok: false });
    expect(setControlSourceImpl(undefined, cs, monitor, getCursor)).toEqual({ ok: false });
    expect(monitor.noteHandControlMove).not.toHaveBeenCalled();
    expect(monitor.extendSettleOnce).not.toHaveBeenCalled();
  });

  it('MOUSE → HAND: still extends settle even if getCursor throws', () => {
    const cs = makeControlState('MOUSE');
    const monitor: FakeCursorMonitor = {
      noteHandControlMove: vi.fn(),
      extendSettleOnce: vi.fn(),
    };
    const getCursor = vi.fn(() => {
      throw new Error('screen not ready');
    });
    const res = setControlSourceImpl('HAND', cs, monitor, getCursor);
    expect(res).toEqual({ ok: true });
    expect(monitor.noteHandControlMove).not.toHaveBeenCalled();
    expect(monitor.extendSettleOnce).toHaveBeenCalledWith(1500);
  });
});
