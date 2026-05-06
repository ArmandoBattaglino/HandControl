// HandControl — SettingsPanel (PRD §11.18, §4.7, TASK #54).
//
// Vanilla-TS toggleable settings panel mounted by AppRoot. We deliberately
// avoid any UI framework — the panel is mounted on demand, rendered once per
// open, and torn down on close. Total dependency surface for the renderer is
// MediaPipe + the OneEuro filter; pulling in React/Vue here would dwarf the
// rest of the codebase.
//
// Bridge usage: every IPC call goes through `window.handcontrol.*`. We never
// touch `ipcRenderer` directly. The panel re-reads settings on open, so any
// out-of-band write (e.g. a subsequent `onSettingsUpdated` event) is reflected
// without a full re-mount.
//
// The panel's DOM subtree is a single `#hc-settings-backdrop` div that
// encapsulates the modal scrim + the floating card. The CSS variables in
// `settings.css` use the same cyan/magenta palette as the OverlayRenderer.

import './settings.css';
import type { BindingProfile, GestureBinding } from '@shared/bindings';
import { renderBindingsTab, type BindingsTabState } from './BindingsTab';

// We intentionally keep the Settings shape local rather than importing from
// `@main/settings/SettingsStore` — the renderer must not reach into main code.
// The shape mirrors PRD §7.5 / SettingsStore.DEFAULT_SETTINGS.
export interface FilterSettings {
  mincutoff: number;
  beta: number;
  dcutoff: number;
}

/** Optional v2 calibration payload — null until the wizard completes. */
export interface RendererCalibration {
  activeRect: { x1: number; y1: number; x2: number; y2: number };
  pinchThreshold: number;
  openPalmRadius: number;
  dominantHand: 'L' | 'R';
  referenceHandSize: number;
  completedAt: string;
}

/** v2 ghost-overlay config (TASK #v2.29). Mirrors @shared/settings-v2. */
export interface RendererGhostOverlay {
  enabled: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
  showCamera: boolean;
  showSkeleton: boolean;
  showStateLabel: boolean;
}

/** v2 cursor-feedback config (TASK #v2.43). Mirrors @shared/settings-v2. */
export interface RendererCursorFeedbackColors {
  LEFT: string;
  RIGHT: string;
  DRAG: string;
  COPY: string;
  PASTE: string;
}
export interface RendererCursorFeedback {
  enabled: boolean;
  ring: boolean;
  trail: boolean;
  aura: boolean;
  ripple: boolean;
  flash: boolean;
  sound: boolean;
  colors: RendererCursorFeedbackColors;
}

export interface RendererSettings {
  model: 'tiny' | 'base' | 'small';
  modelDownloadedSmall: boolean;
  backgroundMode: boolean;
  pausedByDefault: boolean;
  clickSoundVolume: number;
  filter: FilterSettings;
  pinchThreshold: number;
  panicHotkey: string;
  schemaVersion: number;
  /** v2 — present once SettingsV2 has been loaded; main returns null + false. */
  calibration?: RendererCalibration | null;
  calibrationCompleted?: boolean;
  /** v2 — auto-launch toggle (TASK #v2.31). */
  autoLaunchAtLogin?: boolean;
  /** v2 — ghost overlay config (TASK #v2.29). */
  ghostOverlay?: RendererGhostOverlay;
  /** v2 — cursor feedback config (TASK #v2.43). */
  cursorFeedback?: RendererCursorFeedback;
  /** v2 — binding profiles (Feature 4). */
  bindingProfiles?: BindingProfile[];
  /** v2 — currently active profile id. */
  activeProfileId?: string;
  /** cursor-smoothness-optimization Phase 3 — pointer acceleration tuning. */
  cursorAccel?: {
    enabled: boolean;
    baseGain: number;
    accelGain: number;
    vMin: number;
    vMax: number;
  };
  /** BUG-04 follow-up — gesto pausa (entrambe le mani aperte ≥ 1500ms).
   *  Default false: scattava troppo facilmente in dogfood. */
  pauseGestureEnabled?: boolean;
}

