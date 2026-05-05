/**
 * GlobalCursorFeedbackWindow — TASK #v2.36 (AREA v2-5 Feature 3-bis).
 *
 * A fullscreen, frameless, transparent, click-through, always-on-top auxiliary
 * BrowserWindow that paints visual feedback for cursor moves and clicks
 * GLOBALLY — visible even when the main window is minimized or covered. The
 * window covers the primary display in its entirety; the renderer draws on
 * a fullscreen canvas at coordinates relayed from the main process.
 *
 * Owner: AppShell. Constructed once when `cursorFeedback.enabled === true`,
 * disposed when the user toggles it off.
 *
 * Privacy invariants (DEC-016 / MUST-S-04 / MUST-S-05):
 *   - This renderer NEVER receives transcripts, raw camera pixels, audio, or
 *     PCM. The wire surface is exclusively:
 *       (a) absolute screen-pixel cursor coordinates,
 *       (b) action-kind enums ('LEFT'|'RIGHT'|'DRAG'|'COPY'|'PASTE') with the
 *           click-point pixel coords,
 *       (c) the CursorFeedbackConfig (booleans + 5 hex color strings).
 *   - The shape is enforced by the TypeScript surface of pushCursorAt /
 *     pushAction; the privacy assertion test verifies no other channels can
 *     reach this window.
 *
 * Window options (mirrored from GhostOverlayWindow's hardened pattern):
 *   - frame:false, transparent:true, alwaysOnTop:true (level 'screen-saver'
 *     so it stays above ALL other windows including OS task switcher),
 *     skipTaskbar:true, resizable:false, movable:false, focusable:false,
 *     hasShadow:false
 *   - setIgnoreMouseEvents(true, { forward: true }) — CRITICAL: without this
 *     the user can't click anything underneath. forward:true keeps the canvas
 *     receiving hover events so the renderer can react if needed.
 *   - webPreferences: contextIsolation:true, sandbox:true, nodeIntegration:
 *     false, preload at dist/preload/index.js (same bridge surface).
 *
 * Bounds: fullscreen over the PRIMARY display via `screen.getPrimaryDisplay().
 * bounds`. Multi-monitor handling is deferred (TASK #v2.49 — defended in
 * AREA v2-5 CHECKPOINT, single-monitor MVP).
 */

import { BrowserWindow, screen } from 'electron';
import * as path from 'node:path';
import { IPC_FEEDBACK_CHANNELS } from '@shared/ipc-channels';
import type { CursorFeedbackConfig } from '@shared/settings-v2';

const DEV_URL = process.env['HANDCONTROL_DEV_URL'];

export type FeedbackActionKind = 'LEFT' | 'RIGHT' | 'DRAG' | 'COPY' | 'PASTE';

export class GlobalCursorFeedbackWindow {
  private win: BrowserWindow | null = null;
  private config: CursorFeedbackConfig;

  constructor(config: CursorFeedbackConfig) {
    // Defensive copy — we mutate this on setConfig.
    this.config = { ...config, colors: { ...config.colors } };
  }

  /**
   * Create and show the feedback window. Idempotent: a second call while the
   * window already exists is a no-op except for re-pushing the config.
   */
  open(): void {
    if (this.win && !this.win.isDestroyed()) {
      this.sendConfig();
      return;
    }

    const primary = screen.getPrimaryDisplay();
    const { x, y, width, height } = primary.bounds;

    this.win = new BrowserWindow({
      x,
      y,
      width,
      height,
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

    // CRITICAL: click-through. Without this, the user can't interact with
    // anything under the fullscreen overlay. forward:true keeps the renderer's
    // hover events functional if it ever needs them.
    this.win.setIgnoreMouseEvents(true, { forward: true });
    // Pin above the OS task switcher and any other always-on-top windows.
    this.win.setAlwaysOnTop(true, 'screen-saver');

    // Load the dedicated feedback.html bundle.
    if (DEV_URL) {
      void this.win.loadURL(`${DEV_URL}/feedback/feedback.html`);
    } else {
      void this.win.loadFile(
        path.join(__dirname, '..', 'renderer', 'feedback', 'feedback.html'),
      );
    }

    // Push the initial config to the renderer once the page is ready.
    this.win.webContents.once('dom-ready', () => {
      this.sendConfig();
    });

    this.win.show();
  }

  /** Close (and destroy) the feedback window. Idempotent. */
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
   * Apply a new config. Pushes the full config to the renderer via
   * 'cursor-feedback:config'. If the window is closed, the new config is just
   * stored — applied on next open().
   */
  setConfig(config: CursorFeedbackConfig): void {
    // BUGFIX (ghost-lag pattern): skip the IPC re-broadcast when nothing
    // actually changed. SettingsStore.onChange fans out to every subscriber
    // for ANY settings mutation — without this guard a slider drag in an
    // unrelated tab causes a storm of webContents.send() calls.
    const prev = this.config;
    const prevColors = prev.colors;
    const nextColors = config.colors;
    if (
      prev.enabled === config.enabled &&
      prev.ring === config.ring &&
      prev.trail === config.trail &&
      prev.aura === config.aura &&
      prev.ripple === config.ripple &&
      prev.flash === config.flash &&
      prev.sound === config.sound &&
      prevColors.LEFT === nextColors.LEFT &&
      prevColors.RIGHT === nextColors.RIGHT &&
      prevColors.DRAG === nextColors.DRAG &&
      prevColors.COPY === nextColors.COPY &&
      prevColors.PASTE === nextColors.PASTE
    ) {
      return; // no-op
    }
    this.config = { ...config, colors: { ...config.colors } };
    if (!this.isOpen()) return;
    this.sendConfig();
  }

  /**
   * Cursor moved to absolute screen pixel (xPx, yPx). Caller throttles
   * (OSController emits at most 30/s) — we do NOT throttle here.
   */
  pushCursorAt(xPx: number, yPx: number): void {
    if (!this.isOpen()) return;
    this.win!.webContents.send(IPC_FEEDBACK_CHANNELS.CURSOR_AT, { xPx, yPx });
  }

  /**
   * A click or shortcut was actuated. The renderer draws ripple/flash effects
   * centered at (xPx, yPx) and (in the renderer) plays the optional accent.
   */
  pushAction(kind: FeedbackActionKind, xPx: number, yPx: number): void {
    if (!this.isOpen()) return;
    this.win!.webContents.send(IPC_FEEDBACK_CHANNELS.ACTION_FIRED, {
      kind,
      xPx,
      yPx,
    });
  }

  /** Tear down: close the window. Used on app quit. */
  dispose(): void {
    this.close();
  }

  // ---- internals ----------------------------------------------------------

  private sendConfig(): void {
    if (!this.win || this.win.isDestroyed()) return;
    // Forward a structured-clone-safe shape (no class instances, no symbols).
    this.win.webContents.send(IPC_FEEDBACK_CHANNELS.CONFIG_TO_FEEDBACK, {
      enabled: this.config.enabled,
      ring: this.config.ring,
      trail: this.config.trail,
      aura: this.config.aura,
      ripple: this.config.ripple,
      flash: this.config.flash,
      sound: this.config.sound,
      colors: { ...this.config.colors },
    });
  }
}
