/**
 * StateIndicatorWindow — Blocco 6 of `cursor-control-and-state-indicator.md`.
 *
 * A small always-on-top, frameless, transparent, click-through window that
 * shows the current `IndicatorState` (Hand Control / Mouse Control / Paused /
 * Dictating) on top of every other window. Visible whether the main HUD is
 * foregrounded or minimized — that is the whole point of the third indicator
 * surface (HUD banner + this mini-overlay + tray icon).
 *
 * Owner: AppShell. Constructed once per app boot; `open()`/`close()` toggle
 * visibility. The BrowserWindow is recreated on each open — the renderer
 * payload is tiny (a CSS panel + 12 lines of JS) so the boot cost is
 * negligible, and not retaining a hidden BrowserWindow keeps the GPU process
 * inventory clean.
 *
 * Window options (mirrors GhostOverlayWindow + GlobalCursorFeedbackWindow):
 *   - frame:false, transparent:true, alwaysOnTop:'screen-saver', skipTaskbar:true
 *   - resizable:false, movable:false, focusable:false, hasShadow:false
 *   - backgroundThrottling:false (consistency with the rest — Bug 3 / AC-1)
 *   - setIgnoreMouseEvents(true, { forward: true }) — clicks pass through to
 *     whatever is underneath. CRITICAL: without this, the indicator window
 *     would block clicks on the desktop / other apps in its 140×44 footprint.
 *   - webPreferences hardened: contextIsolation, sandbox, nodeIntegration:false,
 *     webSecurity:true, preload from `dist/preload/index.js`.
 *
 * Default geometry: 140×44 px at the top-right of the primary display's
 * workArea, minus a 20-px margin. Sentinel `x === -1 || y === -1` in the
 * persisted config means "compute on first show". If the persisted (x,y)
 * lands off any current display (multi-monitor disconnect), we fall back to
 * the top-right of the primary display.
 *
 * Privacy: this window NEVER receives raw camera pixels, transcripts, audio,
 * or settings — only the short `IndicatorState` enum.
 */

import { BrowserWindow, screen, type Display } from 'electron';
import * as path from 'node:path';
import { IPC_INDICATOR_CHANNELS } from '@shared/ipc-channels';
import type { IndicatorState } from '@shared/fsm';

const DEV_URL = process.env['HANDCONTROL_DEV_URL'];
const DEFAULT_W = 140;
const DEFAULT_H = 44;
/** Amplified size used while state === 'Paused' (Step 4 / minimize-control-fix). */
const PAUSED_W = 280;
const PAUSED_H = 80;
const SCREEN_MARGIN = 20;

export interface StateIndicatorWindowConfig {
  /** Master toggle — when false, AppShell does not call `open()`. */
  enabled: boolean;
  /** Persisted x. -1 = auto-compute top-right at first show. */
  x: number;
  /** Persisted y. -1 = auto-compute top-right at first show. */
  y: number;
}

/**
 * Compute (x,y) for an indicator window of size (w,h) so it sits at the
 * top-right of the primary display, inside the workArea (which excludes the
 * taskbar). Used for the sentinel and as the off-screen fallback.
 */
function computeTopRight(w: number, _h: number): { x: number; y: number } {
  const primary = screen.getPrimaryDisplay();
  const wa = primary.workArea;
  return {
    x: wa.x + wa.width - w - SCREEN_MARGIN,
    y: wa.y + SCREEN_MARGIN,
  };
}

/**
 * True if (x,y,w,h) lies fully within at least one connected display's
 * workArea (with a 4-px slop for edge-flush placement).
 */
function isOnAnyDisplay(x: number, y: number, w: number, h: number): boolean {
  const SLOP = 4;
  const displays: Display[] = screen.getAllDisplays();
  for (const d of displays) {
    const wa = d.workArea;
    if (
      x >= wa.x - SLOP &&
      y >= wa.y - SLOP &&
      x + w <= wa.x + wa.width + SLOP &&
      y + h <= wa.y + wa.height + SLOP
    ) {
      return true;
    }
  }
  return false;
}

export class StateIndicatorWindow {
  private win: BrowserWindow | null = null;
  private config: StateIndicatorWindowConfig;
  /** Last state pushed to the renderer — re-emitted after open() so a freshly
   *  loaded indicator HTML reflects the up-to-date state. */
  private lastState: IndicatorState = 'Hand Control';
  /**
   * Tracks current window-size state so we resize at most once per transition
   * (Step 4 / minimize-control-fix.md). Defaults to 'small' to match the
   * default constructor geometry.
   */
  private currentSizeState: 'small' | 'large' = 'small';

  constructor(config: StateIndicatorWindowConfig) {
    this.config = { ...config };
  }