interface PanelDeps {
  /** Read settings from main. Falls back to RPC handler in IPCBridge. */
  getSettings: () => Promise<RendererSettings>;
  /** Write a partial patch. Returns full settings post-merge. */
  setSettings: (patch: Partial<RendererSettings>) => Promise<RendererSettings | unknown>;
  /** Trigger small-model download. Resolves on success or rejects with error. */
  downloadModel: (variant: 'base' | 'small') => Promise<unknown>;
  /** Subscribe to external `settings:updated` so the open panel can refresh. */
  onSettingsUpdated: (cb: (e: { settings: RendererSettings }) => void) => () => void;
  /** F2-panel "Ricalibra mani" button → AppRoot starts the wizard (TASK #v2.17). */
  onStartCalibration?: () => void;
  /**
   * Toggle backgroundMode (TASK #v2.21). When enabling, main shows a confirm
   * dialog; the panel reflects the user's choice. Returns `{ ok: boolean }`.
   * Optional — older callers without v2 support fall back to a plain
   * setSettings({ backgroundMode }).
   */
  setBackgroundMode?: (enabled: boolean) => Promise<{ ok: boolean }>;
  /**
   * Toggle Windows auto-launch (TASK #v2.31). Calls
   * `app.setLoginItemSettings` in main.
   */
  setAutoLaunch?: (enabled: boolean) => Promise<{ ok: boolean }>;
  /**
   * Optional file-picker bridge (TASK #v2.75). Wired by AppRoot when the
   * preload exposes `pickFile`; ActionEditor's launch_app form calls it.
   */
  pickFile?: (opts?: {
    title?: string;
    filters?: { name: string; extensions: string[] }[];
  }) => Promise<{ path: string | null }>;
  /**
   * Test-mode bridge (TASK #v2.79). Returns the live BindingDispatcher so
   * the BindingsTab can narrow its profile to a single binding for testing.
   * Returns null when the dispatcher is not connected (e.g. older preload).
   */
  getDispatcher?: () => {
    setProfile: (p: BindingProfile | null) => void;
    getProfile: () => BindingProfile | null;
  } | null;
  /**
   * Show a toast (BindingsTab uses this for "Profilo non valido" etc.).
   * Optional — older callers fall back to console.warn-equivalent behavior.
   */
  showToast?: (toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }) => void;
  /**
   * cursor-smoothness-optimization AC-3.4: live FPS read-out shown in the
   * Advanced section. AppRoot wires this to `tracker.getFps()`. Optional —
   * older callers (and tests without a tracker) just see a "n/a" line.
   */
  getFps?: () => number;
  /**
   * BUG-04 zero-gap diagnostics. AppRoot wires this to
   * `tracker.getDiagnostics()`. Optional — older callers don't see the
   * extra rows.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getDiagnostics?: () => any | null;
  /** BUG-04: reset all tracking diagnostics counters. */
  resetDiagnostics?: () => void;
}

/** Defaults for ghostOverlay in case the loaded settings omit it (v1 file). */
function defaultGhost(): RendererGhostOverlay {
  return {
    enabled: true,
    x: -1,
    y: -1,
    w: 200,
    h: 120,
    opacity: 0.85,
    showCamera: true,
    showSkeleton: true,
    showStateLabel: true,
  };
}

/** Defaults for cursorFeedback in case the loaded settings omit it (v1 file). */
function defaultFeedback(): RendererCursorFeedback {
  return {
    enabled: true,
    ring: true,
    trail: false,
    aura: false,
    ripple: true,
    flash: false,
    sound: true,
    colors: {
      LEFT: '#00E5FF',
      RIGHT: '#FF2EC4',
      DRAG: '#FFB020',
      COPY: '#3CFF8E',
      PASTE: '#B85CFF',
    },
  };
}

let mountedRoot: HTMLDivElement | null = null;
let unsubscribe: (() => void) | null = null;

/** Toggle the panel mounted state. Reads settings on open. */
export async function toggleSettingsPanel(deps: PanelDeps): Promise<void> {
  if (mountedRoot) {
    closePanel();
    return;
  }
  await openPanel(deps);
}

/** Programmatically close the panel (idempotent). */
export function closePanel(): void {
  if (!mountedRoot) return;
  if (unsubscribe) {
    try { unsubscribe(); } catch { /* noop */ }
    unsubscribe = null;
  }
  if (mountedRoot.parentNode) {
    mountedRoot.parentNode.removeChild(mountedRoot);
  }
  mountedRoot = null;
}

/** True if the panel is currently mounted. Exposed for tests + AppRoot. */
export function isPanelOpen(): boolean {
  return mountedRoot !== null;
}

/** Open the panel — fetch current settings, render, wire submit/cancel. */
async function openPanel(deps: PanelDeps): Promise<void> {
  if (mountedRoot) return;

  let initial: RendererSettings;
  try {
    initial = await deps.getSettings();
  } catch (err) {
    // Fail-safe: do nothing visible if settings RPC fails. Toast goes through
    // OverlayRenderer not the panel.
    // eslint-disable-next-line no-console
    console.warn('[SettingsPanel] getSettings failed:', err);
    return;
  }

  const root = document.createElement('div');
  root.id = 'hc-settings-backdrop';
  root.addEventListener('click', (ev) => {
    // Click outside the panel card → cancel + close.
    if (ev.target === root) closePanel();
  });
  document.body.appendChild(root);
  mountedRoot = root;

  // Working copy — the user's edits live here until "Save".
  const draft: RendererSettings = JSON.parse(JSON.stringify(initial)) as RendererSettings;

  renderPanel(root, draft, deps);

  // Refresh on external updates so two windows / multiple panels don't drift.
  unsubscribe = deps.onSettingsUpdated(({ settings }) => {
    if (!mountedRoot) return;
    Object.assign(draft, settings);
    renderPanel(root, draft, deps);
  });
}

