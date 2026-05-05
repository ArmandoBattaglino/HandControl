// HandControl — ActionEditor modal (TASK #v2.73, AREA v2-8 Feature 4 frontend).
//
// A vanilla-TS modal that edits one GestureBinding. Reachable from BindingsTab
// via "Aggiungi binding" (a fresh draft) or "Modifica" on a binding row (an
// existing GestureBinding loaded into the form). The modal is a single
// floating card overlaid on top of the Settings panel; it manages its own
// DOM lifecycle (open / close on Save or Cancel).
//
// Design constraints:
//   - NO React / Vue. Plain DOM nodes + listeners, matching SettingsPanel.ts.
//   - Validation via the canonical zod schemas in `@shared/bindings` so the
//     ActionEditor can never produce a binding the BindingDispatcher would
//     refuse — the UI mirrors the schema, the schema is the source of truth.
//   - Privacy: we NEVER log path / url / text payload contents. The chord
//     recorder also avoids printing key codes to the console.
//
// The `kind` dropdown re-renders the parameter sub-form on each change. Each
// per-kind form mutates `draft.action` directly so the in-memory draft stays
// in sync; final validation happens on Save by parsing the whole draft
// through `GestureBindingSchema`.

import {
  GestureBindingSchema,
  isHighRiskShortcut,
  type ActionDescriptor,
  type GestureBinding,
} from '@shared/bindings';
import { GESTURE_LABELS } from '@shared/gestures';

const ACTION_KINDS: ActionDescriptor['kind'][] = [
  'click',
  'shortcut',
  'launch_app',
  'open_url',
  'type_text',
  'macro',
  'pause_toggle',
  'ptt',
  'system',
];

const ACTION_KIND_LABELS_IT: Record<ActionDescriptor['kind'], string> = {
  click: 'Click mouse',
  shortcut: 'Scorciatoia tastiera',
  launch_app: 'Avvia applicazione',
  open_url: 'Apri URL',
  type_text: 'Digita testo',
  macro: 'Macro (sequenza)',
  pause_toggle: 'Pausa / Riprendi',
  ptt: 'Push-to-talk dettatura',
  system: 'Comando di sistema',
};

const SYSTEM_CMDS = [
  'vol_up',
  'vol_down',
  'mute',
  'media_play_pause',
  'brightness_up',
  'brightness_down',
] as const;

const SYSTEM_CMD_LABELS_IT: Record<(typeof SYSTEM_CMDS)[number], string> = {
  vol_up: 'Volume +',
  vol_down: 'Volume -',
  mute: 'Mute',
  media_play_pause: 'Play / Pausa media',
  brightness_up: 'Luminosità + (solo PC con tasti dedicati)',
  brightness_down: 'Luminosità - (solo PC con tasti dedicati)',
};

const HAND_LABELS_IT: Record<'L' | 'R' | 'Either', string> = {
  L: 'Sinistra',
  R: 'Destra',
  Either: 'Entrambe',
};

export interface ActionEditorDeps {
  /** Optional file-picker bridge for the launch_app form. */
  pickFile?: (opts?: {
    title?: string;
    filters?: { name: string; extensions: string[] }[];
  }) => Promise<{ path: string | null }>;
}

export interface ActionEditorOptions {
  /** Initial binding to edit. If `null`, the editor opens a fresh "Add" form. */
  initial: GestureBinding | null;
  /** Called with a validated GestureBinding on Save. Editor closes itself first. */
  onSave: (binding: GestureBinding) => void;
  /** Called when the user clicks Cancel or the backdrop. */
  onCancel: () => void;
  /** Optional bridge for the launch_app file-picker. */
  deps?: ActionEditorDeps;
  /** When true, the macro-kind option is removed (used by the recursive
   *  sub-editor for macro sub-actions to enforce the depth-1 cap). */
  hideMacro?: boolean;
}

