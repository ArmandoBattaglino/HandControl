// HandControl — SettingsPanel smoke tests (TASK #54/#55).
//
// vitest pure-node — we install a minimal DOM (document/window stubs) and
// stub out the './settings.css' import via vi.mock so the panel renders
// without needing a CSS loader.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock the CSS side-effect import so vitest doesn't try to parse CSS.
vi.mock('../settings/settings.css', () => ({}));

// ---------------------------------------------------------------------------
// Lightweight DOM
// ---------------------------------------------------------------------------

class FakeNode {
  parentNode: FakeNode | null = null;
  children: FakeNode[] = [];
  tagName = '';
  id = '';
  className = '';
  textContent = '';
  innerHTML = '';
  style: Record<string, string> = {};
  type = '';
  value = '';
  min = '';
  max = '';
  step = '';
  checked = false;
  disabled = false;
  selected = false;
  htmlFor = '';
  // Listeners
  private listeners: Record<string, Array<(e: unknown) => void>> = {};
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  appendChild(child: FakeNode): FakeNode {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeNode): void {
    const i = this.children.indexOf(child);
    if (i >= 0) {
      this.children.splice(i, 1);
      child.parentNode = null;
    }
  }
  addEventListener(type: string, cb: (e: unknown) => void): void {
    (this.listeners[type] ??= []).push(cb);
  }
  removeEventListener(type: string, cb: (e: unknown) => void): void {
    const arr = this.listeners[type];
    if (!arr) return;
    const i = arr.indexOf(cb);
    if (i >= 0) arr.splice(i, 1);
  }
  dispatch(type: string, ev: unknown = {}): void {
    const arr = this.listeners[type] ?? [];
    for (const cb of arr) cb(ev);
  }
  querySelector(selector: string): FakeNode | null {
    const m = /option\[value="([^"]+)"\]/.exec(selector);
    if (m) {
      const want = m[1];
      const found = this.findDeep((n) => n.tagName === 'OPTION' && n.value === want);
      return found;
    }
    return null;
  }
  findDeep(pred: (n: FakeNode) => boolean): FakeNode | null {
    if (pred(this)) return this;
    for (const c of this.children) {
      const r = c.findDeep(pred);
      if (r) return r;
    }
    return null;
  }
  findById(id: string): FakeNode | null {
    return this.findDeep((n) => n.id === id);
  }
  findAll(pred: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode): void => {
      if (pred(n)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(this);
    return out;
  }
}

let docBody: FakeNode;