function renderPanel(root: HTMLDivElement, draft: RendererSettings, deps: PanelDeps): void {
  // Replace contents (not the root) so the backdrop click handler stays intact.
  root.innerHTML = '';
  const panel = document.createElement('div');
  panel.id = 'hc-settings-panel';
  panel.addEventListener('click', (ev) => ev.stopPropagation());
  root.appendChild(panel);

  panel.appendChild(makeHeader());

  // Tab structure (TASK #v2.71) — buttons row + per-tab content panes. ALL
  // panes are mounted eagerly; switching just toggles `display`. Eager mount
  // matters for backwards compat with the existing SettingsPanel tests which
  // look up controls by id (e.g. `hc-set-bg`, `hc-set-volume`) regardless of
  // which tab is active.
  const tabBar = document.createElement('div');
  tabBar.className = 'hc-tab-bar';
  tabBar.id = 'hc-tab-bar';
  panel.appendChild(tabBar);

  const tabPanesHost = document.createElement('div');
  tabPanesHost.className = 'hc-tab-panes';
  tabPanesHost.id = 'hc-tab-panes';
  panel.appendChild(tabPanesHost);

  const tabs: Array<{ id: string; label: string; build: () => HTMLElement }> = [
    { id: 'generale', label: 'Generale', build: () => buildGeneralePane(draft, deps) },
    { id: 'sfondo', label: 'Sfondo & Ghost', build: () => makeBackgroundSection(draft, deps) },
    { id: 'feedback', label: 'Feedback', build: () => makeFeedbackSection(draft) },
    { id: 'gesti', label: 'Gesti', build: () => buildGestiPane(draft, deps) },
    { id: 'avanzate', label: 'Avanzate', build: () => makeAdvancedSection(draft, deps) },
  ];

  const panes: Record<string, HTMLElement> = {};
  const tabBtns: Record<string, HTMLButtonElement> = {};
  for (const t of tabs) {
    const btn = document.createElement('button');
    btn.id = `hc-tab-btn-${t.id}`;
    btn.className = 'hc-tab-btn';
    btn.textContent = t.label;
    btn.addEventListener('click', () => {
      activateTab(t.id);
    });
    tabBar.appendChild(btn);
    tabBtns[t.id] = btn;

    const pane = document.createElement('div');
    pane.id = `hc-tab-pane-${t.id}`;
    pane.className = 'hc-tab-pane';
    pane.appendChild(t.build());
    panes[t.id] = pane;
    tabPanesHost.appendChild(pane);
  }

  function activateTab(id: string): void {
    for (const k of Object.keys(panes)) {
      const pane = panes[k];
      if (pane) pane.style.display = k === id ? '' : 'none';
      const btn = tabBtns[k];
      if (btn) {
        btn.className = k === id ? 'hc-tab-btn hc-tab-btn-active' : 'hc-tab-btn';
      }
    }
  }
  activateTab('generale');

  panel.appendChild(makeActions(draft, deps));
}

/** Combined "Generale" tab content: model + behavior + audio + calibration.
 *  Mirrors the v1 panel's ordering but excludes sections moved to other tabs.
 */
function buildGeneralePane(draft: RendererSettings, deps: PanelDeps): HTMLElement {
  const wrap = document.createElement('div');
  wrap.appendChild(makeModelSection(draft, deps));
  wrap.appendChild(makeBehaviorSection(draft));
  wrap.appendChild(makeAudioSection(draft));
  wrap.appendChild(makeCalibrationSection(draft, deps));
  return wrap;
}

/** "Gesti" tab — wraps the BindingsTab module. Lazily defaults
 *  `bindingProfiles` + `activeProfileId` on draft so v1 settings (without v2
 *  fields) get a sane editor view. */
function buildGestiPane(draft: RendererSettings, deps: PanelDeps): HTMLElement {
  const host = document.createElement('div');
  host.id = 'hc-bindings-tab-host';
  // Lazy default — never overwrite an existing array.
  if (!Array.isArray(draft.bindingProfiles) || draft.bindingProfiles.length === 0) {
    // Minimal fallback profile so the tab has something to render. Real
    // settings (v2) ship with the default profile already.
    draft.bindingProfiles = [
      {
        id: 'fallback-default',
        name: 'Default',
        bindings: [] as GestureBinding[],
        createdAt: new Date().toISOString(),
      },
    ];
  }
  if (typeof draft.activeProfileId !== 'string' || draft.activeProfileId.length === 0) {
    draft.activeProfileId = draft.bindingProfiles[0]?.id ?? '';
  }
  const state: BindingsTabState = {
    profiles: draft.bindingProfiles,
    activeProfileId: draft.activeProfileId,
  };
  const tabDeps = {
    showToast: deps.showToast ?? ((_t) => { /* noop */ }),
    setSettings: async (patch: { bindingProfiles?: BindingProfile[]; activeProfileId?: string }) => {
      // Mirror onto draft so panel-level Save persists the latest array too.
      if (patch.bindingProfiles) draft.bindingProfiles = patch.bindingProfiles;
      if (typeof patch.activeProfileId === 'string') {
        draft.activeProfileId = patch.activeProfileId;
      }
      return deps.setSettings(patch as Partial<RendererSettings>);
    },
    ...(typeof deps.pickFile === 'function' ? { pickFile: deps.pickFile } : {}),
    ...(typeof deps.getDispatcher === 'function' ? { getDispatcher: deps.getDispatcher } : {}),
  };
  renderBindingsTab(host, state, tabDeps);
  return host;
}