/** Build a fresh draft binding when initial = null. */
function makeBlankDraft(): GestureBinding {
  return {
    id: `b-${Date.now().toString(16)}-${Math.floor(Math.random() * 0xffff).toString(16)}`,
    gesture: 'pinch_thumb_index',
    hand: 'R',
    action: { kind: 'click', button: 'LEFT' },
    enabled: true,
  };
}

/** Build the default ActionDescriptor for a given kind (used on kind change). */
function defaultActionForKind(kind: ActionDescriptor['kind']): ActionDescriptor {
  switch (kind) {
    case 'click':        return { kind: 'click', button: 'LEFT' };
    case 'shortcut':     return { kind: 'shortcut', keys: [] };
    case 'launch_app':   return { kind: 'launch_app', path: '' };
    case 'open_url':     return { kind: 'open_url', url: 'https://' };
    case 'type_text':    return { kind: 'type_text', text: '' };
    case 'macro':        return { kind: 'macro', steps: [] };
    case 'pause_toggle': return { kind: 'pause_toggle' };
    case 'ptt':          return { kind: 'ptt' };
    case 'system':       return { kind: 'system', cmd: 'vol_up' };
  }
}

/**
 * Mount the modal. Returns a `close()` function the caller can call to
 * dismiss programmatically (we use this internally on Save/Cancel).
 */
export function openActionEditor(opts: ActionEditorOptions): () => void {
  const draft: GestureBinding = opts.initial
    ? (JSON.parse(JSON.stringify(opts.initial)) as GestureBinding)
    : makeBlankDraft();

  const backdrop = document.createElement('div');
  backdrop.id = 'hc-action-editor-backdrop';
  backdrop.className = 'hc-action-editor-backdrop';
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) {
      cancel();
    }
  });

  const card = document.createElement('div');
  card.id = 'hc-action-editor';
  card.className = 'hc-action-editor';
  card.addEventListener('click', (ev) => ev.stopPropagation());
  backdrop.appendChild(card);

  document.body.appendChild(backdrop);

  const title = document.createElement('h3');
  title.textContent = opts.initial ? 'Modifica binding' : 'Nuovo binding';
  card.appendChild(title);

  // Inline error banner shown above the action buttons on validation failure.
  const errorBanner = document.createElement('div');
  errorBanner.id = 'hc-action-editor-error';
  errorBanner.className = 'hc-action-editor-error';
  errorBanner.style.display = 'none';

  // Gesture + Hand row
  card.appendChild(makeGestureRow(draft));
  card.appendChild(makeHandRow(draft));

  // Composite (toggle + sub-rows)
  card.appendChild(makeCompositeBlock(draft));

  // Enabled toggle
  card.appendChild(makeEnabledRow(draft));

  // Action kind dropdown + dynamic per-kind container.
  const kindContainer = document.createElement('div');
  kindContainer.className = 'hc-field-stack';
  kindContainer.id = 'hc-action-editor-kind-container';
  card.appendChild(kindContainer);

  const kindRow = document.createElement('div');
  kindRow.className = 'hc-field';
  const kindLbl = document.createElement('label');
  kindLbl.textContent = 'Tipo azione';
  kindRow.appendChild(kindLbl);
  const kindSelect = document.createElement('select');
  kindSelect.id = 'hc-action-editor-kind';
  for (const k of ACTION_KINDS) {
    if (opts.hideMacro && k === 'macro') continue;
    const o = document.createElement('option');
    o.value = k;
    o.textContent = ACTION_KIND_LABELS_IT[k];
    if (k === draft.action.kind) o.selected = true;
    kindSelect.appendChild(o);
  }
  kindSelect.addEventListener('change', () => {
    const newKind = kindSelect.value as ActionDescriptor['kind'];
    draft.action = defaultActionForKind(newKind);
    renderParamsForm();
  });
  kindRow.appendChild(kindSelect);
  kindContainer.appendChild(kindRow);

  const paramsHost = document.createElement('div');
  paramsHost.id = 'hc-action-editor-params';
  paramsHost.className = 'hc-field-stack';
  kindContainer.appendChild(paramsHost);

  function renderParamsForm(): void {
    paramsHost.innerHTML = '';
    paramsHost.appendChild(makeParamsForm(draft, opts.deps));
  }
  renderParamsForm();

  card.appendChild(errorBanner);

  // Save / Cancel buttons.
  const actions = document.createElement('div');
  actions.className = 'hc-actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.id = 'hc-action-editor-cancel';
  cancelBtn.textContent = 'Annulla';
  cancelBtn.addEventListener('click', () => cancel());
  actions.appendChild(cancelBtn);

  const saveBtn = document.createElement('button');
  saveBtn.id = 'hc-action-editor-save';
  saveBtn.className = 'hc-primary';
  saveBtn.textContent = 'Salva';
  saveBtn.addEventListener('click', () => {
    const result = validateAndBuild(draft);
    if (!result.ok) {
      errorBanner.textContent = result.error;
      errorBanner.style.display = '';
      return;
    }
    errorBanner.style.display = 'none';
    close();
    opts.onSave(result.binding);
  });
  actions.appendChild(saveBtn);
  card.appendChild(actions);

  function close(): void {
    if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
  }
  function cancel(): void {
    close();
    opts.onCancel();
  }

  return close;
}

