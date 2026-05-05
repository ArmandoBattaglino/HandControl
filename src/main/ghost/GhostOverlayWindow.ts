/**
 * GhostOverlayWindow — TASK #v2.23 (AREA v2-4 Feature 3).
 *
 * A small always-on-top, frameless, transparent, click-through "ghost" overlay
 * shown when the main app is minimized in background mode. The user keeps
 * tracking active while working in another app and sees a tiny webcam-thumbnail
 * + skeleton + state label so they know HandControl is still listening.
 *
 * Owner: AppShell. Constructed once per app boot; show()/hide() toggle
 * visibility (the BrowserWindow is not re-created — that would lose the
 * renderer DOM state and pay the ~80 ms creation cost each time).
 *
 * Privacy invariants (DEC-016, MUST-S-04):
 *   - This window NEVER receives raw camera pixels. The pushFrame() forwarder
 *     accepts landmark coordinates only (number[][][]), pruned by the main
 *     renderer to wrist + 5 fingertips before crossing IPC.
 *   - State labels are short enums ('CURSOR', 'DICTATING', etc.) — never user
 *     content.
 *
 * Window options (frameless transparent click-through pattern):
 *   - frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true,
 *     resizable: false, movable: false, focusable: false, hasShadow: false
 *   - setIgnoreMouseEvents(true, { forward: true }) — physical clicks pass
 *     through to whatever is underneath (Electron docs: this is the canonical
 *     pattern for click-through overlays). forward:true keeps hover events
 *     firing in case the renderer wants to react.
 *   - webPreferences: hardened defaults (contextIsolation, sandbox,
 *     nodeIntegration off, preload at dist/preload/index.js).
 *
 * Default geometry: 200×120 at bottom-right of the primary display's workArea
 * minus a 20-px margin. Sentinel x=y=-1 in the persisted config means
 * "compute on first show". If x/y are outside any current display bounds
 * (e.g. user disconnected a monitor), the window falls back to bottom-right.
 */

import { BrowserWindow, screen, type Display } from 'electron';
import * as path from 'node:path';
import { IPC_GHOST_CHANNELS } from '@shared/ipc-channels';
import type { GhostOverlayConfig } from '@shared/settings-v2';

const DEV_URL = process.env['HANDCONTROL_DEV_URL'];
const DEFAULT_W = 200;
const DEFAULT_H = 120;
const SCREEN_MARGIN = 20;

/**
 * Compute (x,y) for a ghost-overlay window of size (w,h) so that it sits at
 * the bottom-right of the primary display, inside the workArea (which excludes
 * the taskbar). Used for the default-geometry sentinel and for fallback when
 * the persisted (x,y) lands off-screen.
 */
function computeBottomRight(w: number, h: number): { x: number; y: number } {
  const primary = screen.getPrimaryDisplay();
  const wa = primary.workArea;
  return {
    x: wa.x + wa.width - w - SCREEN_MARGIN,
    y: wa.y + wa.height - h - SCREEN_MARGIN,
  };
}