function makeCalibrationSection(draft: RendererSettings, deps: PanelDeps): HTMLElement {
  const sec = makeSection('Calibrazione');
  const row = document.createElement('div');
  row.className = 'hc-field';

  const lbl = document.createElement('label');
  lbl.textContent = 'Stato';
  row.appendChild(lbl);

  const last = document.createElement('span');
  last.className = 'hc-value';
  last.id = 'hc-cal-last';
  const cal = draft.calibration ?? null;
  last.textContent = `Ultima calibrazione: ${cal && cal.completedAt ? cal.completedAt : 'mai'}`;
  row.appendChild(last);

  const btn = document.createElement('button');
  btn.id = 'hc-cal-recalibrate';
  btn.textContent = 'Ricalibra mani';
  btn.addEventListener('click', () => {
    closePanel();
    if (typeof deps.onStartCalibration === 'function') {
      deps.onStartCalibration();
    }
  });
  row.appendChild(btn);

  sec.appendChild(row);
  return sec;
}

function makeHeader(): HTMLElement {
  const wrap = document.createElement('div');
  const h = document.createElement('h2');
  h.textContent = 'HandControl Settings';
  wrap.appendChild(h);
  const sub = document.createElement('div');
  sub.className = 'hc-subtitle';
  sub.textContent = 'F2 to toggle  ·  F1 cheatsheet  ·  Esc panic exit';
  wrap.appendChild(sub);
  return wrap;
}

function makeSection(title: string): HTMLElement {
  const sec = document.createElement('div');
  sec.className = 'hc-section';
  const t = document.createElement('div');
  t.className = 'hc-section-title';
  t.textContent = title;
  sec.appendChild(t);
  return sec;
}

function makeModelSection(draft: RendererSettings, deps: PanelDeps): HTMLElement {
  const sec = makeSection('Whisper model');
  // Model selector
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = 'Model';
  row.appendChild(lbl);

  const select = document.createElement('select');
  select.id = 'hc-set-model';
  const opts: Array<{ value: 'tiny' | 'base' | 'small'; text: string; disabled: boolean }> = [
    { value: 'tiny', text: 'tiny (più veloce, fallback se base crasha)', disabled: false },
    { value: 'base', text: 'base (qualità media, ships built-in)', disabled: false },
    {
      value: 'small',
      text: draft.modelDownloadedSmall ? 'small (qualità migliore, scaricato)' : 'small (qualità migliore, da scaricare)',
      disabled: !draft.modelDownloadedSmall,
    },
  ];
  for (const o of opts) {
    const el = document.createElement('option');
    el.value = o.value;
    el.textContent = o.text;
    if (o.disabled) el.disabled = true;
    if (o.value === draft.model) el.selected = true;
    select.appendChild(el);
  }
  select.addEventListener('change', () => {
    draft.model = select.value as 'tiny' | 'base' | 'small';
  });
  row.appendChild(select);
  sec.appendChild(row);

  // Download button + status
  const dlRow = document.createElement('div');
  dlRow.className = 'hc-field';
  const dlLbl = document.createElement('label');
  dlLbl.textContent = 'Download "small" model (~466 MB)';
  dlRow.appendChild(dlLbl);

  const status = document.createElement('span');
  status.className = 'hc-download-status';
  status.id = 'hc-download-status';

  const btn = document.createElement('button');
  btn.className = 'hc-download';
  btn.textContent = draft.modelDownloadedSmall ? 'Downloaded' : 'Download';
  btn.disabled = draft.modelDownloadedSmall;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Downloading…';
    status.textContent = 'fetching from Hugging Face…';
    try {
      await deps.downloadModel('small');
      btn.textContent = 'Downloaded';
      status.textContent = '';
      draft.modelDownloadedSmall = true;
      // Re-enable the small option in the select.
      const small = select.querySelector('option[value="small"]') as HTMLOptionElement | null;
      if (small) {
        small.disabled = false;
        small.textContent = 'small (downloaded)';
      }
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Retry';
      status.textContent = err instanceof Error ? err.message : 'download failed';
    }
  });

  dlRow.appendChild(status);
  dlRow.appendChild(btn);
  sec.appendChild(dlRow);

  return sec;
}

function makeBehaviorSection(draft: RendererSettings): HTMLElement {
  const sec = makeSection('Behavior');
  sec.appendChild(makeToggle('Background mode (keep tracking when minimized)', draft.backgroundMode, (v) => {
    draft.backgroundMode = v;
  }, 'hc-set-bg'));
  sec.appendChild(makeToggle('Start in PAUSED state', draft.pausedByDefault, (v) => {
    draft.pausedByDefault = v;
  }, 'hc-set-paused'));
  return sec;
}