/** Validate the draft against the canonical schema; build a friendly error
 *  message on failure so the inline banner can show what went wrong. */
function validateAndBuild(
  draft: GestureBinding,
): { ok: true; binding: GestureBinding } | { ok: false; error: string } {
  // Specific UI-level checks before zod (clearer messages):
  if (draft.action.kind === 'shortcut') {
    if (!draft.action.keys || draft.action.keys.length === 0) {
      return { ok: false, error: 'Registra almeno un tasto per la scorciatoia.' };
    }
    if (draft.action.keys.length > 6) {
      return { ok: false, error: 'Massimo 6 tasti per scorciatoia.' };
    }
    // High-risk shortcut requires explicit acknowledgement.
    if (isHighRiskShortcut(draft.action.keys) && draft.highRiskAcknowledged !== true) {
      return {
        ok: false,
        error: 'Scorciatoia ad alto rischio: spunta "Confermo" per salvare.',
      };
    }
  }
  if (draft.action.kind === 'launch_app' && draft.action.path.trim() === '') {
    return { ok: false, error: 'Specifica un percorso eseguibile.' };
  }
  if (draft.action.kind === 'open_url') {
    if (!/^https?:\/\//i.test(draft.action.url)) {
      return { ok: false, error: 'URL non valido (deve iniziare con http:// o https://).' };
    }
  }
  if (draft.action.kind === 'type_text' && draft.action.text.length > 2000) {
    return { ok: false, error: 'Testo troppo lungo (max 2000 caratteri).' };
  }
  if (draft.action.kind === 'macro' && draft.action.steps.length === 0) {
    return { ok: false, error: 'La macro deve avere almeno un passo.' };
  }

  const parsed = GestureBindingSchema.safeParse(draft);
  if (!parsed.success) {
    const fields = parsed.error.issues
      .map((i) => i.path.join('.') || '<root>')
      .join(', ');
    return { ok: false, error: `Validazione fallita: ${fields}` };
  }
  return { ok: true, binding: parsed.data };
}

// ---- Per-section field builders ------------------------------------------

function makeGestureRow(draft: GestureBinding): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = 'Gesto';
  row.appendChild(lbl);
  const sel = document.createElement('select');
  sel.id = 'hc-action-editor-gesture';
  for (const g of GESTURE_LABELS) {
    const o = document.createElement('option');
    o.value = g;
    o.textContent = g;
    if (g === draft.gesture) o.selected = true;
    sel.appendChild(o);
  }
  // Allow custom gesture strings already saved (swipe_*) — preserve as-is.
  if (!GESTURE_LABELS.includes(draft.gesture as (typeof GESTURE_LABELS)[number])) {
    const o = document.createElement('option');
    o.value = draft.gesture;
    o.textContent = draft.gesture;
    o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => {
    draft.gesture = sel.value;
  });
  row.appendChild(sel);
  return row;
}

