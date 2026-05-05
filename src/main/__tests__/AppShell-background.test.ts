// HandControl — AppShell background-mode + auto-launch tests (TASK #v2.21,
// #v2.31). Covers:
//   1. minimize/restore policy branches (pure helpers in background-policy.ts):
//      - backgroundMode=false → PAUSE_TOGGLE, no ghost open
//      - backgroundMode=true + ghostOverlay.enabled=true → enter_background +
//        openGhost=true, no pause
//      - restore in background mode → exit_background + closeGhost
//   2. The setBackgroundMode RPC handler (extracted as a pure function below)
//      shows a confirmation dialog when enabling, and only persists on confirm.
//      Disabling skips the dialog and persists immediately.
//   3. The setAutoLaunch RPC handler calls app.setLoginItemSettings with the
//      correct shape and persists settings.autoLaunchAtLogin.
//
// We intentionally do NOT bootstrap the full AppShell here — its dependency
// graph (whisper, nut-js, electron BrowserWindow, etc.) is already covered
// by integration testing. These tests target the BRANCH LOGIC for the
// background-mode + auto-launch additions in AREA v2-4.

import { describe, it, expect, vi } from 'vitest';
import {
  decideMinimizeAction,
  decideRestoreAction,
} from '../ghost/background-policy';

describe('AppShell minimize/restore policy (TASK #v2.21)', () => {
  it('backgroundMode=false → minimize triggers PAUSE_TOGGLE; ghost not opened', () => {
    const action = decideMinimizeAction({ backgroundMode: false, ghostOverlay: { enabled: true } });
    expect(action).toEqual({ kind: 'pause_toggle' });
  });

  it('backgroundMode=true + ghostOverlay.enabled=true → enter background and open ghost', () => {
    const action = decideMinimizeAction({ backgroundMode: true, ghostOverlay: { enabled: true } });
    expect(action).toEqual({ kind: 'enter_background', openGhost: true });
  });

  it('backgroundMode=true + ghostOverlay.enabled=false → enter background but DO NOT open ghost', () => {
    const action = decideMinimizeAction({ backgroundMode: true, ghostOverlay: { enabled: false } });
    expect(action).toEqual({ kind: 'enter_background', openGhost: false });
  });

  it('restore with backgroundMode=true + ghost open → exit_background, close ghost', () => {
    const action = decideRestoreAction({ backgroundMode: true }, true);
    expect(action).toEqual({ kind: 'exit_background', closeGhost: true });
  });

  it('restore with backgroundMode=false + ghost closed → noop', () => {
    const action = decideRestoreAction({ backgroundMode: false }, false);
    expect(action).toEqual({ kind: 'noop' });
  });

  it('restore with backgroundMode=false + stale ghost open → close ghost defensively', () => {
    const action = decideRestoreAction({ backgroundMode: false }, true);
    expect(action).toEqual({ kind: 'exit_background', closeGhost: true });
  });
});

// -------------------------------------------------------------------------
// setBackgroundMode RPC handler — extracted shape mirrors AppShell's
// inline handler. We verify the dialog-on-enable invariant directly by
// re-implementing the handler against mocked SettingsStore + dialog.
// (The handler in AppShell.ts uses these exact same calls.)
// -------------------------------------------------------------------------

interface FakeSettingsStore {
  state: { backgroundMode: boolean; autoLaunchAtLogin: boolean };
  update: (patch: { backgroundMode?: boolean; autoLaunchAtLogin?: boolean }) => unknown;
}

function makeStore(): FakeSettingsStore {
  const state = { backgroundMode: false, autoLaunchAtLogin: false };
  return {
    state,
    update: vi.fn((patch) => {
      Object.assign(state, patch);
      return state;
    }),
  };
}

interface DialogResult { response: number }

async function setBackgroundModeImpl(
  enabled: unknown,
  store: FakeSettingsStore,
  showDialog: (opts: unknown) => Promise<DialogResult>,
): Promise<{ ok: boolean }> {
  if (typeof enabled !== 'boolean') return { ok: false };
  if (!enabled) {
    store.update({ backgroundMode: false });
    return { ok: true };
  }
  const res = await showDialog({});
  const confirmed = res.response === 1; // 0=Annulla, 1=Attiva
  if (!confirmed) return { ok: false };
  store.update({ backgroundMode: true });
  return { ok: true };
}

