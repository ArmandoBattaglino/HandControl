// HandControl — ActionEditor tests (TASK #v2.73, AREA v2-8 Feature 4 frontend).
//
// Pure-node vitest with the FakeNode pattern. We open the editor, drive each
// per-kind form, and verify Save fires `onSave` with a validated GestureBinding
// (or stays open with an error banner on invalid input).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../settings/settings.css', () => ({}));

class FakeNode {
  parentNode: FakeNode | null = null;
  children: FakeNode[] = [];
  tagName = '';
  id = '';
  className = '';
  textContent = '';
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
  dataset: Record<string, string> = {};
  files: Array<{ text: () => Promise<string> }> = [];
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
  click(): void { this.dispatch('click'); }
  querySelector(_sel: string): FakeNode | null { return null; }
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

function uninstallDom(): void {
  delete (globalThis as { document?: unknown }).document;
  delete (globalThis as { window?: unknown }).window;
}

function backdrop(): FakeNode {
  return docBody.findById('hc-action-editor-backdrop')!;
}

function selectKind(kind: string): void {
  const sel = backdrop().findById('hc-action-editor-kind')!;
  sel.value = kind;
  sel.dispatch('change');
}

describe('ActionEditor', () => {
  beforeEach(() => {
    vi.resetModules();
    installDom();
  });

  afterEach(() => {
    uninstallDom();
  });

  it('opens with a fresh draft when initial = null and renders click form by default', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    const onCancel = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel });
    expect(backdrop()).not.toBeNull();
    expect(backdrop().findById('hc-action-editor-click-button')).not.toBeNull();
  });

  it('Cancel closes the modal without firing onSave', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    const onCancel = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel });
    backdrop().findById('hc-action-editor-cancel')!.dispatch('click');
    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(docBody.findById('hc-action-editor-backdrop')).toBeNull();
  });

  it('Save with default click form fires onSave with a valid binding', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).toHaveBeenCalledTimes(1);
    const arg = onSave.mock.calls[0]![0] as { action: { kind: string } };
    expect(arg.action.kind).toBe('click');
  });

  it('switching kind to shortcut shows a chord recorder', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    openActionEditor({ initial: null, onSave: vi.fn(), onCancel: vi.fn() });
    selectKind('shortcut');
    expect(backdrop().findById('hc-action-editor-shortcut-chord')).not.toBeNull();
  });

  it('shortcut: empty keys → Save shows inline error, NO onSave', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
    selectKind('shortcut');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).not.toHaveBeenCalled();
    const err = backdrop().findById('hc-action-editor-error')!;
    expect(err.style['display']).not.toBe('none');
  });

  it('shortcut: chord recorder captures Ctrl+C and Save passes', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
    selectKind('shortcut');
    const chord = backdrop().findById('hc-action-editor-shortcut-chord')!;
    chord.dispatch('keydown', {
      key: 'c',
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      preventDefault: () => undefined,
    });
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).toHaveBeenCalled();
    const binding = onSave.mock.calls[0]![0] as { action: { kind: string; keys: string[] } };
    expect(binding.action.keys).toEqual(['Ctrl', 'c']);
  });

  it('shortcut: high-risk Win+L surfaces the warning + blocks save without ack', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
    selectKind('shortcut');
    const chord = backdrop().findById('hc-action-editor-shortcut-chord')!;
    chord.dispatch('keydown', {
      key: 'L',
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: true,
      preventDefault: () => undefined,
    });
    const warn = backdrop().findById('hc-action-editor-shortcut-warn')!;
    expect(warn.style['display']).not.toBe('none');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).not.toHaveBeenCalled();

    // Acknowledge and Save again.
    const ack = backdrop().findById('hc-action-editor-shortcut-ack')!;
    ack.checked = true;
    ack.dispatch('change');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).toHaveBeenCalled();
    const binding = onSave.mock.calls[0]![0] as { highRiskAcknowledged?: boolean };
    expect(binding.highRiskAcknowledged).toBe(true);
  });

  it('launch_app: browse calls pickFile + populates path', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const pickFile = vi.fn(async () => ({ path: 'C:/Apps/foo.exe' }));
    const onSave = vi.fn();
    openActionEditor({
      initial: null,
      onSave,
      onCancel: vi.fn(),
      deps: { pickFile },
    });
    selectKind('launch_app');
    const browseBtn = backdrop().findById('hc-action-editor-launch-browse')!;
    browseBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 0));
    expect(pickFile).toHaveBeenCalledTimes(1);
    const pathInput = backdrop().findById('hc-action-editor-launch-path')!;
    expect(pathInput.value).toBe('C:/Apps/foo.exe');
  });

  it('launch_app: empty path → Save shows error', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
    selectKind('launch_app');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('open_url: invalid URL → Save shows error, valid URL passes', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
    selectKind('open_url');
    const url = backdrop().findById('hc-action-editor-url')!;
    url.value = 'ftp://nope';
    url.dispatch('input');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).not.toHaveBeenCalled();
    url.value = 'https://example.com';
    url.dispatch('input');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).toHaveBeenCalled();
  });

  it('type_text: shows char count and saves text', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
    selectKind('type_text');
    const ta = backdrop().findById('hc-action-editor-type-text')!;
    ta.value = 'ciao';
    ta.dispatch('input');
    const counter = backdrop().findById('hc-action-editor-type-text-count')!;
    expect(counter.textContent).toContain('4');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).toHaveBeenCalled();
    const binding = onSave.mock.calls[0]![0] as { action: { kind: string; text: string } };
    expect(binding.action.text).toBe('ciao');
  });

  it('macro: empty steps blocks save; 2-step macro saves nested', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
    selectKind('macro');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).not.toHaveBeenCalled();
    // Add 2 steps.
    const addBtn = backdrop().findById('hc-action-editor-macro-add')!;
    addBtn.dispatch('click');
    addBtn.dispatch('click');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).toHaveBeenCalled();
    const binding = onSave.mock.calls[0]![0] as { action: { kind: string; steps: unknown[] } };
    expect(binding.action.kind).toBe('macro');
    expect(binding.action.steps).toHaveLength(2);
  });

  it('macro: kind dropdown does NOT include macro (depth-1 cap)', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    openActionEditor({ initial: null, onSave: vi.fn(), onCancel: vi.fn() });
    selectKind('macro');
    backdrop().findById('hc-action-editor-macro-add')!.dispatch('click');
    const stepKindSelects = backdrop().findAll((n) => n.className === 'hc-action-editor-macro-step-kind');
    expect(stepKindSelects).toHaveLength(1);
    const macroOpt = stepKindSelects[0]!.findDeep(
      (n) => n.tagName === 'OPTION' && n.value === 'macro',
    );
    expect(macroOpt).toBeNull();
  });

  it('pause_toggle / ptt: no params, save passes', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    for (const kind of ['pause_toggle', 'ptt']) {
      const onSave = vi.fn();
      openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
      selectKind(kind);
      backdrop().findById('hc-action-editor-save')!.dispatch('click');
      expect(onSave).toHaveBeenCalled();
      // Clean up modal between iterations.
      const bd = docBody.findById('hc-action-editor-backdrop');
      if (bd && bd.parentNode) bd.parentNode.removeChild(bd);
    }
  });

  it('system: cmd dropdown sets the system action', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
    selectKind('system');
    const sel = backdrop().findById('hc-action-editor-system-cmd')!;
    sel.value = 'mute';
    sel.dispatch('change');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).toHaveBeenCalled();
    const binding = onSave.mock.calls[0]![0] as { action: { kind: string; cmd: string } };
    expect(binding.action.cmd).toBe('mute');
  });

  it('composite checkbox toggles partner gesture/hand sub-form', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    openActionEditor({ initial: null, onSave: vi.fn(), onCancel: vi.fn() });
    const toggle = backdrop().findById('hc-action-editor-composite-toggle')!;
    expect(backdrop().findById('hc-action-editor-composite-gesture')).toBeNull();
    toggle.checked = true;
    toggle.dispatch('change');
    expect(backdrop().findById('hc-action-editor-composite-gesture')).not.toBeNull();
    expect(backdrop().findById('hc-action-editor-composite-hand')).not.toBeNull();
    toggle.checked = false;
    toggle.dispatch('change');
    expect(backdrop().findById('hc-action-editor-composite-gesture')).toBeNull();
  });

  it('Modifica an existing binding: form pre-populated; save echoes edits', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const initial = {
      id: 'b1',
      gesture: 'fist',
      hand: 'L' as const,
      action: { kind: 'click' as const, button: 'RIGHT' as const },
      enabled: true,
    };
    const onSave = vi.fn();
    openActionEditor({ initial, onSave, onCancel: vi.fn() });
    const handSel = backdrop().findById('hc-action-editor-hand')!;
    handSel.value = 'Either';
    handSel.dispatch('change');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).toHaveBeenCalled();
    const out = onSave.mock.calls[0]![0] as { hand: string; action: { button: string } };
    expect(out.hand).toBe('Either');
    expect(out.action.button).toBe('RIGHT');
  });

  it('disable + save persists enabled=false', async () => {
    const { openActionEditor } = await import('../settings/ActionEditor');
    const onSave = vi.fn();
    openActionEditor({ initial: null, onSave, onCancel: vi.fn() });
    const en = backdrop().findById('hc-action-editor-enabled')!;
    en.checked = false;
    en.dispatch('change');
    backdrop().findById('hc-action-editor-save')!.dispatch('click');
    expect(onSave).toHaveBeenCalled();
    const out = onSave.mock.calls[0]![0] as { enabled: boolean };
    expect(out.enabled).toBe(false);
  });
});