function makeHandRow(draft: GestureBinding): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = 'Mano';
  row.appendChild(lbl);
  const sel = document.createElement('select');
  sel.id = 'hc-action-editor-hand';
  for (const h of ['L', 'R', 'Either'] as const) {
    const o = document.createElement('option');
    o.value = h;
    o.textContent = HAND_LABELS_IT[h];
    if (h === draft.hand) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => {
    draft.hand = sel.value as 'L' | 'R' | 'Either';
  });
  row.appendChild(sel);
  return row;
}

function makeCompositeBlock(draft: GestureBinding): HTMLElement {
  const block = document.createElement('div');
  block.className = 'hc-field-stack';

  const toggleRow = document.createElement('div');
  toggleRow.className = 'hc-field';
  const toggleLbl = document.createElement('label');
  toggleLbl.textContent = 'Composito (richiede secondo gesto contemporaneo)';
  toggleRow.appendChild(toggleLbl);
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.id = 'hc-action-editor-composite-toggle';
  toggle.checked = draft.composite !== undefined;
  toggleRow.appendChild(toggle);
  block.appendChild(toggleRow);

  const sub = document.createElement('div');
  sub.className = 'hc-field-stack';
  sub.id = 'hc-action-editor-composite-sub';
  block.appendChild(sub);

  function renderSub(): void {
    sub.innerHTML = '';
    if (!draft.composite) {
      sub.style.display = 'none';
      return;
    }
    sub.style.display = '';
    // Partner gesture
    const gRow = document.createElement('div');
    gRow.className = 'hc-field';
    const gLbl = document.createElement('label');
    gLbl.textContent = 'Gesto partner';
    gRow.appendChild(gLbl);
    const gSel = document.createElement('select');
    gSel.id = 'hc-action-editor-composite-gesture';
    for (const g of GESTURE_LABELS) {
      const o = document.createElement('option');
      o.value = g;
      o.textContent = g;
      if (draft.composite && g === draft.composite.with) o.selected = true;
      gSel.appendChild(o);
    }
    gSel.addEventListener('change', () => {
      if (draft.composite) draft.composite.with = gSel.value;
    });
    gRow.appendChild(gSel);
    sub.appendChild(gRow);

    // Partner hand
    const hRow = document.createElement('div');
    hRow.className = 'hc-field';
    const hLbl = document.createElement('label');
    hLbl.textContent = 'Mano partner';
    hRow.appendChild(hLbl);
    const hSel = document.createElement('select');
    hSel.id = 'hc-action-editor-composite-hand';
    for (const h of ['L', 'R', 'Either'] as const) {
      const o = document.createElement('option');
      o.value = h;
      o.textContent = HAND_LABELS_IT[h];
      if (draft.composite && h === draft.composite.hand) o.selected = true;
      hSel.appendChild(o);
    }
    hSel.addEventListener('change', () => {
      if (draft.composite) draft.composite.hand = hSel.value as 'L' | 'R' | 'Either';
    });
    hRow.appendChild(hSel);
    sub.appendChild(hRow);
  }

  toggle.addEventListener('change', () => {
    if (toggle.checked) {
      draft.composite = { with: 'pinch_thumb_index', hand: 'L' };
    } else {
      delete draft.composite;
    }
    renderSub();
  });
  renderSub();
  return block;
}

function makeEnabledRow(draft: GestureBinding): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = 'Abilitato';
  row.appendChild(lbl);
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.id = 'hc-action-editor-enabled';
  cb.checked = draft.enabled !== false;
  cb.addEventListener('change', () => {
    draft.enabled = cb.checked;
  });
  row.appendChild(cb);
  return row;
}

