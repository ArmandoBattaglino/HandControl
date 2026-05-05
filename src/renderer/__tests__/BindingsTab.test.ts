// HandControl — BindingsTab tests (TASK #v2.71/#v2.81/#v2.83, AREA v2-8).
//
// Pure-node vitest, mirroring the FakeNode pattern from SettingsPanel.test.ts.
// We mount the BindingsTab into a host node and assert against IDs / fired
// listeners. Profile-management buttons that mutate shape are verified via
// `setSettings` mock calls. Test-mode is verified via a stub dispatcher.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../settings/settings.css', () => ({}));

// ---- Fake DOM ------------------------------------------------------------

class FakeNode {
  parentNode: FakeNode | null = null;
  children: FakeNode[] = [];
  tagName = '';
  id = '';
  className = '';
  textContent = '';
  // innerHTML setter clears children when set to '' (real DOM behavior).
  private _innerHTML = '';
  get innerHTML(): string { return this._innerHTML; }
  set innerHTML(v: string) {
    this._innerHTML = v;
    if (v === '') {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
    }
  }
  style: Record<string, string> = {};
  type = '';
  value = '';
  min = '';
  max = '';
  step = '';
  rows = 0;
  href = '';
  accept = '';
  readOnly = false;
  checked = false;
  disabled = false;
  selected = false;
  htmlFor = '';
  files: Array<{ text: () => Promise<string> }> = [];
  dataset: Record<string, string> = {};
  private listeners: Record<string, Array<(e: unknown) => void>> = {};
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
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
  click(): void {
    this.dispatch('click');
  }
  querySelector(_sel: string): FakeNode | null {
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
  // Stub prompt + confirm so profile management can be exercised.
  w.prompt = vi.fn((_msg: string, def?: string) => def ?? 'NewProfile');
  w.confirm = vi.fn(() => true);
}

function uninstallDom(): void {
  delete (globalThis as { document?: unknown }).document;
  delete (globalThis as { window?: unknown }).window;
  delete (globalThis as { prompt?: unknown }).prompt;
  delete (globalThis as { confirm?: unknown }).confirm;
}

// ---- Test fixtures -------------------------------------------------------

function makeProfile(name: string, id: string, count = 1): {
  id: string;
  name: string;
  bindings: Array<{
    id: string;
    gesture: string;
    hand: 'L' | 'R' | 'Either';
    action: { kind: 'click'; button: 'LEFT' | 'RIGHT' | 'MIDDLE' };
    enabled: boolean;
  }>;
  createdAt: string;
} {
  const bindings = [];
  for (let i = 0; i < count; i++) {
    bindings.push({
      id: `${id}-b${i}`,
      gesture: 'pinch_thumb_index',
      hand: 'R' as const,
      action: { kind: 'click' as const, button: 'LEFT' as const },
      enabled: true,
    });
  }
  return { id, name, bindings, createdAt: '2026-05-04T00:00:00.000Z' };
}

interface FakeDispatcher {
  setProfile: ReturnType<typeof vi.fn>;
  getProfile: ReturnType<typeof vi.fn>;
  current: unknown;
}

function makeDispatcherStub(): FakeDispatcher {
  const stub = {
    current: null as unknown,
    setProfile: vi.fn(),
    getProfile: vi.fn(),
  };
  stub.setProfile = vi.fn((p: unknown) => { stub.current = p; });
  stub.getProfile = vi.fn(() => stub.current);
  return stub;
}

describe('BindingsTab', () => {
  beforeEach(() => {
    vi.resetModules();
    installDom();
  });

  afterEach(() => {
    uninstallDom();
  });

  function mountTab(opts: {
    profiles?: ReturnType<typeof makeProfile>[];
    activeProfileId?: string;
    setSettings?: ReturnType<typeof vi.fn>;
    showToast?: ReturnType<typeof vi.fn>;
    pickFile?: ReturnType<typeof vi.fn>;
    getDispatcher?: () => FakeDispatcher | null;
  } = {}): {
    host: FakeNode;
    state: { profiles: ReturnType<typeof makeProfile>[]; activeProfileId: string };
    setSettings: ReturnType<typeof vi.fn>;
    showToast: ReturnType<typeof vi.fn>;
    deps: Record<string, unknown>;
  } {
    const profiles = opts.profiles ?? [makeProfile('Default', 'p1', 1)];
    const state = {
      profiles,
      activeProfileId: opts.activeProfileId ?? profiles[0]!.id,
    };
    const setSettings = opts.setSettings ?? vi.fn<unknown[], unknown>(async () => undefined);
    const showToast = opts.showToast ?? vi.fn();
    const deps: Record<string, unknown> = {
      setSettings,
      showToast,
      ...(opts.pickFile ? { pickFile: opts.pickFile } : {}),
      ...(opts.getDispatcher ? { getDispatcher: opts.getDispatcher } : {}),
    };
    const host = new FakeNode('div');
    return { host, state, setSettings, showToast, deps };
  }

  it('renders the active profile bindings as table rows', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const { host, state, deps } = mountTab({
      profiles: [makeProfile('Default', 'p1', 3)],
    });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const rows = host.findAll((n) => /(^|\s)hc-bindings-row(\s|$)/.test(n.className) && !n.className.includes('hc-bindings-header'));
    expect(rows).toHaveLength(3);
  });

  it('"Nuovo" prompts and appends a new profile, switching active', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    (globalThis as { prompt: () => string }).prompt = vi.fn(() => 'Photoshop');
    const { host, state, setSettings, deps } = mountTab();
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const newBtn = host.findById('hc-bindings-profile-new')!;
    newBtn.dispatch('click');
    expect(state.profiles).toHaveLength(2);
    expect(state.profiles[1]!.name).toBe('Photoshop');
    expect(state.activeProfileId).toBe(state.profiles[1]!.id);
    expect(setSettings).toHaveBeenCalled();
    const lastCall = setSettings.mock.calls[setSettings.mock.calls.length - 1]![0] as {
      bindingProfiles?: unknown[];
      activeProfileId?: string;
    };
    expect(lastCall.bindingProfiles).toBeDefined();
    expect(lastCall.activeProfileId).toBe(state.activeProfileId);
  });