/**
 * Background & Overlay section (TASK #v2.29). Surfaces:
 *   - "Modalità background" toggle — calls setBackgroundMode RPC; main shows
 *     a confirmation dialog on enable.
 *   - "Avvia con Windows" — calls setAutoLaunch RPC.
 *   - Ghost-overlay sub-section (toggle + sliders + 3 visibility checkboxes),
 *     greyed out when backgroundMode === false (the ghost is meaningful only
 *     in background mode).
 *
 * The bg + autoLaunch toggles fire RPCs immediately rather than waiting for
 * Save — this matches the dialog-on-enable UX (otherwise the user clicks the
 * toggle and nothing happens until they hit Save). Ghost-overlay tweaks DO
 * batch into the Save action like the rest of the panel.
 */
function makeBackgroundSection(draft: RendererSettings, deps: PanelDeps): HTMLElement {
  const sec = makeSection('Sfondo & Ghost');

  const ghost: RendererGhostOverlay = draft.ghostOverlay ?? defaultGhost();
  draft.ghostOverlay = ghost;

  // ---- Background-mode toggle (live RPC, with confirm dialog on enable) ----
  const bgRow = document.createElement('div');
  bgRow.className = 'hc-field';
  const bgLbl = document.createElement('label');
  bgLbl.textContent = 'Modalità background (continua tracking quando minimizzato)';
  bgLbl.htmlFor = 'hc-set-bgmode';
  bgRow.appendChild(bgLbl);

  const bgInput = document.createElement('input');
  bgInput.type = 'checkbox';
  bgInput.id = 'hc-set-bgmode';
  bgInput.checked = draft.backgroundMode === true;
  bgInput.addEventListener('change', () => {
    const want = bgInput.checked;
    if (typeof deps.setBackgroundMode === 'function') {
      void deps.setBackgroundMode(want).then((res) => {
        // Main may decline (user cancelled the dialog) — reflect the truth.
        const ok = res && res.ok === true;
        if (!ok) {
          bgInput.checked = false;
          draft.backgroundMode = false;
        } else {
          draft.backgroundMode = want;
        }
        updateGhostDisabled();
      }).catch(() => {
        bgInput.checked = false;
        draft.backgroundMode = false;
        updateGhostDisabled();
      });
    } else {
      // Fallback path for v1 callers — just mutate the draft and let Save
      // persist. No confirm dialog in this branch (acceptable: tests stub it).
      draft.backgroundMode = want;
      updateGhostDisabled();
    }
  });
  bgRow.appendChild(bgInput);
  sec.appendChild(bgRow);

  // ---- Auto-launch toggle (live RPC) -------------------------------------
  const alRow = document.createElement('div');
  alRow.className = 'hc-field';
  const alLbl = document.createElement('label');
  alLbl.textContent = 'Avvia con Windows';
  alLbl.htmlFor = 'hc-set-autolaunch';
  alRow.appendChild(alLbl);

  const alInput = document.createElement('input');
  alInput.type = 'checkbox';
  alInput.id = 'hc-set-autolaunch';
  alInput.checked = draft.autoLaunchAtLogin === true;
  alInput.addEventListener('change', () => {
    const want = alInput.checked;
    draft.autoLaunchAtLogin = want;
    if (typeof deps.setAutoLaunch === 'function') {
      void deps.setAutoLaunch(want).catch(() => {
        // OS write failed — revert visual state.
        alInput.checked = !want;
        draft.autoLaunchAtLogin = !want;
      });
    }
  });
  alRow.appendChild(alInput);
  sec.appendChild(alRow);

  // ---- Ghost-overlay sub-section (greyed when backgroundMode=false) -------
  const ghostWrap = document.createElement('div');
  ghostWrap.id = 'hc-ghost-subsection';
  ghostWrap.className = 'hc-field-stack';
  sec.appendChild(ghostWrap);

  const subTitle = document.createElement('div');
  subTitle.className = 'hc-section-title';
  subTitle.textContent = 'Overlay fantasma';
  subTitle.style.marginTop = '4px';
  ghostWrap.appendChild(subTitle);

  ghostWrap.appendChild(
    makeToggle('Mostra overlay quando minimizzato', ghost.enabled, (v) => {
      ghost.enabled = v;
    }, 'hc-set-ghost-enabled'),
  );
  ghostWrap.appendChild(
    makeSlider('Opacità', ghost.opacity, 0.3, 1.0, 0.05, (v) => {
      ghost.opacity = v;
    }, 'hc-set-ghost-opacity', (v) => v.toFixed(2)),
  );
  ghostWrap.appendChild(
    makeSlider('Larghezza', ghost.w, 120, 800, 10, (v) => {
      ghost.w = Math.round(v);
    }, 'hc-set-ghost-w', (v) => `${Math.round(v)} px`),
  );
  ghostWrap.appendChild(
    makeSlider('Altezza', ghost.h, 80, 600, 10, (v) => {
      ghost.h = Math.round(v);
    }, 'hc-set-ghost-h', (v) => `${Math.round(v)} px`),
  );
  ghostWrap.appendChild(
    makeToggle('Mostra webcam (placeholder neon)', ghost.showCamera, (v) => {
      ghost.showCamera = v;
    }, 'hc-set-ghost-camera'),
  );
  ghostWrap.appendChild(
    makeToggle('Mostra skeleton', ghost.showSkeleton, (v) => {
      ghost.showSkeleton = v;
    }, 'hc-set-ghost-skeleton'),
  );
  ghostWrap.appendChild(
    makeToggle('Mostra etichetta stato', ghost.showStateLabel, (v) => {
      ghost.showStateLabel = v;
    }, 'hc-set-ghost-state'),
  );

  function updateGhostDisabled(): void {
    const off = draft.backgroundMode !== true;
    ghostWrap.style.opacity = off ? '0.45' : '1';
    ghostWrap.style.pointerEvents = off ? 'none' : 'auto';
  }
  updateGhostDisabled();

  return sec;
}