function makeParamsForm(draft: GestureBinding, deps?: ActionEditorDeps): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'hc-field-stack';
  switch (draft.action.kind) {
    case 'click':
      wrap.appendChild(makeClickForm(draft.action));
      break;
    case 'shortcut':
      wrap.appendChild(makeShortcutForm(draft));
      break;
    case 'launch_app':
      wrap.appendChild(makeLaunchAppForm(draft.action, deps));
      break;
    case 'open_url':
      wrap.appendChild(makeOpenUrlForm(draft.action));
      break;
    case 'type_text':
      wrap.appendChild(makeTypeTextForm(draft.action));
      break;
    case 'macro':
      wrap.appendChild(makeMacroForm(draft.action, deps));
      break;
    case 'pause_toggle': {
      const note = document.createElement('div');
      note.className = 'hc-field';
      note.textContent = 'Nessun parametro — alterna pausa / riprendi.';
      wrap.appendChild(note);
      break;
    }
    case 'ptt': {
      const note = document.createElement('div');
      note.className = 'hc-field';
      note.textContent = 'Nessun parametro — push-to-talk dettatura.';
      wrap.appendChild(note);
      break;
    }
    case 'system':
      wrap.appendChild(makeSystemForm(draft.action));
      break;
  }
  return wrap;
}

function makeClickForm(action: { kind: 'click'; button: 'LEFT' | 'RIGHT' | 'MIDDLE' }): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = 'Pulsante';
  row.appendChild(lbl);
  const sel = document.createElement('select');
  sel.id = 'hc-action-editor-click-button';
  for (const b of ['LEFT', 'RIGHT', 'MIDDLE'] as const) {
    const o = document.createElement('option');
    o.value = b;
    o.textContent = b;
    if (b === action.button) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => {
    action.button = sel.value as 'LEFT' | 'RIGHT' | 'MIDDLE';
  });
  row.appendChild(sel);
  return row;
}

function makeShortcutForm(draft: GestureBinding): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'hc-field-stack';
  const action = draft.action as Extract<ActionDescriptor, { kind: 'shortcut' }>;

  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = 'Scorciatoia';
  row.appendChild(lbl);

  const chordInput = document.createElement('input');
  chordInput.type = 'text';
  chordInput.id = 'hc-action-editor-shortcut-chord';
  chordInput.readOnly = true;
  chordInput.placeholder = 'Click qui e premi i tasti';
  chordInput.value = (action.keys ?? []).join(' + ');
  // Capture key events to record the chord. We deliberately do NOT prevent
  // default for ESC — the panel-level ESC handler should still close.
  chordInput.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') return;
    ev.preventDefault();
    const parts: string[] = [];
    if (ev.ctrlKey) parts.push('Ctrl');
    if (ev.shiftKey) parts.push('Shift');
    if (ev.altKey) parts.push('Alt');
    if (ev.metaKey) parts.push('Win');
    // Only record the printable key when it's not a pure modifier press.
    const k = ev.key;
    const isModifier = k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta';
    if (!isModifier) {
      parts.push(k.length === 1 ? k : k);
    }
    if (parts.length === 0) return;
    action.keys = parts;
    chordInput.value = parts.join(' + ');
    refreshHighRisk();
  });
  row.appendChild(chordInput);

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.id = 'hc-action-editor-shortcut-clear';
  clearBtn.textContent = 'Pulisci';
  clearBtn.addEventListener('click', () => {
    action.keys = [];
    chordInput.value = '';
    refreshHighRisk();
  });
  row.appendChild(clearBtn);
  wrap.appendChild(row);

  // High-risk warning + acknowledgement (TASK #v2.77).
  const warnRow = document.createElement('div');
  warnRow.id = 'hc-action-editor-shortcut-warn';
  warnRow.className = 'hc-field-stack';
  warnRow.style.display = 'none';

  const warnText = document.createElement('div');
  warnText.className = 'hc-field';
  warnText.id = 'hc-action-editor-shortcut-warn-text';
  warnText.textContent =
    'Attenzione: scorciatoia ad alto rischio (può causare blocco/disconnessione).';
  warnRow.appendChild(warnText);

  const ackRow = document.createElement('div');
  ackRow.className = 'hc-field';
  const ackLbl = document.createElement('label');
  ackLbl.textContent = 'Confermo di voler usare questo shortcut';
  ackRow.appendChild(ackLbl);
  const ackInput = document.createElement('input');
  ackInput.type = 'checkbox';
  ackInput.id = 'hc-action-editor-shortcut-ack';
  ackInput.checked = draft.highRiskAcknowledged === true;
  ackInput.addEventListener('change', () => {
    draft.highRiskAcknowledged = ackInput.checked;
  });
  ackRow.appendChild(ackInput);
  warnRow.appendChild(ackRow);
  wrap.appendChild(warnRow);

  function refreshHighRisk(): void {
    const isHigh = isHighRiskShortcut(action.keys ?? []);
    warnRow.style.display = isHigh ? '' : 'none';
    if (!isHigh) {
      // If no longer high-risk, clear the acknowledgement automatically.
      delete draft.highRiskAcknowledged;
      ackInput.checked = false;
    }
  }
  refreshHighRisk();

  return wrap;
}