/**
 * True if (x,y,w,h) lies fully within at least one connected display's
 * workArea. We allow a 4-px slop — the user may have nudged the window flush
 * against an edge.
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

export class GhostOverlayWindow {
  private win: BrowserWindow | null = null;
  private config: GhostOverlayConfig;

  constructor(config: GhostOverlayConfig) {
    // Defensive copy — we mutate this on setConfig.
    this.config = { ...config };
  }

  /**
   * Create and show the ghost window. Idempotent: a second call while the
   * window already exists is a no-op except for re-applying setConfig (so a
   * later open() honors any config the user changed while it was closed).
   */
  open(): void {
    if (this.win && !this.win.isDestroyed()) {
      // Already open — just re-apply config in case it shifted while open.
      this.applyBoundsAndOpacity();
      this.win.show();
      return;
    }

    const w = this.config.w;
    const h = this.config.h;
    let x = this.config.x;
    let y = this.config.y;

    // Sentinel "-1" or out-of-screen → bottom-right of primary display.
    if (x < 0 || y < 0 || !isOnAnyDisplay(x, y, w, h)) {
      const br = computeBottomRight(w, h);
      x = br.x;
      y = br.y;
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
        // Disable Chromium throttling: HandControl must run at full speed even when minimized (per cursor-control-and-state-indicator.md AC-1)
        backgroundThrottling: false,
        preload: path.join(__dirname, '..', 'preload', 'index.js'),
      },
    });
    // Belt-and-braces runtime flag — see AppShell.createWindow for rationale.
    this.win.webContents.setBackgroundThrottling(false);

    // CRITICAL click-through behavior. forward:true keeps the renderer's
    // hover events functional (Electron docs).
    this.win.setIgnoreMouseEvents(true, { forward: true });
    this.win.setOpacity(this.config.opacity);

    // Load the dedicated ghost.html bundle. In dev mode the Vite dev server
    // serves both index.html and ghost.html under the same origin (multiple
    // entry points configured in vite.config.mts).
    if (DEV_URL) {
      void this.win.loadURL(`${DEV_URL}/ghost/ghost.html`);
    } else {
      // Vite emits ghost.html under dist/renderer/ghost/ghost.html when the
      // entry's input path is src/renderer/ghost/ghost.html (rollup preserves
      // the relative path). See vite.config.mts.
      void this.win.loadFile(
        path.join(__dirname, '..', 'renderer', 'ghost', 'ghost.html'),
      );
    }

    // Push the initial config to the renderer once the page is ready.
    this.win.webContents.once('dom-ready', () => {
      this.sendConfig();
    });

    this.win.show();
  }

  /** Close (and destroy) the ghost window. Idempotent. */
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
   * Apply a new config. Updates bounds + opacity on the live window and
   * forwards showCamera/showSkeleton/showStateLabel + opacity to the renderer
   * via 'ghost:config' so the canvas can re-style. If the window is currently
   * closed, the new config is just stored — applied on next open().
   */
  setConfig(config: GhostOverlayConfig): void {
    // BUGFIX (ghost-lag): SettingsStore.onChange fires on EVERY settings:updated
    // cascade — many of those don't touch ghostOverlay at all. Each setBounds()
    // is a synchronous OS reposition; the storm caused visible cursor lag while
    // the user dragged sliders unrelated to the ghost. Skip the work entirely
    // when the incoming config is shallow-equal to what we already have.
    const prev = this.config;
    if (
      prev.enabled === config.enabled &&
      prev.x === config.x &&
      prev.y === config.y &&
      prev.w === config.w &&
      prev.h === config.h &&
      prev.opacity === config.opacity &&
      prev.showCamera === config.showCamera &&
      prev.showSkeleton === config.showSkeleton &&
      prev.showStateLabel === config.showStateLabel
    ) {
      return; // no-op
    }
    this.config = { ...config };
    if (!this.isOpen()) return;
    this.applyBoundsAndOpacity();
    this.sendConfig();
  }

  /**
   * Forward a landmark frame to the ghost renderer. Drops silently if the
   * window is not open (the main renderer keeps emitting throttled frames
   * regardless of state — main is the gatekeeper).
   */
  pushFrame(landmarks: number[][][]): void {
    if (!this.isOpen()) return;
    this.win!.webContents.send(IPC_GHOST_CHANNELS.FRAME_FORWARD_TO_GHOST, landmarks);
  }

  /** Forward an FSM state label so the ghost can render the bottom-left badge. */
  pushState(state: string): void {
    if (!this.isOpen()) return;
    this.win!.webContents.send(IPC_GHOST_CHANNELS.STATE_TO_GHOST, state);
  }

  /** Tear down the BrowserWindow. Used on app quit. */
  dispose(): void {
    this.close();
  }

  // ---- internals ----------------------------------------------------------

  private applyBoundsAndOpacity(): void {
    if (!this.win || this.win.isDestroyed()) return;
    const w = this.config.w;
    const h = this.config.h;
    let x = this.config.x;
    let y = this.config.y;
    if (x < 0 || y < 0 || !isOnAnyDisplay(x, y, w, h)) {
      const br = computeBottomRight(w, h);
      x = br.x;
      y = br.y;
    }
    this.win.setBounds({ x, y, width: w, height: h });
    this.win.setOpacity(this.config.opacity);
  }

  private sendConfig(): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.win.webContents.send(IPC_GHOST_CHANNELS.CONFIG_TO_GHOST, {
      showCamera: this.config.showCamera,
      showSkeleton: this.config.showSkeleton,
      showStateLabel: this.config.showStateLabel,
      opacity: this.config.opacity,
    });
  }
}

// Test-only export for assertion of computeBottomRight + isOnAnyDisplay.
export const __testing = { computeBottomRight, isOnAnyDisplay, DEFAULT_W, DEFAULT_H };