/**
 * Feedback cursore & click section (TASK #v2.43, AREA v2-5 Feature 3-bis).
 * Surfaces the global cursor-feedback overlay's toggles + per-action colors.
 *
 *   - Master "Mostra feedback" toggle drives cursorFeedback.enabled
 *   - Movimento sub-section: ring, trail, aura
 *   - Click sub-section: ripple, flash, sound
 *   - Colori section: 5 HTML <input type="color"> pickers
 *
 * All edits batch into the Save patch — there's no live RPC for these (the
 * feedback window picks up changes via settings:updated → setConfig).
 */
function makeFeedbackSection(draft: RendererSettings): HTMLElement {
  const sec = makeSection('Feedback cursore & click');

  const fb: RendererCursorFeedback = draft.cursorFeedback ?? defaultFeedback();
  draft.cursorFeedback = fb;

  // Master toggle.
  sec.appendChild(
    makeToggle('Mostra feedback', fb.enabled, (v) => {
      fb.enabled = v;
      updateFeedbackDisabled();
    }, 'hc-set-fb-enabled'),
  );

  // Container for the rest of the controls — greyed when master is off.
  const detail = document.createElement('div');
  detail.id = 'hc-fb-detail';
  detail.className = 'hc-field-stack';
  sec.appendChild(detail);

  // Movement effects.
  const moveTitle = document.createElement('div');
  moveTitle.className = 'hc-section-title';
  moveTitle.textContent = 'Movimento';
  moveTitle.style.marginTop = '4px';
  detail.appendChild(moveTitle);
  detail.appendChild(
    makeToggle('Cerchio neon', fb.ring, (v) => {
      fb.ring = v;
    }, 'hc-set-fb-ring'),
  );
  detail.appendChild(
    makeToggle('Scia cometa', fb.trail, (v) => {
      fb.trail = v;
    }, 'hc-set-fb-trail'),
  );
  detail.appendChild(
    makeToggle('Aura pulsante', fb.aura, (v) => {
      fb.aura = v;
    }, 'hc-set-fb-aura'),
  );

  // Click effects.
  const clickTitle = document.createElement('div');
  clickTitle.className = 'hc-section-title';
  clickTitle.textContent = 'Click';
  clickTitle.style.marginTop = '4px';
  detail.appendChild(clickTitle);
  detail.appendChild(
    makeToggle("Onda d'urto", fb.ripple, (v) => {
      fb.ripple = v;
    }, 'hc-set-fb-ripple'),
  );
  detail.appendChild(
    makeToggle('Lampo', fb.flash, (v) => {
      fb.flash = v;
    }, 'hc-set-fb-flash'),
  );
  detail.appendChild(
    makeToggle('Suono', fb.sound, (v) => {
      fb.sound = v;
    }, 'hc-set-fb-sound'),
  );

  // Colors.
  const colorTitle = document.createElement('div');
  colorTitle.className = 'hc-section-title';
  colorTitle.textContent = 'Colori';
  colorTitle.style.marginTop = '4px';
  detail.appendChild(colorTitle);
  detail.appendChild(
    makeColorPicker('Click sinistro', fb.colors.LEFT, (v) => {
      fb.colors.LEFT = v;
    }, 'hc-set-fb-color-left'),
  );
  detail.appendChild(
    makeColorPicker('Click destro', fb.colors.RIGHT, (v) => {
      fb.colors.RIGHT = v;
    }, 'hc-set-fb-color-right'),
  );
  detail.appendChild(
    makeColorPicker('Trascinamento', fb.colors.DRAG, (v) => {
      fb.colors.DRAG = v;
    }, 'hc-set-fb-color-drag'),
  );
  detail.appendChild(
    makeColorPicker('Copia', fb.colors.COPY, (v) => {
      fb.colors.COPY = v;
    }, 'hc-set-fb-color-copy'),
  );
  detail.appendChild(
    makeColorPicker('Incolla', fb.colors.PASTE, (v) => {
      fb.colors.PASTE = v;
    }, 'hc-set-fb-color-paste'),
  );

  function updateFeedbackDisabled(): void {
    const off = fb.enabled !== true;
    detail.style.opacity = off ? '0.45' : '1';
    detail.style.pointerEvents = off ? 'none' : 'auto';
  }
  updateFeedbackDisabled();

  return sec;
}