function makeLaunchAppForm(
  action: Extract<ActionDescriptor, { kind: 'launch_app' }>,
  deps?: ActionEditorDeps,
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'hc-field-stack';

  // Path
  const pathRow = document.createElement('div');
  pathRow.className = 'hc-field';
  const pLbl = document.createElement('label');
  pLbl.textContent = 'Percorso eseguibile';
  pathRow.appendChild(pLbl);
  const pathInput = document.createElement('input');
  pathInput.type = 'text';
  pathInput.id = 'hc-action-editor-launch-path';
  pathInput.value = action.path ?? '';
  pathInput.addEventListener('input', () => {
    action.path = pathInput.value;
  });
  pathRow.appendChild(pathInput);

  const browseBtn = document.createElement('button');
  browseBtn.type = 'button';
  browseBtn.id = 'hc-action-editor-launch-browse';
  browseBtn.textContent = 'Sfoglia…';
  browseBtn.addEventListener('click', async () => {
    if (typeof deps?.pickFile !== 'function') return;
    try {
      const res = await deps.pickFile({
        title: 'Seleziona eseguibile',
        filters: [{ name: 'Eseguibili', extensions: ['exe', 'bat', 'cmd', 'lnk'] }],
      });
      if (res && typeof res.path === 'string' && res.path.length > 0) {
        action.path = res.path;
        pathInput.value = res.path;
      }
    } catch {
      // Swallow — toast is the user-visible feedback path; we never log paths.
    }
  });
  pathRow.appendChild(browseBtn);
  wrap.appendChild(pathRow);

  // Args (one per line)
  const argsRow = document.createElement('div');
  argsRow.className = 'hc-field';
  const aLbl = document.createElement('label');
  aLbl.textContent = 'Argomenti (uno per riga)';
  argsRow.appendChild(aLbl);
  const argsInput = document.createElement('textarea');
  argsInput.id = 'hc-action-editor-launch-args';
  argsInput.rows = 3;
  argsInput.value = (action.args ?? []).join('\n');
  argsInput.addEventListener('input', () => {
    const lines = argsInput.value
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length > 0) {
      action.args = lines;
    } else {
      delete action.args;
    }
  });
  argsRow.appendChild(argsInput);
  wrap.appendChild(argsRow);

  return wrap;
}

