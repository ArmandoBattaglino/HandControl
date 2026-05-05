/**
 * TrayController — PRD §11.16, MUST-S-07.
 *
 * System-tray icon + context menu. Mirrors FSM state into the tray:
 *   - "active" → CURSOR / CLICKING / DRAGGING
 *   - "dictating" → DICTATING (mic-on indicator)
 *   - "paused" → PAUSED
 *   - "idle" (default) → IDLE
 *
 * Context menu (right-click):
 *   - Header label: current FSM state name (informational, disabled)
 *   - "Pause / Resume" (toggles)
 *   - "Open HandControl"
 *   - "Settings"
 *   - "Quit"
 *
 * Each menu item is wired to a callback injected via the constructor — this
 * keeps the tray decoupled from FSMReducer / AppShell. AppShell composes them.
 *
 * Icon strategy (MVP): try to load `assets/tray/handcontrol.png`. If absent,
 * fall back to `nativeImage.createEmpty()` — the tray will still appear (with
 * no glyph) and the title text will show. This is a known visual limitation
 * documented in PRD §10 R-04 / Phase-2 work; the tray menu still functions.
 */

import { Tray, Menu, nativeImage, app } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs';

/**
 * Lightweight projection of a BindingProfile for the tray submenu — we only
 * need id + name to render the radio menu. Importing the full schema type
 * would pull zod into the tray module unnecessarily; AppShell maps the
 * persisted profiles down to this shape.
 */
export interface TrayProfile {
  id: string;
  name: string;
}

export interface TrayHandlers {
  onPauseToggle: () => void;
  onShow: () => void;
  onSettings: () => void;
  onQuit: () => void;
  /**
   * Optional — TASK #v2.67. Called when the user selects a profile from the
   * "Profilo gesti" submenu. AppShell wires this to `setActiveProfile` which
   * validates id and persists via SettingsStore.
   */
  onProfileSelected?: (id: string) => void;
  /**
   * Optional — TASK #v2.67. Returns the current list of binding profiles
   * (id+name) for the submenu. Called on every menu refresh so profile list
   * stays in sync with SettingsStore. If absent or returns empty, the
   * submenu is omitted entirely.
   */
  getProfiles?: () => ReadonlyArray<TrayProfile>;
  /**
   * Optional — TASK #v2.67. Returns the currently-active profile id (used
   * to render the "checked" radio mark). Defaults to first profile if
   * unset.
   */
  getActiveProfileId?: () => string;
}

export type TrayDisplayState = 'idle' | 'active' | 'dictating' | 'paused' | 'mouse';

export class TrayController {
  private tray: Tray | null = null;
  private state: TrayDisplayState = 'idle';
  private isPaused = false;

  constructor(private readonly handlers: TrayHandlers) {}

  /**
   * Create the tray icon + menu. Must be called after `app.whenReady()`.
   * Idempotent — repeated calls are no-ops.
   */
  init(): void {
    if (this.tray !== null) return;
    const icon = this.loadIcon();
    this.tray = new Tray(icon);
    this.tray.setToolTip('HandControl');
    this.refresh();
  }

  /**
   * Update the tray's view of the FSM state. Called by AppShell on every
   * `fsm:state` emission. Refreshes tooltip + menu.
   */
  setState(state: TrayDisplayState): void {
    this.state = state;
    this.isPaused = state === 'paused';
    this.refresh();
  }

  /**
   * Re-build the menu without changing the FSM state. Called by AppShell
   * when the binding-profile list or active profile changes
   * (`settings:updated`) so the "Profilo gesti" submenu mirrors persisted
   * state immediately.
   */
  refreshMenu(): void {
    this.refresh();
  }

  /** Tear down. Idempotent. */
  dispose(): void {
    if (this.tray === null) return;
    try {
      this.tray.destroy();
    } catch {
      // Best-effort — Electron may already be tearing down
    }
    this.tray = null;
  }

  // ---- internals -------------------------------------------------------