function makeAudioSection(draft: RendererSettings): HTMLElement {
  const sec = makeSection('Audio');
  sec.appendChild(makeSlider('Click sound volume', draft.clickSoundVolume, 0, 1, 0.01, (v) => {
    draft.clickSoundVolume = v;
  }, 'hc-set-volume', (v) => v.toFixed(2)));
  return sec;
}

function makeAdvancedSection(draft: RendererSettings, deps: PanelDeps): HTMLElement {
  const sec = makeSection('Advanced  ·  gesture tuning');
  // cursor-smoothness-optimization AC-3.4: live FPS read-out. Updated every
  // 1 s while the panel is mounted; auto-clears when the row is removed.
  // BUG-04 task plan AC-3.4: diagnostics rows appended below FPS.
  if (typeof deps.getFps === 'function' || typeof deps.getDiagnostics === 'function') {
    const fpsRow = document.createElement('div');
    fpsRow.className = 'hc-field';
    fpsRow.id = 'hc-set-fps';
    const lbl = document.createElement('label');
    lbl.textContent = 'FPS tracking';
    fpsRow.appendChild(lbl);
    const fpsVal = document.createElement('span');
    fpsVal.className = 'hc-readout';
    fpsVal.textContent = '—';
    fpsRow.appendChild(fpsVal);
    sec.appendChild(fpsRow);

    // BUG-04: 6 diagnostic rows (read-only) + reset button.
    const makeRow = (id: string, label: string): HTMLSpanElement => {
      const row = document.createElement('div');
      row.className = 'hc-field';
      row.id = id;
      const l = document.createElement('label');
      l.textContent = label;
      row.appendChild(l);
      const v = document.createElement('span');
      v.className = 'hc-readout';
      v.textContent = '—';
      row.appendChild(v);
      sec.appendChild(row);
      return v;
    };
    const diagFramesProc = makeRow('hc-diag-processed', 'Frame processati');
    const diagFramesEmpty = makeRow('hc-diag-empty', 'Frame vuoti');
    const diagFramesDropped = makeRow('hc-diag-dropped', 'Re-entry drops');
    const diagRecreates = makeRow('hc-diag-recreates', 'Recreates');
    const diagLatency = makeRow('hc-diag-latency', 'Latenza p99');
    const diagPump = makeRow('hc-diag-pump', 'Pump');

    if (typeof deps.resetDiagnostics === 'function') {
      const resetRow = document.createElement('div');
      resetRow.className = 'hc-field';
      const btn = document.createElement('button');
      btn.id = 'hc-diag-reset';
      btn.textContent = 'Reset diagnostics';
      btn.className = 'hc-btn hc-btn-secondary';
      btn.addEventListener('click', () => deps.resetDiagnostics?.());
      resetRow.appendChild(btn);
      sec.appendChild(resetRow);
    }

    const tick = (): void => {
      if (!fpsRow.isConnected) {
        clearInterval(handle);
        return;
      }
      const fps = deps.getFps?.() ?? 0;
      fpsVal.textContent = fps > 0 ? fps.toFixed(0) + ' fps' : 'n/a';
      const d = deps.getDiagnostics?.();
      if (d) {
        diagFramesProc.textContent = String(d.framesProcessed ?? 0);
        const proc = Number(d.framesProcessed) || 0;
        const emp = Number(d.framesEmpty) || 0;
        const pct = proc > 0 ? ((emp / proc) * 100).toFixed(1) : '0';
        diagFramesEmpty.textContent = `${emp} (${pct}%)`;
        diagFramesDropped.textContent = String(d.framesDropped ?? 0);
        const r = d.recreates ?? {};
        diagRecreates.textContent = `throw=${r.throw ?? 0} empty=${r.emptyWatchdog ?? 0} gpu=${r.webglContextLost ?? 0}`;
        const l99 = Number(d.inferenceMs?.p99) || 0;
        const lavg = Number(d.inferenceMs?.avg) || 0;
        diagLatency.textContent = l99 > 0 ? `${lavg.toFixed(1)} avg / ${l99.toFixed(1)} p99 ms` : 'n/a';
        diagPump.textContent = String(d.pumpKind ?? 'unknown');
      }
    };
    const handle = setInterval(tick, 1000);
    tick();
  }
  sec.appendChild(makeSlider('Pinch threshold', draft.pinchThreshold, 0.02, 0.12, 0.005, (v) => {
    draft.pinchThreshold = v;
  }, 'hc-set-pinch', (v) => v.toFixed(3)));
  // cursor-smoothness-optimization AC-2.4: 3 sliders — range allargati per
  // poter raggiungere i nuovi default tunati (1.5 / 0.1 / 1.0) e oltre.
  // Più alto mincutoff = meno jitter at-rest, più lag. Più alto beta = meno
  // lag in flick, più jitter. dcutoff resta tipicamente 1.0 (Casiez).
  sec.appendChild(makeSlider('Filter mincutoff (Hz)', draft.filter.mincutoff, 0.1, 3.0, 0.05, (v) => {
    draft.filter.mincutoff = v;
  }, 'hc-set-mincutoff', (v) => v.toFixed(2)));
  sec.appendChild(makeSlider('Filter beta', draft.filter.beta, 0.001, 0.5, 0.001, (v) => {
    draft.filter.beta = v;
  }, 'hc-set-beta', (v) => v.toFixed(3)));
  sec.appendChild(makeSlider('Filter dcutoff (Hz)', draft.filter.dcutoff, 0.1, 3.0, 0.05, (v) => {
    draft.filter.dcutoff = v;
  }, 'hc-set-dcutoff', (v) => v.toFixed(2)));

  // cursor-smoothness-optimization Phase 3 — pointer acceleration controls.
  const accel = draft.cursorAccel ?? {
    enabled: false, baseGain: 1.0, accelGain: 1.5, vMin: 0.05, vMax: 0.5,
  };
  if (!draft.cursorAccel) draft.cursorAccel = accel;
  sec.appendChild(makeToggle('Accelerazione cursore', accel.enabled, (v) => {
    accel.enabled = v;
  }, 'hc-set-accel-enabled'));
  sec.appendChild(makeSlider('Acc · gain max', accel.accelGain, 0, 3.0, 0.1, (v) => {
    accel.accelGain = v;
  }, 'hc-set-accel-gain', (v) => v.toFixed(2)));
  sec.appendChild(makeSlider('Acc · vMax (u/s)', accel.vMax, 0.1, 1.5, 0.05, (v) => {
    accel.vMax = v;
  }, 'hc-set-accel-vmax', (v) => v.toFixed(2)));

  // BUG-04 follow-up — gesto pausa toggle (default off).
  sec.appendChild(makeToggle(
    'Gesto pausa (entrambe le mani aperte ≥ 1.5s)',
    draft.pauseGestureEnabled ?? false,
    (v) => { draft.pauseGestureEnabled = v; },
    'hc-set-pause-gesture',
  ));
  return sec;
}