function installDom(): void {
  docBody = new FakeNode('body');
  const w = globalThis as unknown as Record<string, unknown>;
  w.document = {
    body: docBody,
    createElement: vi.fn((tag: string) => new FakeNode(tag)),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  w.window = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SettingsPanel', () => {
  beforeEach(() => {
    vi.resetModules();
    installDom();
  });

  afterEach(() => {
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { window?: unknown }).window;
  });

  function makeDeps() {
    const initial = {
      model: 'base' as const,
      modelDownloadedSmall: false,
      backgroundMode: false,
      pausedByDefault: false,
      clickSoundVolume: 0.3,
      filter: { mincutoff: 1.0, beta: 0.007, dcutoff: 1.0 },
      pinchThreshold: 0.05,
      panicHotkey: 'Escape',
      schemaVersion: 1,
    };
    return {
      initial,
      getSettings: vi.fn(async () => ({ ...initial })),
      setSettings: vi.fn(async (patch: unknown) => patch),
      downloadModel: vi.fn(async () => undefined),
      onSettingsUpdated: vi.fn(() => () => undefined),
    };
  }

  it('mounts the panel with all expected fields when toggled open', async () => {
    const { toggleSettingsPanel, isPanelOpen } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    expect(isPanelOpen()).toBe(false);
    await toggleSettingsPanel(deps);
    expect(deps.getSettings).toHaveBeenCalledTimes(1);
    expect(isPanelOpen()).toBe(true);

    // Backdrop mounted
    const backdrop = docBody.findById('hc-settings-backdrop');
    expect(backdrop).not.toBeNull();
    // Form fields present
    expect(backdrop!.findById('hc-set-model')).not.toBeNull();
    expect(backdrop!.findById('hc-set-bg')).not.toBeNull();
    expect(backdrop!.findById('hc-set-paused')).not.toBeNull();
    expect(backdrop!.findById('hc-set-volume')).not.toBeNull();
    expect(backdrop!.findById('hc-set-pinch')).not.toBeNull();
    expect(backdrop!.findById('hc-set-mincutoff')).not.toBeNull();
    expect(backdrop!.findById('hc-set-beta')).not.toBeNull();
    expect(backdrop!.findById('hc-cancel')).not.toBeNull();
    expect(backdrop!.findById('hc-save')).not.toBeNull();
  });

  it('toggles closed on second invocation', async () => {
    const { toggleSettingsPanel, isPanelOpen } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    await toggleSettingsPanel(deps);
    expect(isPanelOpen()).toBe(true);
    await toggleSettingsPanel(deps);
    expect(isPanelOpen()).toBe(false);
  });

  it('Save calls setSettings with the edited draft and closes the panel', async () => {
    const { toggleSettingsPanel, isPanelOpen } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    await toggleSettingsPanel(deps);
    const backdrop = docBody.findById('hc-settings-backdrop')!;

    // Edit the click-volume slider
    const volume = backdrop.findById('hc-set-volume')! as FakeNode;
    volume.value = '0.85';
    volume.dispatch('input');

    // Toggle the bg checkbox
    const bg = backdrop.findById('hc-set-bg')! as FakeNode;
    bg.checked = true;
    bg.dispatch('change');

    // Click save
    const save = backdrop.findById('hc-save')! as FakeNode;
    save.dispatch('click');

    // setSettings is async — wait a tick.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(deps.setSettings).toHaveBeenCalledTimes(1);
    const patch = deps.setSettings.mock.calls[0]![0] as { clickSoundVolume: number; backgroundMode: boolean };
    expect(patch.clickSoundVolume).toBeCloseTo(0.85, 5);
    expect(patch.backgroundMode).toBe(true);
    expect(isPanelOpen()).toBe(false);
  });

  it('Cancel closes the panel without calling setSettings', async () => {
    const { toggleSettingsPanel, isPanelOpen } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    await toggleSettingsPanel(deps);
    const backdrop = docBody.findById('hc-settings-backdrop')!;
    const cancel = backdrop.findById('hc-cancel')! as FakeNode;
    cancel.dispatch('click');
    expect(deps.setSettings).not.toHaveBeenCalled();
    expect(isPanelOpen()).toBe(false);
  });

  it('Download button calls downloadModel("small") and updates UI on success', async () => {
    const { toggleSettingsPanel } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    await toggleSettingsPanel(deps);
    const backdrop = docBody.findById('hc-settings-backdrop')!;
    const dl = backdrop.findAll((n) => n.tagName === 'BUTTON' && /Download/i.test(n.textContent))[0]! as FakeNode;
    dl.dispatch('click');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.downloadModel).toHaveBeenCalledWith('small');
  });

  // -------------------------------------------------------------------------
  // Calibration section (TASK #v2.17)
  // -------------------------------------------------------------------------

  it('renders the "Ricalibra mani" button with last-calibration text', async () => {
    const { toggleSettingsPanel } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    await toggleSettingsPanel(deps);
    const backdrop = docBody.findById('hc-settings-backdrop')!;
    const btn = backdrop.findById('hc-cal-recalibrate');
    expect(btn).not.toBeNull();
    const last = backdrop.findById('hc-cal-last');
    expect(last).not.toBeNull();
    // No calibration → "mai"
    expect(last!.textContent).toMatch(/mai/);
  });

  it('clicking "Ricalibra mani" closes the panel and fires onStartCalibration', async () => {
    const { toggleSettingsPanel, isPanelOpen } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    const onStart = vi.fn();
    await toggleSettingsPanel({ ...deps, onStartCalibration: onStart });
    const backdrop = docBody.findById('hc-settings-backdrop')!;
    const btn = backdrop.findById('hc-cal-recalibrate')! as FakeNode;
    btn.dispatch('click');
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(isPanelOpen()).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Background & Overlay section (TASK #v2.29)
  // -------------------------------------------------------------------------

  it('renders the Background & Overlay section with bg toggle, autoLaunch toggle, and ghost sub-controls', async () => {
    const { toggleSettingsPanel } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    await toggleSettingsPanel(deps);
    const backdrop = docBody.findById('hc-settings-backdrop')!;
    expect(backdrop.findById('hc-set-bgmode')).not.toBeNull();
    expect(backdrop.findById('hc-set-autolaunch')).not.toBeNull();
    expect(backdrop.findById('hc-set-ghost-enabled')).not.toBeNull();
    expect(backdrop.findById('hc-set-ghost-opacity')).not.toBeNull();
    expect(backdrop.findById('hc-set-ghost-w')).not.toBeNull();
    expect(backdrop.findById('hc-set-ghost-h')).not.toBeNull();
    expect(backdrop.findById('hc-set-ghost-camera')).not.toBeNull();
    expect(backdrop.findById('hc-set-ghost-skeleton')).not.toBeNull();
    expect(backdrop.findById('hc-set-ghost-state')).not.toBeNull();
  });

  it('toggling backgroundMode → calls setBackgroundMode RPC; on cancel reverts the checkbox', async () => {
    const { toggleSettingsPanel } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    const setBackgroundMode = vi.fn(async () => ({ ok: false })); // user cancelled
    await toggleSettingsPanel({ ...deps, setBackgroundMode });
    const backdrop = docBody.findById('hc-settings-backdrop')!;
    const bg = backdrop.findById('hc-set-bgmode')! as FakeNode;
    bg.checked = true;
    bg.dispatch('change');
    await new Promise((r) => setTimeout(r, 0));
    expect(setBackgroundMode).toHaveBeenCalledWith(true);
    // Reverted because RPC returned ok:false
    expect(bg.checked).toBe(false);
  });

  it('toggling backgroundMode → calls setBackgroundMode RPC; on confirm leaves checkbox checked', async () => {
    const { toggleSettingsPanel } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    const setBackgroundMode = vi.fn(async () => ({ ok: true }));
    await toggleSettingsPanel({ ...deps, setBackgroundMode });
    const backdrop = docBody.findById('hc-settings-backdrop')!;
    const bg = backdrop.findById('hc-set-bgmode')! as FakeNode;
    bg.checked = true;
    bg.dispatch('change');
    await new Promise((r) => setTimeout(r, 0));
    expect(setBackgroundMode).toHaveBeenCalledWith(true);
    expect(bg.checked).toBe(true);
  });

  it('toggling autoLaunch fires the setAutoLaunch RPC', async () => {
    const { toggleSettingsPanel } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    const setAutoLaunch = vi.fn(async () => ({ ok: true }));
    await toggleSettingsPanel({ ...deps, setAutoLaunch });
    const backdrop = docBody.findById('hc-settings-backdrop')!;
    const al = backdrop.findById('hc-set-autolaunch')! as FakeNode;
    al.checked = true;
    al.dispatch('change');
    await new Promise((r) => setTimeout(r, 0));
    expect(setAutoLaunch).toHaveBeenCalledWith(true);
  });

  // -------------------------------------------------------------------------
  // Feedback cursore & click section (TASK #v2.43, AREA v2-5 Feature 3-bis)
  // -------------------------------------------------------------------------

  it('renders the Feedback section with master toggle, effects, sound, and 5 color pickers', async () => {
    const { toggleSettingsPanel } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    await toggleSettingsPanel(deps);
    const backdrop = docBody.findById('hc-settings-backdrop')!;
    expect(backdrop.findById('hc-set-fb-enabled')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-ring')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-trail')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-aura')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-ripple')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-flash')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-sound')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-color-left')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-color-right')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-color-drag')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-color-copy')).not.toBeNull();
    expect(backdrop.findById('hc-set-fb-color-paste')).not.toBeNull();
  });

  it('color pickers populated with the default palette when settings omit cursorFeedback', async () => {
    const { toggleSettingsPanel } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    await toggleSettingsPanel(deps);
    const backdrop = docBody.findById('hc-settings-backdrop')!;
    const left = backdrop.findById('hc-set-fb-color-left') as FakeNode;
    const paste = backdrop.findById('hc-set-fb-color-paste') as FakeNode;
    expect(left.value.toUpperCase()).toBe('#00E5FF');
    expect(paste.value.toUpperCase()).toBe('#B85CFF');
  });

  it('Save includes cursorFeedback in the persisted patch with the user edits', async () => {
    const { toggleSettingsPanel } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    await toggleSettingsPanel(deps);
    const backdrop = docBody.findById('hc-settings-backdrop')!;

    // Toggle "Lampo" on
    const flash = backdrop.findById('hc-set-fb-flash')! as FakeNode;
    flash.checked = true;
    flash.dispatch('change');

    // Pick a custom LEFT color
    const left = backdrop.findById('hc-set-fb-color-left')! as FakeNode;
    left.value = '#abcdef';
    left.dispatch('input');

    const save = backdrop.findById('hc-save')! as FakeNode;
    save.dispatch('click');
    await new Promise((r) => setTimeout(r, 0));

    expect(deps.setSettings).toHaveBeenCalledTimes(1);
    const patch = deps.setSettings.mock.calls[0]![0] as {
      cursorFeedback: { flash: boolean; colors: { LEFT: string } };
    };
    expect(patch.cursorFeedback).toBeDefined();
    expect(patch.cursorFeedback.flash).toBe(true);
    expect(patch.cursorFeedback.colors.LEFT.toLowerCase()).toBe('#abcdef');
  });

  it('Save includes ghostOverlay + autoLaunchAtLogin in the persisted patch', async () => {
    const { toggleSettingsPanel } = await import('../settings/SettingsPanel');
    const deps = makeDeps();
    await toggleSettingsPanel(deps);
    const backdrop = docBody.findById('hc-settings-backdrop')!;

    // Tweak ghost opacity slider
    const op = backdrop.findById('hc-set-ghost-opacity')! as FakeNode;
    op.value = '0.5';
    op.dispatch('input');

    // Toggle ghost-camera off
    const cam = backdrop.findById('hc-set-ghost-camera')! as FakeNode;
    cam.checked = false;
    cam.dispatch('change');

    const save = backdrop.findById('hc-save')! as FakeNode;
    save.dispatch('click');
    await new Promise((r) => setTimeout(r, 0));

    expect(deps.setSettings).toHaveBeenCalledTimes(1);
    const patch = deps.setSettings.mock.calls[0]![0] as {
      ghostOverlay: { opacity: number; showCamera: boolean };
    };
    expect(patch.ghostOverlay).toBeDefined();
    expect(patch.ghostOverlay.opacity).toBeCloseTo(0.5, 5);
    expect(patch.ghostOverlay.showCamera).toBe(false);
  });
});