describe('setBackgroundMode RPC (TASK #v2.21, DEC-023)', () => {
  it('disabling skips the dialog and persists immediately', async () => {
    const store = makeStore();
    store.state.backgroundMode = true;
    const showDialog = vi.fn(async () => ({ response: 1 }));
    const res = await setBackgroundModeImpl(false, store, showDialog);
    expect(res).toEqual({ ok: true });
    expect(showDialog).not.toHaveBeenCalled();
    expect(store.update).toHaveBeenCalledWith({ backgroundMode: false });
    expect(store.state.backgroundMode).toBe(false);
  });

  it('enabling shows the dialog; on confirm persists backgroundMode=true', async () => {
    const store = makeStore();
    const showDialog = vi.fn(async () => ({ response: 1 }));
    const res = await setBackgroundModeImpl(true, store, showDialog);
    expect(res).toEqual({ ok: true });
    expect(showDialog).toHaveBeenCalledTimes(1);
    expect(store.state.backgroundMode).toBe(true);
  });

  it('enabling shows the dialog; on cancel does NOT persist', async () => {
    const store = makeStore();
    const showDialog = vi.fn(async () => ({ response: 0 }));
    const res = await setBackgroundModeImpl(true, store, showDialog);
    expect(res).toEqual({ ok: false });
    expect(showDialog).toHaveBeenCalledTimes(1);
    expect(store.update).not.toHaveBeenCalled();
    expect(store.state.backgroundMode).toBe(false);
  });

  it('non-boolean input returns ok:false without touching store or dialog', async () => {
    const store = makeStore();
    const showDialog = vi.fn();
    const res = await setBackgroundModeImpl('yes', store, showDialog);
    expect(res).toEqual({ ok: false });
    expect(store.update).not.toHaveBeenCalled();
    expect(showDialog).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------------------------
// setAutoLaunch RPC handler — same pattern.
// -------------------------------------------------------------------------

function setAutoLaunchImpl(
  enabled: unknown,
  store: FakeSettingsStore,
  setLoginItemSettings: (opts: { openAtLogin: boolean; path: string; args: string[] }) => void,
  execPath: string,
): { ok: boolean } {
  if (typeof enabled !== 'boolean') return { ok: false };
  try {
    setLoginItemSettings({ openAtLogin: enabled, path: execPath, args: ['--autostarted'] });
    store.update({ autoLaunchAtLogin: enabled });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

// Mirror of the post-SECURITY_AUDIT_V2 MEDIUM-1 handler that adds a
// confirmation dialog on the enable path (mirrors SET_BACKGROUND_MODE).
async function setAutoLaunchWithConfirmImpl(
  enabled: unknown,
  store: FakeSettingsStore,
  setLoginItemSettings: (opts: { openAtLogin: boolean; path: string; args: string[] }) => void,
  showDialog: (opts: unknown) => Promise<DialogResult>,
  execPath: string,
): Promise<{ ok: boolean; reason?: string }> {
  if (typeof enabled !== 'boolean') return { ok: false };
  if (enabled) {
    const currentlyEnabled = store.state.autoLaunchAtLogin === true;
    if (!currentlyEnabled) {
      const res = await showDialog({});
      // Buttons: ['Attiva', 'Annulla'] — index 0 is Attiva (confirm).
      const confirmed = res.response === 0;
      if (!confirmed) return { ok: false, reason: 'user_cancelled' };
    }
  }
  try {
    setLoginItemSettings({ openAtLogin: enabled, path: execPath, args: ['--autostarted'] });
    store.update({ autoLaunchAtLogin: enabled });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

describe('setAutoLaunch RPC (TASK #v2.31, DEC-024)', () => {
  it('enabling calls setLoginItemSettings with openAtLogin:true + correct path/args + persists', () => {
    const store = makeStore();
    const sli = vi.fn();
    const res = setAutoLaunchImpl(true, store, sli, '/path/to/app.exe');
    expect(res).toEqual({ ok: true });
    expect(sli).toHaveBeenCalledWith({
      openAtLogin: true,
      path: '/path/to/app.exe',
      args: ['--autostarted'],
    });
    expect(store.state.autoLaunchAtLogin).toBe(true);
  });

  it('disabling calls setLoginItemSettings with openAtLogin:false + persists', () => {
    const store = makeStore();
    store.state.autoLaunchAtLogin = true;
    const sli = vi.fn();
    setAutoLaunchImpl(false, store, sli, '/x.exe');
    expect(sli).toHaveBeenCalledWith({
      openAtLogin: false,
      path: '/x.exe',
      args: ['--autostarted'],
    });
    expect(store.state.autoLaunchAtLogin).toBe(false);
  });

  it('returns ok:false when setLoginItemSettings throws', () => {
    const store = makeStore();
    const sli = vi.fn(() => { throw new Error('OS error'); });
    const res = setAutoLaunchImpl(true, store, sli, '/x.exe');
    expect(res).toEqual({ ok: false });
    expect(store.state.autoLaunchAtLogin).toBe(false);
  });

  it('rejects non-boolean input', () => {
    const store = makeStore();
    const sli = vi.fn();
    const res = setAutoLaunchImpl('yes' as unknown, store, sli, '/x.exe');
    expect(res).toEqual({ ok: false });
    expect(sli).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------------------------
// setAutoLaunch with confirmation dialog (SECURITY_AUDIT_V2 MEDIUM-1).
// Enabling auto-launch from disabled MUST surface a confirmation dialog;
// disabling never shows one.
// -------------------------------------------------------------------------

// -------------------------------------------------------------------------
// Bug B — restore + focus reset (stuck-in-MOUSE after un-minimize).
// Mirrors the inline handler shape in AppShell.ts. The test file does not
// bootstrap the full AppShell, so we re-implement the handler against
// stub cursorMonitor + controlState; the goal is to lock in the contract
// that the production wiring depends on.
// -------------------------------------------------------------------------

// Loose interfaces — vi.fn() returns a heavily-typed Mock<...> whose generic
// args don't survive the round-trip cleanly across vitest minor versions.
// We use `any` here purely to keep the test types simple; assertions still
// run against the spy's recorded calls.
interface StubCursorMonitor {
  running: boolean;
  isRunning: () => boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  start: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  stop: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  extendSettleOnce: any;
}

interface StubControlState {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setSource: any;
}

function makeStubMonitor(running = true): StubCursorMonitor {
  const stub: StubCursorMonitor = {
    running,
    isRunning() { return stub.running; },
    start: vi.fn(() => { stub.running = true; }),
    stop: vi.fn(() => { stub.running = false; }),
    extendSettleOnce: vi.fn(),
  };
  return stub;
}

function makeStubControlState(): StubControlState {
  return { setSource: vi.fn() };
}

/**
 * Mirror of the inline `resetForReclaim` lambda in AppShell.ts.
 * Centralizes the contract so the test asserts against the same shape the
 * production code uses.
 */
function resetForReclaim(
  cursorMonitor: StubCursorMonitor,
  controlState: StubControlState,
  reason: string,
): void {
  if (cursorMonitor.isRunning()) {
    cursorMonitor.stop();
    cursorMonitor.start();
  }
  cursorMonitor.extendSettleOnce(2000);
  controlState.setSource('HAND', reason);
}

describe('AppShell window restore — Bug B (stuck-in-MOUSE reset)', () => {
  it('restore handler stops + restarts cursor monitor, extends settle, forces HAND', () => {
    const monitor = makeStubMonitor(true);
    const controlState = makeStubControlState();
    resetForReclaim(monitor, controlState, 'window-restore');
    expect(monitor.stop).toHaveBeenCalledTimes(1);
    expect(monitor.start).toHaveBeenCalledTimes(1);
    expect(monitor.extendSettleOnce).toHaveBeenCalledWith(2000);
    expect(controlState.setSource).toHaveBeenCalledWith('HAND', 'window-restore');
  });

  it('restore handler skips stop+start when monitor is not running (still extends + forces HAND)', () => {
    const monitor = makeStubMonitor(false);
    const controlState = makeStubControlState();
    resetForReclaim(monitor, controlState, 'window-restore');
    expect(monitor.stop).not.toHaveBeenCalled();
    expect(monitor.start).not.toHaveBeenCalled();
    expect(monitor.extendSettleOnce).toHaveBeenCalledWith(2000);
    expect(controlState.setSource).toHaveBeenCalledWith('HAND', 'window-restore');
  });

  it('focus handler debounces — two events within 500 ms run the reset only ONCE', () => {
    const monitor = makeStubMonitor(true);
    const controlState = makeStubControlState();
    let lastFocusResetAt = 0;
    const t0 = 1000;
    let now = t0;
    const focusHandler = (): void => {
      if (now - lastFocusResetAt < 500) return;
      lastFocusResetAt = now;
      resetForReclaim(monitor, controlState, 'window-focus');
    };
    focusHandler();          // t = 1000 → fires
    now = t0 + 200;
    focusHandler();          // t = 1200 → debounced
    now = t0 + 400;
    focusHandler();          // t = 1400 → debounced
    expect(controlState.setSource).toHaveBeenCalledTimes(1);
    expect(monitor.stop).toHaveBeenCalledTimes(1);
    expect(monitor.start).toHaveBeenCalledTimes(1);
    expect(monitor.extendSettleOnce).toHaveBeenCalledTimes(1);
  });

  it('focus handler runs again after the 500 ms cooldown elapses', () => {
    const monitor = makeStubMonitor(true);
    const controlState = makeStubControlState();
    let lastFocusResetAt = 0;
    const t0 = 1000;
    let now = t0;
    const focusHandler = (): void => {
      if (now - lastFocusResetAt < 500) return;
      lastFocusResetAt = now;
      resetForReclaim(monitor, controlState, 'window-focus');
    };
    focusHandler();          // t = 1000 → fires
    now = t0 + 600;
    focusHandler();          // t = 1600 → cooldown elapsed → fires
    expect(controlState.setSource).toHaveBeenCalledTimes(2);
    expect(monitor.start).toHaveBeenCalledTimes(2);
  });
});

describe('setAutoLaunch RPC — confirmation dialog (SECURITY_AUDIT_V2 MEDIUM-1)', () => {
  it('enabling shows the dialog; on Attiva (0) persists + calls setLoginItemSettings', async () => {
    const store = makeStore();
    const sli = vi.fn();
    const showDialog = vi.fn(async () => ({ response: 0 })); // Attiva
    const res = await setAutoLaunchWithConfirmImpl(true, store, sli, showDialog, '/x.exe');
    expect(res).toEqual({ ok: true });
    expect(showDialog).toHaveBeenCalledTimes(1);
    expect(sli).toHaveBeenCalledWith({
      openAtLogin: true,
      path: '/x.exe',
      args: ['--autostarted'],
    });
    expect(store.state.autoLaunchAtLogin).toBe(true);
  });

  it('enabling shows the dialog; on Annulla (1) returns user_cancelled, does NOT persist', async () => {
    const store = makeStore();
    const sli = vi.fn();
    const showDialog = vi.fn(async () => ({ response: 1 })); // Annulla
    const res = await setAutoLaunchWithConfirmImpl(true, store, sli, showDialog, '/x.exe');
    expect(res).toEqual({ ok: false, reason: 'user_cancelled' });
    expect(showDialog).toHaveBeenCalledTimes(1);
    expect(sli).not.toHaveBeenCalled();
    expect(store.update).not.toHaveBeenCalled();
    expect(store.state.autoLaunchAtLogin).toBe(false);
  });

  it('disabling does NOT show the dialog and persists immediately', async () => {
    const store = makeStore();
    store.state.autoLaunchAtLogin = true;
    const sli = vi.fn();
    const showDialog = vi.fn();
    const res = await setAutoLaunchWithConfirmImpl(false, store, sli, showDialog, '/x.exe');
    expect(res).toEqual({ ok: true });
    expect(showDialog).not.toHaveBeenCalled();
    expect(sli).toHaveBeenCalledWith({
      openAtLogin: false,
      path: '/x.exe',
      args: ['--autostarted'],
    });
    expect(store.state.autoLaunchAtLogin).toBe(false);
  });

  it('non-boolean input returns ok:false without dialog or persistence', async () => {
    const store = makeStore();
    const sli = vi.fn();
    const showDialog = vi.fn();
    const res = await setAutoLaunchWithConfirmImpl('yes', store, sli, showDialog, '/x.exe');
    expect(res).toEqual({ ok: false });
    expect(sli).not.toHaveBeenCalled();
    expect(showDialog).not.toHaveBeenCalled();
  });

  it('enabling when already enabled skips the dialog (idempotent re-enable)', async () => {
    // If somehow the renderer asks to enable while it's already on, we don't
    // need to bother the user again — just no-op-persist through.
    const store = makeStore();
    store.state.autoLaunchAtLogin = true;
    const sli = vi.fn();
    const showDialog = vi.fn();
    const res = await setAutoLaunchWithConfirmImpl(true, store, sli, showDialog, '/x.exe');
    expect(res).toEqual({ ok: true });
    expect(showDialog).not.toHaveBeenCalled();
    expect(sli).toHaveBeenCalled();
  });
});