function makeOpenUrlForm(action: Extract<ActionDescriptor, { kind: 'open_url' }>): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = 'URL';
  row.appendChild(lbl);
  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'hc-action-editor-url';
  input.value = action.url ?? '';
  input.addEventListener('input', () => {
    action.url = input.value;
  });
  row.appendChild(input);
  return row;
}

function makeTypeTextForm(action: Extract<ActionDescriptor, { kind: 'type_text' }>): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'hc-field-stack';
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = 'Testo';
  row.appendChild(lbl);
  const input = document.createElement('textarea');
  input.id = 'hc-action-editor-type-text';
  input.rows = 4;
  input.value = action.text ?? '';
  const counter = document.createElement('span');
  counter.className = 'hc-value';
  counter.id = 'hc-action-editor-type-text-count';
  function refreshCounter(): void {
    counter.textContent = `${input.value.length} / 2000`;
  }
  refreshCounter();
  input.addEventListener('input', () => {
    action.text = input.value;
    refreshCounter();
  });
  row.appendChild(input);
  row.appendChild(counter);
  wrap.appendChild(row);
  return wrap;
}

function makeMacroForm(
  action: Extract<ActionDescriptor, { kind: 'macro' }>,
  deps?: ActionEditorDeps,
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'hc-field-stack';
  wrap.id = 'hc-action-editor-macro';

  const list = document.createElement('div');
  list.id = 'hc-action-editor-macro-list';
  list.className = 'hc-field-stack';
  wrap.appendChild(list);

  function refresh(): void {
    list.innerHTML = '';
    action.steps.forEach((step, idx) => {
      const stepRow = document.createElement('div');
      stepRow.className = 'hc-field-stack';
      stepRow.dataset['index'] = String(idx);

      // Kind dropdown for the sub-action.
      const kindRow = document.createElement('div');
      kindRow.className = 'hc-field';
      const kLbl = document.createElement('label');
      kLbl.textContent = `Passo ${idx + 1} — tipo`;
      kindRow.appendChild(kLbl);
      const kSel = document.createElement('select');
      kSel.className = 'hc-action-editor-macro-step-kind';
      for (const k of ACTION_KINDS) {
        // Depth-1 cap: macro inside macro is rejected.
        if (k === 'macro') continue;
        const o = document.createElement('option');
        o.value = k;
        o.textContent = ACTION_KIND_LABELS_IT[k];
        if (k === step.action.kind) o.selected = true;
        kSel.appendChild(o);
      }
      kSel.addEventListener('change', () => {
        step.action = defaultActionForKind(kSel.value as ActionDescriptor['kind']);
        refresh();
      });
      kindRow.appendChild(kSel);
      stepRow.appendChild(kindRow);

      // Per-step nested params form (recursion-aware: macro hidden inside).
      // We reuse makeParamsForm by wrapping the step's action in a synthetic
      // GestureBinding-shaped object — but `makeShortcutForm` reads `draft`
      // for the high-risk acknowledgement, which doesn't apply here. So we
      // inline a slimmer renderer for sub-actions.
      const subParams = document.createElement('div');
      subParams.className = 'hc-field-stack';
      subParams.appendChild(renderSubAction(step.action, deps));
      stepRow.appendChild(subParams);

      // Delay
      const delayRow = document.createElement('div');
      delayRow.className = 'hc-field';
      const dLbl = document.createElement('label');
      dLbl.textContent = 'Pausa dopo (ms)';
      delayRow.appendChild(dLbl);
      const dInput = document.createElement('input');
      dInput.type = 'number';
      dInput.className = 'hc-action-editor-macro-step-delay';
      dInput.min = '0';
      dInput.max = '5000';
      dInput.value = String(step.delayMs ?? 0);
      dInput.addEventListener('input', () => {
        const n = Number(dInput.value);
        if (Number.isFinite(n) && n >= 0) {
          step.delayMs = Math.floor(n);
        }
      });
      delayRow.appendChild(dInput);
      stepRow.appendChild(delayRow);

      // Remove
      const rmRow = document.createElement('div');
      rmRow.className = 'hc-field';
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'hc-action-editor-macro-step-remove';
      rmBtn.textContent = 'Rimuovi passo';
      rmBtn.addEventListener('click', () => {
        action.steps.splice(idx, 1);
        refresh();
      });
      rmRow.appendChild(rmBtn);
      stepRow.appendChild(rmRow);

      list.appendChild(stepRow);
    });
  }

  const addRow = document.createElement('div');
  addRow.className = 'hc-field';
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.id = 'hc-action-editor-macro-add';
  addBtn.textContent = 'Aggiungi passo';
  addBtn.addEventListener('click', () => {
    if (action.steps.length >= 20) return;
    action.steps.push({ action: { kind: 'click', button: 'LEFT' } });
    refresh();
  });
  addRow.appendChild(addBtn);
  wrap.appendChild(addRow);

  refresh();
  return wrap;
}