  /**
   * Create and show the indicator window. Idempotent: a second call while the
   * window already exists is a no-op.
   */
  open(): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.show();
      return;
    }

    const w = DEFAULT_W;
    const h = DEFAULT_H;
    let x = this.config.x;
    let y = this.config.y;
    if (x < 0 || y < 0 || !isOnAnyDisplay(x, y, w, h)) {
      const tr = computeTopRight(w, h);
      x = tr.x;
      y = tr.y;
    }

    this.win = new BrowserWindow({
      x,
      y,
      width: w,
      height: h,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      focusable: false,
      hasShadow: false,
      show: false,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        // Disable Chromium throttling: HandControl must run at full speed even
        // when minimized (per cursor-control-and-state-indicator.md AC-1).
        backgroundThrottling: false,
        preload: path.join(__dirname, '..', 'preload', 'index.js'),
      },
    });
    // Promote to the screen-saver level so the indicator stays above
    // fullscreen apps. setAlwaysOnTop with a level argument is preferred over
    // the constructor option for level overrides.
    this.win.setAlwaysOnTop(true, 'screen-saver');
    // Belt-and-braces runtime flag — webPreferences is only honored at
    // construction; some Electron builds re-evaluate the runtime flag during
    // minimize transitions.
    this.win.webContents.setBackgroundThrottling(false);

    // CRITICAL click-through. Without this the indicator's footprint blocks
    // desktop clicks / other apps. forward:true keeps hover events functional
    // in case a future renderer wants to react.
    this.win.setIgnoreMouseEvents(true, { forward: true });

    // Push the most-recent state once the page is ready.
    this.win.webContents.once('dom-ready', () => {
      this.sendState(this.lastState);
    });

    // Load the dedicated indicator.html bundle. In dev mode the Vite dev
    // server serves it under the same origin (multi-page rollup input).
    if (DEV_URL) {
      void this.win.loadURL(`${DEV_URL}/indicator/indicator.html`);
    } else {
      void this.win.loadFile(
        path.join(__dirname, '..', 'renderer', 'indicator', 'indicator.html'),
      );
    }

    this.win.show();
  }

  /** Close (and destroy) the indicator window. Idempotent. */
  close(): void {
    if (!this.win) return;
    if (!this.win.isDestroyed()) {
      this.win.close();
    }
    this.win = null;
  }

  isOpen(): boolean {
    return this.win !== null && !this.win.isDestroyed();
  }

  /**
   * Apply a new config. Stores the new values. Position changes only take
   * effect on next open() — we do NOT call setBounds on the live window
   * (movable:false implies the window is fixed; the user-visible drag
   * unlock pattern is deferred to a follow-up per AC-5.6 Optional v1).
   */
  setConfig(config: StateIndicatorWindowConfig): void {
    // BUGFIX (ghost-lag pattern): skip storing identical config so callers
    // wired to SettingsStore.onChange (which fires on every settings mutation)
    // can call this without paying for needless object churn.
    const prev = this.config;
    if (prev.enabled === config.enabled && prev.x === config.x && prev.y === config.y) {
      return; // no-op
    }
    this.config = { ...config };
  }

  /**
   * Push a new state to the renderer. Drops silently if the window is
   * closed (the next open() will replay the cached state on dom-ready).
   *
   * Step 4 / minimize-control-fix.md: when state transitions into 'Paused'
   * the window grows to a more visible 280×80 layout (with a top-right
   * reposition); other states return to the compact 140×44 footprint.
   */
  setState(state: IndicatorState): void {
    this.lastState = state;
    if (!this.isOpen()) {
      // Track desired size even while closed so a subsequent open() resize
      // call is consistent with the cached state.
      this.currentSizeState = state === 'Paused' ? 'large' : 'small';
      return;
    }
    this.applySizeForState(state);
    this.sendState(state);
  }

  /** Tear down. Idempotent. */
  dispose(): void {
    this.close();
  }

  // ---- internals ---------------------------------------------------------

  private sendState(state: IndicatorState): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.win.webContents.send(IPC_INDICATOR_CHANNELS.STATE_TO_INDICATOR, state);
  }

  /**
   * Resize + reposition the live BrowserWindow when the state's size class
   * changes. Idempotent within a class — calling with the same class twice
   * is a no-op. The window stays anchored to the top-right of the primary
   * display's workArea.
   */
  private applySizeForState(state: IndicatorState): void {
    if (!this.win || this.win.isDestroyed()) return;
    const desired: 'small' | 'large' = state === 'Paused' ? 'large' : 'small';
    if (desired === this.currentSizeState) return;
    const w = desired === 'large' ? PAUSED_W : DEFAULT_W;
    const h = desired === 'large' ? PAUSED_H : DEFAULT_H;
    try {
      this.win.setSize(w, h);
      const tr = computeTopRight(w, h);
      this.win.setPosition(tr.x, tr.y);
    } catch {
      // Best-effort — Electron may have torn down the BrowserWindow between
      // the isDestroyed() check and the setSize call (race during quit).
    }
    this.currentSizeState = desired;
  }
}

/** Test-only export for assertion of computeTopRight + isOnAnyDisplay. */
export const __testing = { computeTopRight, isOnAnyDisplay, DEFAULT_W, DEFAULT_H };