  it('"Elimina" with one profile remaining is blocked + toast', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const { host, state, setSettings, showToast, deps } = mountTab();
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const delBtn = host.findById('hc-bindings-profile-delete')!;
    expect(delBtn.disabled).toBe(true);
    // Even if user forces a click, the handler short-circuits.
    delBtn.dispatch('click');
    expect(state.profiles).toHaveLength(1);
    // setSettings should NOT have been called for a delete.
    expect(setSettings).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalled();
  });

  it('"Elimina" with multiple profiles removes the active and switches to first remaining', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const { host, state, deps } = mountTab({
      profiles: [makeProfile('Default', 'p1', 1), makeProfile('Other', 'p2', 1)],
      activeProfileId: 'p1',
    });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const delBtn = host.findById('hc-bindings-profile-delete')!;
    expect(delBtn.disabled).toBe(false);
    delBtn.dispatch('click');
    expect(state.profiles.find((p) => p.id === 'p1')).toBeUndefined();
    expect(state.activeProfileId).toBe('p2');
  });

  it('"Reset al default" replaces bindings of active profile with defaults', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const { makeDefaultBindingProfile } = await import('@shared/bindings');
    const profile = makeProfile('Default', 'p1', 0); // empty bindings
    const { host, state, setSettings, deps } = mountTab({ profiles: [profile] });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const resetBtn = host.findById('hc-bindings-reset')!;
    resetBtn.dispatch('click');
    const expected = makeDefaultBindingProfile().bindings.length;
    expect(profile.bindings).toHaveLength(expected);
    expect(setSettings).toHaveBeenCalled();
  });

  it('"Esporta" creates a Blob with valid JSON of the active profile', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const { BindingProfileSchema } = await import('@shared/bindings');
    // Stub Blob + URL on globalThis.
    let capturedText = '';
    const w = globalThis as unknown as Record<string, unknown>;
    w.Blob = function FakeBlob(this: unknown, parts: unknown[]) {
      const arr = parts as string[];
      capturedText = arr.join('');
    } as unknown as typeof Blob;
    w.URL = {
      createObjectURL: vi.fn(() => 'blob://fake'),
      revokeObjectURL: vi.fn(),
    };

    const profile = makeProfile('Default', 'p1', 2);
    const { host, state, deps } = mountTab({ profiles: [profile] });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const expBtn = host.findById('hc-bindings-profile-export')!;
    expBtn.dispatch('click');
    expect(capturedText.length).toBeGreaterThan(0);
    const parsed = JSON.parse(capturedText);
    const valid = BindingProfileSchema.safeParse(parsed);
    expect(valid.success).toBe(true);

    delete w.Blob;
    delete w.URL;
  });

  it('"Importa" valid JSON appends a profile with a fresh UUID', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const profile = makeProfile('Default', 'p1', 1);
    const { host, state, setSettings, deps } = mountTab({ profiles: [profile] });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    // Build a valid profile JSON.
    const importable = {
      id: 'p-imported-original',
      name: 'Imported',
      createdAt: '2026-05-04T00:00:00.000Z',
      bindings: [
        {
          id: 'b1',
          gesture: 'fist',
          hand: 'L',
          action: { kind: 'pause_toggle' },
          enabled: true,
        },
      ],
    };
    const fileInput = host.findById('hc-bindings-profile-import-input')!;
    fileInput.files = [
      { text: async () => JSON.stringify(importable) },
    ];
    fileInput.dispatch('change');
    await new Promise((r) => setTimeout(r, 0));
    expect(state.profiles).toHaveLength(2);
    const imported = state.profiles[1]!;
    expect(imported.name).toBe('Imported');
    // Fresh UUID — must NOT keep the original id.
    expect(imported.id).not.toBe('p-imported-original');
    expect(setSettings).toHaveBeenCalled();
  });

  it('"Importa" malformed JSON shows error toast and does NOT mutate profiles', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const profile = makeProfile('Default', 'p1', 1);
    const { host, state, setSettings, showToast, deps } = mountTab({ profiles: [profile] });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const fileInput = host.findById('hc-bindings-profile-import-input')!;
    fileInput.files = [{ text: async () => '{ this is not valid json' }];
    fileInput.dispatch('change');
    await new Promise((r) => setTimeout(r, 0));
    expect(state.profiles).toHaveLength(1);
    expect(setSettings).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalled();
    const toastArg = showToast.mock.calls[0]![0] as { level: string };
    expect(toastArg.level).toBe('error');
  });

  it('"Importa" zod-invalid JSON (wrong shape) is rejected', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const { host, state, setSettings, showToast, deps } = mountTab();
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const fileInput = host.findById('hc-bindings-profile-import-input')!;
    fileInput.files = [
      { text: async () => JSON.stringify({ id: 'x', name: 42 }) },
    ];
    fileInput.dispatch('change');
    await new Promise((r) => setTimeout(r, 0));
    expect(state.profiles).toHaveLength(1);
    expect(setSettings).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalled();
  });

  it('toggling "Abilitato" calls setSettings with enabled flipped', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const profile = makeProfile('Default', 'p1', 1);
    const { host, state, setSettings, deps } = mountTab({ profiles: [profile] });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const toggle = host.findAll((n) => n.className.includes('hc-bindings-enabled'))[0]!;
    toggle.checked = false;
    toggle.dispatch('change');
    expect(profile.bindings[0]!.enabled).toBe(false);
    expect(setSettings).toHaveBeenCalled();
  });

  it('"Test" mode narrows dispatcher to a singleton profile + "Esci" restores', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const profile = makeProfile('Default', 'p1', 2);
    const dispatcher = makeDispatcherStub();
    dispatcher.current = profile;
    const { host, state, deps } = mountTab({
      profiles: [profile],
      getDispatcher: () => dispatcher,
    });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);

    const testBtn = host.findAll((n) => n.className === 'hc-bindings-test')[0]!;
    testBtn.dispatch('click');
    expect(dispatcher.setProfile).toHaveBeenCalled();
    const narrowed = dispatcher.setProfile.mock.calls[0]![0] as {
      bindings: unknown[];
    };
    expect(narrowed.bindings).toHaveLength(1);

    // Banner appears with exit button.
    const exitBtn = host.findById('hc-bindings-test-exit')!;
    exitBtn.dispatch('click');
    // Restored to the original profile reference.
    const lastCall = dispatcher.setProfile.mock.calls[dispatcher.setProfile.mock.calls.length - 1]![0];
    expect(lastCall).toBe(profile);
  });

  it('"Test" without a dispatcher shows a warn toast', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const profile = makeProfile('Default', 'p1', 1);
    const { host, state, showToast, deps } = mountTab({
      profiles: [profile],
      // no getDispatcher
    });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const testBtn = host.findAll((n) => n.className === 'hc-bindings-test')[0]!;
    testBtn.dispatch('click');
    expect(showToast).toHaveBeenCalled();
    const arg = showToast.mock.calls[0]![0] as { level: string };
    expect(arg.level).toBe('warn');
  });

  it('"Duplica" creates a clone with " (copia)" suffix and switches active', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const profile = makeProfile('Original', 'p1', 1);
    const { host, state, deps } = mountTab({ profiles: [profile] });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const dupBtn = host.findById('hc-bindings-profile-dup')!;
    dupBtn.dispatch('click');
    expect(state.profiles).toHaveLength(2);
    expect(state.profiles[1]!.name).toBe('Original (copia)');
    expect(state.activeProfileId).toBe(state.profiles[1]!.id);
  });

  it('changing the profile selector switches active and re-renders', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const { host, state, setSettings, deps } = mountTab({
      profiles: [makeProfile('A', 'p1', 1), makeProfile('B', 'p2', 2)],
      activeProfileId: 'p1',
    });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const sel = host.findById('hc-bindings-profile-select')!;
    sel.value = 'p2';
    sel.dispatch('change');
    expect(state.activeProfileId).toBe('p2');
    expect(setSettings).toHaveBeenCalled();
    // Table now shows 2 rows (profile B's bindings).
    const rows = host.findAll((n) => /(^|\s)hc-bindings-row(\s|$)/.test(n.className) && !n.className.includes('hc-bindings-header'));
    expect(rows).toHaveLength(2);
  });

  it('"Elimina binding" removes a single row and persists', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const profile = makeProfile('Default', 'p1', 3);
    const { host, state, setSettings, deps } = mountTab({ profiles: [profile] });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const delBtn = host.findAll((n) => n.className === 'hc-bindings-delete')[0]!;
    delBtn.dispatch('click');
    expect(profile.bindings).toHaveLength(2);
    expect(setSettings).toHaveBeenCalled();
  });

  it('empty profile renders an empty-state message', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const { host, state, deps } = mountTab({
      profiles: [makeProfile('Empty', 'p1', 0)],
    });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    expect(host.findById('hc-bindings-empty')).not.toBeNull();
  });

  // ---- 20-profile cap (SECURITY_AUDIT_V2 LOW-1) -------------------------

  it('"Nuovo profilo" with 20 already → blocked, warn toast, profiles unchanged', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const profiles = Array.from({ length: 20 }, (_, i) => makeProfile(`P${i}`, `p${i}`, 1));
    const { host, state, setSettings, showToast, deps } = mountTab({
      profiles,
      activeProfileId: 'p0',
    });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const newBtn = host.findById('hc-bindings-profile-new')!;
    newBtn.dispatch('click');
    expect(state.profiles).toHaveLength(20);
    expect(setSettings).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalled();
    const arg = showToast.mock.calls[0]![0] as { level: string; message: string };
    expect(arg.level).toBe('warn');
    expect(arg.message).toContain('20 profili');
  });

  it('"Duplica" with 20 already → blocked, warn toast', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const profiles = Array.from({ length: 20 }, (_, i) => makeProfile(`P${i}`, `p${i}`, 1));
    const { host, state, setSettings, showToast, deps } = mountTab({
      profiles,
      activeProfileId: 'p0',
    });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const dupBtn = host.findById('hc-bindings-profile-dup')!;
    dupBtn.dispatch('click');
    expect(state.profiles).toHaveLength(20);
    expect(setSettings).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalled();
    const arg = showToast.mock.calls[0]![0] as { level: string };
    expect(arg.level).toBe('warn');
  });

  it('"Importa" with 20 already → blocked before parsing JSON, warn toast', async () => {
    const { renderBindingsTab } = await import('../settings/BindingsTab');
    const profiles = Array.from({ length: 20 }, (_, i) => makeProfile(`P${i}`, `p${i}`, 1));
    const { host, state, setSettings, showToast, deps } = mountTab({
      profiles,
      activeProfileId: 'p0',
    });
    renderBindingsTab(host as unknown as HTMLElement, state, deps as never);
    const importable = {
      id: 'p-imported',
      name: 'Imported',
      createdAt: '2026-05-04T00:00:00.000Z',
      bindings: [
        {
          id: 'b1',
          gesture: 'fist',
          hand: 'L',
          action: { kind: 'pause_toggle' },
          enabled: true,
        },
      ],
    };
    const fileInput = host.findById('hc-bindings-profile-import-input')!;
    fileInput.files = [{ text: async () => JSON.stringify(importable) }];
    fileInput.dispatch('change');
    await new Promise((r) => setTimeout(r, 0));
    expect(state.profiles).toHaveLength(20);
    expect(setSettings).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalled();
    const arg = showToast.mock.calls[0]![0] as { level: string; message: string };
    expect(arg.level).toBe('warn');
    expect(arg.message).toContain('20 profili');
  });
});