/** Render a slim parameter form for one sub-action inside a macro. No
 *  high-risk acknowledgement (the parent binding's flag covers the whole
 *  macro). Macro-inside-macro is rejected by the schema. */
function renderSubAction(action: ActionDescriptor, deps?: ActionEditorDeps): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'hc-field-stack';
  switch (action.kind) {
    case 'click':
      wrap.appendChild(makeClickForm(action));
      break;
    case 'shortcut': {
      // Reduced shortcut form (no high-risk warning section).
      const row = document.createElement('div');
      row.className = 'hc-field';
      const lbl = document.createElement('label');
      lbl.textContent = 'Scorciatoia';
      row.appendChild(lbl);
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.readOnly = true;
      inp.placeholder = 'Premi tasti';
      inp.value = (action.keys ?? []).join(' + ');
      inp.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') return;
        ev.preventDefault();
        const parts: string[] = [];
        if (ev.ctrlKey) parts.push('Ctrl');
        if (ev.shiftKey) parts.push('Shift');
        if (ev.altKey) parts.push('Alt');
        if (ev.metaKey) parts.push('Win');
        const k = ev.key;
        const isMod = k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta';
        if (!isMod) parts.push(k);
        if (parts.length === 0) return;
        action.keys = parts;
        inp.value = parts.join(' + ');
      });
      row.appendChild(inp);
      wrap.appendChild(row);
      break;
    }
    case 'launch_app':
      wrap.appendChild(makeLaunchAppForm(action, deps));
      break;
    case 'open_url':
      wrap.appendChild(makeOpenUrlForm(action));
      break;
    case 'type_text':
      wrap.appendChild(makeTypeTextForm(action));
      break;
    case 'pause_toggle':
    case 'ptt': {
      const note = document.createElement('div');
      note.className = 'hc-field';
      note.textContent = 'Nessun parametro.';
      wrap.appendChild(note);
      break;
    }
    case 'system':
      wrap.appendChild(makeSystemForm(action));
      break;
    case 'macro': {
      // Should not be reachable (the kind dropdown excludes macro for sub-actions).
      const macroNote = document.createElement('div');
      macroNote.className = 'hc-field';
      macroNote.textContent = 'Macro annidate non supportate.';
      wrap.appendChild(macroNote);
      break;
    }
  }
  return wrap;
}

function makeSystemForm(action: Extract<ActionDescriptor, { kind: 'system' }>): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = 'Comando';
  row.appendChild(lbl);
  const sel = document.createElement('select');
  sel.id = 'hc-action-editor-system-cmd';
  for (const c of SYSTEM_CMDS) {
    const o = document.createElement('option');
    o.value = c;
    o.textContent = SYSTEM_CMD_LABELS_IT[c];
    if (c === action.cmd) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => {
    action.cmd = sel.value as (typeof SYSTEM_CMDS)[number];
  });
  row.appendChild(sel);
  return row;
}