function makeToggle(
  label: string,
  initial: boolean,
  onChange: (v: boolean) => void,
  id: string,
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = label;
  lbl.htmlFor = id;
  row.appendChild(lbl);

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = id;
  input.checked = initial;
  input.addEventListener('change', () => onChange(input.checked));
  row.appendChild(input);
  return row;
}

function makeSlider(
  label: string,
  initial: number,
  min: number,
  max: number,
  step: number,
  onChange: (v: number) => void,
  id: string,
  fmt: (v: number) => string,
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = label;
  lbl.htmlFor = id;
  row.appendChild(lbl);

  const input = document.createElement('input');
  input.type = 'range';
  input.id = id;
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(initial);

  const value = document.createElement('span');
  value.className = 'hc-value';
  value.textContent = fmt(initial);

  input.addEventListener('input', () => {
    const v = Number(input.value);
    onChange(v);
    value.textContent = fmt(v);
  });

  row.appendChild(input);
  row.appendChild(value);
  return row;
}

function makeColorPicker(
  label: string,
  initial: string,
  onChange: (v: string) => void,
  id: string,
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hc-field';
  const lbl = document.createElement('label');
  lbl.textContent = label;
  lbl.htmlFor = id;
  row.appendChild(lbl);

  const input = document.createElement('input');
  input.type = 'color';
  input.id = id;
  input.value = initial;
  input.addEventListener('input', () => onChange(input.value));
  input.addEventListener('change', () => onChange(input.value));
  row.appendChild(input);
  return row;
}

function makeActions(draft: RendererSettings, deps: PanelDeps): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'hc-actions';

  const cancel = document.createElement('button');
  cancel.textContent = 'Cancel';
  cancel.id = 'hc-cancel';
  cancel.addEventListener('click', () => closePanel());
  wrap.appendChild(cancel);

  const save = document.createElement('button');
  save.textContent = 'Save';
  save.id = 'hc-save';
  save.className = 'hc-primary';
  save.addEventListener('click', async () => {
    save.disabled = true;
    save.textContent = 'Saving…';
    try {
      // Send the full draft as a patch — main does a deep-merge so this is safe.
      // backgroundMode + autoLaunchAtLogin live-toggle via their own RPCs
      // already, but we re-send them here so an out-of-band cancel/error
      // path leaves the persisted store consistent with the panel.
      const patch: Partial<RendererSettings> = {
        model: draft.model,
        backgroundMode: draft.backgroundMode,
        pausedByDefault: draft.pausedByDefault,
        clickSoundVolume: draft.clickSoundVolume,
        pinchThreshold: draft.pinchThreshold,
        filter: { ...draft.filter },
      };
      if (draft.ghostOverlay) patch.ghostOverlay = { ...draft.ghostOverlay };
      if (typeof draft.autoLaunchAtLogin === 'boolean') {
        patch.autoLaunchAtLogin = draft.autoLaunchAtLogin;
      }
      if (draft.cursorFeedback) {
        patch.cursorFeedback = {
          ...draft.cursorFeedback,
          colors: { ...draft.cursorFeedback.colors },
        };
      }
      await deps.setSettings(patch);
      closePanel();
    } catch (err) {
      save.disabled = false;
      save.textContent = 'Save';
      // eslint-disable-next-line no-console
      console.warn('[SettingsPanel] setSettings failed:', err);
    }
  });
  wrap.appendChild(save);

  return wrap;
}
