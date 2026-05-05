// HandControl — BindingsTab (TASK #v2.71/#v2.81/#v2.83, AREA v2-8 Feature 4 frontend).
//
// The "Gesti" tab inside the Settings panel. Renders an editable view of the
// active BindingProfile — profile selector, profile management buttons
// (New/Rename/Duplicate/Delete/Export/Import), the bindings table itself,
// and the "Aggiungi binding" + "Reset al default" controls.
//
// The whole tab works against a `state` object mutated in place; the parent
// SettingsPanel collects the final shape and calls `setSettings` on Save.
// Profile-management buttons that change the SHAPE of the profile list (new,
// duplicate, delete, import, reset) ALSO call `setSettings` IMMEDIATELY so
// the user sees the new state without waiting for the panel-level Save —
// matches the existing UX for backgroundMode + autoLaunch.
//
// The "Test" button on each row narrows the BindingDispatcher's profile to a
// single-binding profile; "Esci dalla modalità test" restores the original.
//
// Privacy: we NEVER log binding payload contents (path, args, url, text).
// The export Blob is created in-memory; the import path zod-validates BEFORE
// merging into settings (no parse-then-log of malformed file content).

import {
  BindingProfileSchema,
  makeDefaultBindingProfile,
  type BindingProfile,
  type GestureBinding,
} from '@shared/bindings';
import { openActionEditor, type ActionEditorDeps } from './ActionEditor';

export interface BindingsTabDeps extends ActionEditorDeps {
  /** Show a renderer-side toast (the panel routes to OverlayRenderer). */
  showToast: (toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }) => void;
  /** Persist a settings patch immediately (for shape-changing operations). */
  setSettings: (patch: { bindingProfiles?: BindingProfile[]; activeProfileId?: string }) => Promise<unknown>;
  /** Optional: BindingDispatcher reference used by Test mode to narrow/restore the profile. */
  getDispatcher?: () => {
    setProfile: (p: BindingProfile | null) => void;
    getProfile: () => BindingProfile | null;
  } | null;
}

export interface BindingsTabState {
  /** Live array of profiles. Mutating this array re-renders the tab. */
  profiles: BindingProfile[];
  /** Id of the active profile within `profiles`. */
  activeProfileId: string;
}

/** Generate a UUID v4 string in environments without `crypto.randomUUID`
 *  (vitest + node 18 sometimes lack it). Falls back to a pseudo-random hex. */