  private loadIcon(): Electron.NativeImage {
    // Try a few likely on-disk locations. In dev, `app.getAppPath()` is the
    // project root; in production it is `resources/app(.asar)/`.
    const candidates = [
      path.join(app.getAppPath(), 'assets', 'tray', 'handcontrol.png'),
      path.join(process.cwd(), 'assets', 'tray', 'handcontrol.png'),
    ];
    for (const p of candidates) {
      try {
        if (fs.existsSync(p)) {
          const img = nativeImage.createFromPath(p);
          if (!img.isEmpty()) return img;
        }
      } catch {
        // try next candidate
      }
    }
    // Final fallback: empty native image. The tray will still appear; on
    // Windows it shows as a blank slot but the right-click menu works.
    // (Documented MVP visual limitation.)
    return nativeImage.createEmpty();
  }

  private refresh(): void {
    if (this.tray === null) return;
    const stateLabel = this.formatStateLabel(this.state);
    this.tray.setToolTip(`HandControl — ${stateLabel}`);

    const template: Electron.MenuItemConstructorOptions[] = [
      { label: `State: ${stateLabel}`, enabled: false },
      { type: 'separator' },
      {
        label: this.isPaused ? 'Resume' : 'Pause',
        click: () => {
          try {
            this.handlers.onPauseToggle();
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'unknown';
            console.error(`[TrayController] onPauseToggle failed: ${msg}`);
          }
        },
      },
      {
        label: 'Open HandControl',
        click: () => {
          try {
            this.handlers.onShow();
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'unknown';
            console.error(`[TrayController] onShow failed: ${msg}`);
          }
        },
      },
      {
        label: 'Settings',
        click: () => {
          try {
            this.handlers.onSettings();
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'unknown';
            console.error(`[TrayController] onSettings failed: ${msg}`);
          }
        },
      },
    ];

    // Profile-switcher submenu (TASK #v2.67). Only rendered when AppShell
    // wired both `getProfiles` and `onProfileSelected` AND there's at least
    // one profile to display.
    const profilesFn = this.handlers.getProfiles;
    const onSelected = this.handlers.onProfileSelected;
    if (profilesFn && onSelected) {
      let profiles: ReadonlyArray<TrayProfile> = [];
      try {
        profiles = profilesFn();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown';
        console.error(`[TrayController] getProfiles failed: ${msg}`);
        profiles = [];
      }
      if (profiles.length > 0) {
        let activeId = '';
        try {
          activeId = this.handlers.getActiveProfileId?.() ?? '';
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'unknown';
          console.error(`[TrayController] getActiveProfileId failed: ${msg}`);
        }
        const submenu: Electron.MenuItemConstructorOptions[] = profiles.map((p) => ({
          label: p.name,
          type: 'radio',
          checked: p.id === activeId,
          click: () => {
            try {
              onSelected(p.id);
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'unknown';
              console.error(`[TrayController] onProfileSelected failed: ${msg}`);
            }
          },
        }));
        template.push({ label: 'Profilo gesti', submenu });
      }
    }

    template.push(
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          try {
            this.handlers.onQuit();
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'unknown';
            console.error(`[TrayController] onQuit failed: ${msg}`);
          }
        },
      },
    );

    const menu = Menu.buildFromTemplate(template);
    this.tray.setContextMenu(menu);

    // setTitle is macOS-only on Electron, but it's safe to call on Windows
    // (no-ops). On platforms that support it we surface a state glyph.
    try {
      const glyph = this.glyphFor(this.state);
      this.tray.setTitle(glyph);
    } catch {
      // Some Electron versions may throw on Windows; ignore.
    }
  }

  private formatStateLabel(state: TrayDisplayState): string {
    switch (state) {
      case 'active':
        return 'Active';
      case 'dictating':
        return 'Dictating';
      case 'paused':
        return 'Paused';
      case 'mouse':
        return 'Mouse Control';
      case 'idle':
        return 'Idle';
    }
  }

  private glyphFor(state: TrayDisplayState): string {
    switch (state) {
      case 'active':
        return '*';
      case 'dictating':
        return 'mic';
      case 'paused':
        return 'pause';
      case 'mouse':
        return 'M';
      case 'idle':
        return '';
    }
  }
}