function newId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  // Fallback: 8-4-4-4-12 hex, NOT cryptographically strong but unique enough.
  const rnd = (n: number): string =>
    Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${rnd(8)}-${rnd(4)}-${rnd(4)}-${rnd(4)}-${rnd(12)}`;
}

const DEFAULT_PROFILE_NAME = 'Default';

/** Mirrors the schema cap in `settings-v2.ts` (`bindingProfiles.max(20)`).
 *  We refuse to add new profiles in the UI before they hit the schema, so the
 *  user sees a helpful toast instead of a generic settings-write failure. */
const MAX_BINDING_PROFILES = 20;
const PROFILE_LIMIT_MSG =
  'Hai raggiunto il limite di 20 profili — elimina un profilo prima di crearne un altro';

function findActive(state: BindingsTabState): BindingProfile {
  return (
    state.profiles.find((p) => p.id === state.activeProfileId) ??
    state.profiles[0] ??
    makeDefaultBindingProfile()
  );
}

/** Render the entire tab into the given host element. Re-rendering on every
 *  state change keeps the wiring simple (the tab is small enough that we
 *  don't need diffing). */
export function renderBindingsTab(
  host: HTMLElement,
  state: BindingsTabState,
  deps: BindingsTabDeps,
): void {
  host.innerHTML = '';

  // ---- Test-mode banner (shown only when narrowed) -----------------------
  const testBanner = document.createElement('div');
  testBanner.id = 'hc-bindings-test-banner';
  testBanner.className = 'hc-bindings-test-banner';
  testBanner.style.display = 'none';
  host.appendChild(testBanner);

  // ---- Profile selector + management buttons ------------------------------
  host.appendChild(makeProfileRow(state, deps, () => renderBindingsTab(host, state, deps)));

  // ---- Bindings table -----------------------------------------------------
  const active = findActive(state);
  host.appendChild(makeBindingsTable(active, state, deps, testBanner, () => renderBindingsTab(host, state, deps)));

  // ---- Footer: add binding + reset to default -----------------------------
  const footer = document.createElement('div');
  footer.className = 'hc-actions';

  const addBtn = document.createElement('button');
  addBtn.id = 'hc-bindings-add';
  addBtn.textContent = 'Aggiungi binding';
  addBtn.addEventListener('click', () => {
    openActionEditor({
      initial: null,
      onSave: (binding) => {
        active.bindings.push(binding);
        void deps.setSettings({ bindingProfiles: [...state.profiles] });
        renderBindingsTab(host, state, deps);
      },
      onCancel: () => { /* no-op */ },
      deps,
    });
  });
  footer.appendChild(addBtn);

  const resetBtn = document.createElement('button');
  resetBtn.id = 'hc-bindings-reset';
  resetBtn.textContent = 'Reset al default';
  resetBtn.addEventListener('click', () => {
    const ok = confirmDialog(
      `Tutti i binding del profilo "${active.name}" verranno sovrascritti con i default. Continuare?`,
    );
    if (!ok) return;
    const defaults = makeDefaultBindingProfile();
    active.bindings = JSON.parse(JSON.stringify(defaults.bindings)) as GestureBinding[];
    void deps.setSettings({ bindingProfiles: [...state.profiles] });
    renderBindingsTab(host, state, deps);
  });
  footer.appendChild(resetBtn);

  host.appendChild(footer);
}

// ---- Profile selector + management ---------------------------------------

function makeProfileRow(
  state: BindingsTabState,
  deps: BindingsTabDeps,
  rerender: () => void,
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hc-field-stack';

  const selectorRow = document.createElement('div');
  selectorRow.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = 'Profilo attivo';
  selectorRow.appendChild(lbl);

  const select = document.createElement('select');
  select.id = 'hc-bindings-profile-select';
  for (const p of state.profiles) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    if (p.id === state.activeProfileId) o.selected = true;
    select.appendChild(o);
  }
  select.addEventListener('change', () => {
    state.activeProfileId = select.value;
    void deps.setSettings({ activeProfileId: state.activeProfileId });
    rerender();
  });
  selectorRow.appendChild(select);
  row.appendChild(selectorRow);

  // Management buttons.
  const btnRow = document.createElement('div');
  btnRow.className = 'hc-actions';

  // New
  const newBtn = document.createElement('button');
  newBtn.id = 'hc-bindings-profile-new';
  newBtn.textContent = 'Nuovo';
  newBtn.addEventListener('click', () => {
    if (state.profiles.length >= MAX_BINDING_PROFILES) {
      deps.showToast({ level: 'warn', message: PROFILE_LIMIT_MSG, durationMs: 4000 });
      return;
    }
    const name = promptForName('Nome del nuovo profilo:');
    if (!name) return;
    const profile: BindingProfile = {
      id: newId(),
      name: name.slice(0, 60),
      bindings: [],
      createdAt: new Date().toISOString(),
    };
    state.profiles.push(profile);
    state.activeProfileId = profile.id;
    void deps.setSettings({
      bindingProfiles: [...state.profiles],
      activeProfileId: state.activeProfileId,
    });
    rerender();
  });
  btnRow.appendChild(newBtn);

  // Rename
  const renameBtn = document.createElement('button');
  renameBtn.id = 'hc-bindings-profile-rename';
  renameBtn.textContent = 'Rinomina';
  renameBtn.addEventListener('click', () => {
    const active = findActive(state);
    const name = promptForName('Nuovo nome del profilo:', active.name);
    if (!name) return;
    active.name = name.slice(0, 60);
    void deps.setSettings({ bindingProfiles: [...state.profiles] });
    rerender();
  });
  btnRow.appendChild(renameBtn);

  // Duplicate
  const dupBtn = document.createElement('button');
  dupBtn.id = 'hc-bindings-profile-dup';
  dupBtn.textContent = 'Duplica';
  dupBtn.addEventListener('click', () => {
    if (state.profiles.length >= MAX_BINDING_PROFILES) {
      deps.showToast({ level: 'warn', message: PROFILE_LIMIT_MSG, durationMs: 4000 });
      return;
    }
    const active = findActive(state);
    const clone: BindingProfile = {
      id: newId(),
      name: `${active.name} (copia)`.slice(0, 60),
      bindings: JSON.parse(JSON.stringify(active.bindings)) as GestureBinding[],
      createdAt: new Date().toISOString(),
    };
    state.profiles.push(clone);
    state.activeProfileId = clone.id;
    void deps.setSettings({
      bindingProfiles: [...state.profiles],
      activeProfileId: state.activeProfileId,
    });
    rerender();
  });
  btnRow.appendChild(dupBtn);

  // Delete
  const delBtn = document.createElement('button');
  delBtn.id = 'hc-bindings-profile-delete';
  delBtn.textContent = 'Elimina';
  delBtn.disabled = state.profiles.length <= 1;
  delBtn.addEventListener('click', () => {
    if (state.profiles.length <= 1) {
      deps.showToast({
        level: 'warn',
        message: 'Devi mantenere almeno un profilo.',
        durationMs: 3000,
      });
      return;
    }
    const active = findActive(state);
    const ok = confirmDialog(`Eliminare il profilo "${active.name}"?`);
    if (!ok) return;
    const idx = state.profiles.findIndex((p) => p.id === active.id);
    if (idx >= 0) state.profiles.splice(idx, 1);
    state.activeProfileId = state.profiles[0]?.id ?? '';
    void deps.setSettings({
      bindingProfiles: [...state.profiles],
      activeProfileId: state.activeProfileId,
    });
    rerender();
  });
  btnRow.appendChild(delBtn);

  // Export
  const expBtn = document.createElement('button');
  expBtn.id = 'hc-bindings-profile-export';
  expBtn.textContent = 'Esporta';
  expBtn.addEventListener('click', () => {
    try {
      const active = findActive(state);
      const json = JSON.stringify(active, null, 2);
      const Blob_ = (globalThis as { Blob?: typeof Blob }).Blob;
      const URL_ = (globalThis as { URL?: typeof URL }).URL;
      if (!Blob_ || !URL_ || typeof URL_.createObjectURL !== 'function') {
        deps.showToast({
          level: 'warn',
          message: 'Esportazione non supportata in questo ambiente.',
          durationMs: 3000,
        });
        return;
      }
      const blob = new Blob_([json], { type: 'application/json' });
      const url = URL_.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName = active.name.replace(/[^a-z0-9_-]+/gi, '_');
      const date = new Date().toISOString().slice(0, 10);
      (a as HTMLAnchorElement & { download: string }).download =
        `handcontrol-profile-${safeName}-${date}.json`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      // Defer revoke so the click handler has time to read the blob.
      setTimeout(() => {
        try { URL_.revokeObjectURL(url); } catch { /* noop */ }
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 0);
      deps.showToast({ level: 'info', message: 'Profilo esportato.', durationMs: 2500 });
    } catch {
      deps.showToast({
        level: 'error',
        message: 'Esportazione fallita.',
        durationMs: 3000,
      });
    }
  });
  btnRow.appendChild(expBtn);

  // Import
  const impBtn = document.createElement('button');
  impBtn.id = 'hc-bindings-profile-import';
  impBtn.textContent = 'Importa';
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.id = 'hc-bindings-profile-import-input';
  fileInput.accept = 'application/json';
  fileInput.style.display = 'none';
  fileInput.addEventListener('change', async () => {
    const f = (fileInput as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      // Refuse before reading the file when we're already at the cap, so the
      // import flow doesn't waste cycles parsing JSON we'll just drop.
      if (state.profiles.length >= MAX_BINDING_PROFILES) {
        deps.showToast({ level: 'warn', message: PROFILE_LIMIT_MSG, durationMs: 4000 });
        return;
      }
      const text = await f.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        deps.showToast({
          level: 'error',
          message: 'JSON non valido.',
          durationMs: 4000,
        });
        return;
      }
      const result = BindingProfileSchema.safeParse(parsed);
      if (!result.success) {
        // We deliberately do NOT log the file contents — only "import failed".
        deps.showToast({
          level: 'error',
          message: 'Profilo non valido.',
          durationMs: 4000,
        });
        return;
      }
      // Fresh UUID to avoid id collisions.
      const fresh: BindingProfile = {
        ...result.data,
        id: newId(),
        createdAt: result.data.createdAt || new Date().toISOString(),
      };
      state.profiles.push(fresh);
      void deps.setSettings({ bindingProfiles: [...state.profiles] });
      rerender();
      deps.showToast({
        level: 'info',
        message: `Profilo "${fresh.name}" importato.`,
        durationMs: 2500,
      });
    } catch {
      deps.showToast({
        level: 'error',
        message: 'Lettura file fallita.',
        durationMs: 3000,
      });
    } finally {
      // Reset so re-selecting the same file re-fires `change`.
      try { (fileInput as HTMLInputElement).value = ''; } catch { /* noop */ }
    }
  });
  impBtn.addEventListener('click', () => {
    (fileInput as HTMLInputElement).click();
  });
  btnRow.appendChild(impBtn);
  btnRow.appendChild(fileInput);

  row.appendChild(btnRow);
  return row;
}

// ---- Bindings table ------------------------------------------------------

function makeBindingsTable(
  active: BindingProfile,
  state: BindingsTabState,
  deps: BindingsTabDeps,
  testBanner: HTMLElement,
  rerender: () => void,
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.id = 'hc-bindings-table';
  wrap.className = 'hc-field-stack';

  if (active.bindings.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hc-field';
    empty.id = 'hc-bindings-empty';
    empty.textContent = 'Nessun binding nel profilo. Clicca "Aggiungi binding".';
    wrap.appendChild(empty);
    return wrap;
  }

  // Header row.
  const header = document.createElement('div');
  header.className = 'hc-field hc-bindings-header';
  for (const colName of ['Gesto', 'Mano', 'Azione', 'Parametri', 'Abilitato', 'Azioni']) {
    const c = document.createElement('span');
    c.textContent = colName;
    header.appendChild(c);
  }
  wrap.appendChild(header);

  // Rows.
  active.bindings.forEach((binding, idx) => {
    const row = document.createElement('div');
    row.className = 'hc-field hc-bindings-row';
    row.dataset['bindingId'] = binding.id;

    // Gesto
    const g = document.createElement('span');
    g.textContent = binding.gesture;
    row.appendChild(g);

    // Mano
    const h = document.createElement('span');
    h.textContent = binding.hand === 'L' ? 'Sin' : binding.hand === 'R' ? 'Des' : 'Entr';
    row.appendChild(h);

    // Azione kind
    const a = document.createElement('span');
    a.textContent = binding.action.kind;
    row.appendChild(a);

    // Parametri (compact summary; no payload fields logged anywhere).
    const params = document.createElement('span');
    params.className = 'hc-bindings-params';
    params.textContent = summarizeAction(binding);
    row.appendChild(params);

    // Abilitato toggle
    const enWrap = document.createElement('span');
    const en = document.createElement('input');
    en.type = 'checkbox';
    en.className = 'hc-bindings-enabled';
    en.checked = binding.enabled !== false;
    en.addEventListener('change', () => {
      binding.enabled = en.checked;
      void deps.setSettings({ bindingProfiles: [...state.profiles] });
    });
    enWrap.appendChild(en);
    row.appendChild(enWrap);

    // Azioni: Modifica / Test / Elimina
    const actions = document.createElement('span');
    actions.className = 'hc-bindings-row-actions';

    const editBtn = document.createElement('button');
    editBtn.className = 'hc-bindings-edit';
    editBtn.textContent = 'Modifica';
    editBtn.addEventListener('click', () => {
      openActionEditor({
        initial: binding,
        onSave: (updated) => {
          active.bindings[idx] = updated;
          void deps.setSettings({ bindingProfiles: [...state.profiles] });
          rerender();
        },
        onCancel: () => { /* no-op */ },
        deps,
      });
    });
    actions.appendChild(editBtn);

    const testBtn = document.createElement('button');
    testBtn.className = 'hc-bindings-test';
    testBtn.textContent = 'Test';
    testBtn.addEventListener('click', () => {
      enterTestMode(binding, active, deps, testBanner, rerender);
    });
    actions.appendChild(testBtn);

    const delBtn = document.createElement('button');
    delBtn.className = 'hc-bindings-delete';
    delBtn.textContent = 'Elimina';
    delBtn.addEventListener('click', () => {
      const ok = confirmDialog(`Eliminare il binding "${binding.gesture} → ${binding.action.kind}"?`);
      if (!ok) return;
      active.bindings.splice(idx, 1);
      void deps.setSettings({ bindingProfiles: [...state.profiles] });
      rerender();
    });
    actions.appendChild(delBtn);

    row.appendChild(actions);
    wrap.appendChild(row);
  });

  return wrap;
}

/** Build a compact, privacy-safe parameter summary for the table. We
 *  intentionally do NOT show full URLs or paths — only the shape — to keep
 *  the table readable AND to avoid leaking sensitive info into screenshots. */
function summarizeAction(binding: GestureBinding): string {
  const a = binding.action;
  switch (a.kind) {
    case 'click':        return a.button;
    case 'shortcut':     return (a.keys ?? []).join('+');
    case 'launch_app':   return a.path ? `…${a.path.slice(-24)}` : '(vuoto)';
    case 'open_url': {
      try {
        const u = new URL(a.url);
        return u.hostname;
      } catch {
        return '(URL non valido)';
      }
    }
    case 'type_text':    return `${a.text.length} char`;
    case 'macro':        return `${a.steps.length} passi`;
    case 'pause_toggle': return '(pausa)';
    case 'ptt':          return '(dettatura)';
    case 'system':       return a.cmd;
  }
}

// ---- Test mode (TASK #v2.79) ---------------------------------------------

function enterTestMode(
  binding: GestureBinding,
  parentProfile: BindingProfile,
  deps: BindingsTabDeps,
  testBanner: HTMLElement,
  rerender: () => void,
): void {
  const dispatcher = typeof deps.getDispatcher === 'function' ? deps.getDispatcher() : null;
  if (!dispatcher) {
    deps.showToast({
      level: 'warn',
      message: 'Modalità test non disponibile (dispatcher non collegato).',
      durationMs: 3000,
    });
    return;
  }
  const original = dispatcher.getProfile();
  const singleton: BindingProfile = {
    id: 'test-mode-singleton',
    name: 'Test mode',
    bindings: [binding],
    createdAt: parentProfile.createdAt,
  };
  dispatcher.setProfile(singleton);

  testBanner.style.display = '';
  testBanner.innerHTML = '';
  const msg = document.createElement('span');
  msg.textContent = `Modalità test — solo "${binding.gesture}" (${binding.hand}) → ${binding.action.kind} è attivo.`;
  testBanner.appendChild(msg);
  const exitBtn = document.createElement('button');
  exitBtn.id = 'hc-bindings-test-exit';
  exitBtn.textContent = 'Esci dalla modalità test';
  exitBtn.addEventListener('click', () => {
    dispatcher.setProfile(original);
    testBanner.style.display = 'none';
    testBanner.innerHTML = '';
    rerender();
  });
  testBanner.appendChild(exitBtn);
}

// ---- Helpers (prompt + confirm with safe fallbacks for tests) -----------

function promptForName(message: string, defaultValue?: string): string | null {
  const w = globalThis as { prompt?: (msg: string, def?: string) => string | null };
  if (typeof w.prompt === 'function') {
    return w.prompt(message, defaultValue ?? '') ?? null;
  }
  // Fallback for environments without prompt — return the default or a sentinel.
  return defaultValue ?? DEFAULT_PROFILE_NAME;
}

function confirmDialog(message: string): boolean {
  const w = globalThis as { confirm?: (msg: string) => boolean };
  if (typeof w.confirm === 'function') return w.confirm(message);
  // Tests stub `confirm` explicitly; default to false to avoid destructive ops.
  return false;
}
