/**
 * TrayController unit tests — TASK #44 sub-gate, PRD §11.16.
 *
 * Mocks Electron's Tray + Menu + nativeImage so no native UI is created.
 * Verifies:
 *   - init() creates a Tray and sets a tooltip + context menu.
 *   - setState() updates tooltip + glyph + menu (paused vs active label).
 *   - menu items invoke the corresponding handler callbacks.
 *   - dispose() destroys the tray and is idempotent.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { trayInstances, lastBuiltMenu } = vi.hoisted(() => {
  const trayInstances: Array<{
    setToolTip: ReturnType<typeof vi.fn>;
    setContextMenu: ReturnType<typeof vi.fn>;
    setTitle: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    icon: unknown;
  }> = [];
  const lastBuiltMenu: { template: unknown[] } = { template: [] };
  return { trayInstances, lastBuiltMenu };
});

vi.mock('electron', () => {
  return {
    app: {
      getAppPath: () => 'C:/fake/app',
    },
    Tray: class FakeTray {
      setToolTip = vi.fn();
      setContextMenu = vi.fn();
      setTitle = vi.fn();
      destroy = vi.fn();
      icon: unknown;
      constructor(icon: unknown) {
        this.icon = icon;
        trayInstances.push(this);
      }
    },
    Menu: {
      buildFromTemplate: vi.fn((template: unknown[]) => {
        lastBuiltMenu.template = template;
        return { template };
      }),
    },
    nativeImage: {
      createEmpty: () => ({ isEmpty: () => true, __empty: true }),
      createFromPath: () => ({ isEmpty: () => true }),
    },
  };
});

import { TrayController, type TrayHandlers } from '../tray/TrayController';

beforeEach(() => {
  trayInstances.length = 0;
  lastBuiltMenu.template = [];
});

function makeHandlers(): TrayHandlers {
  return {
    onPauseToggle: vi.fn(),
    onShow: vi.fn(),
    onSettings: vi.fn(),
    onQuit: vi.fn(),
  };
}

describe('TrayController', () => {
  it('init() creates a Tray with tooltip and a context menu', () => {
    const handlers = makeHandlers();
    const tc = new TrayController(handlers);
    tc.init();
    expect(trayInstances.length).toBe(1);
    expect(trayInstances[0]!.setToolTip).toHaveBeenCalledWith(
      expect.stringContaining('HandControl'),
    );
    expect(trayInstances[0]!.setContextMenu).toHaveBeenCalled();
  });

  it('init() is idempotent', () => {
    const tc = new TrayController(makeHandlers());
    tc.init();
    tc.init();
    expect(trayInstances.length).toBe(1);
  });

  it('setState updates tooltip with state label', () => {
    const tc = new TrayController(makeHandlers());
    tc.init();
    const tray = trayInstances[0]!;
    tray.setToolTip.mockClear();
    tc.setState('dictating');
    expect(tray.setToolTip).toHaveBeenCalledWith(expect.stringContaining('Dictating'));
  });

  it('menu shows "Pause" when state is not paused; "Resume" when paused', () => {
    const tc = new TrayController(makeHandlers());
    tc.init();
    let labels = (lastBuiltMenu.template as Array<{ label?: string }>).map(
      (i) => i.label,
    );
    expect(labels).toContain('Pause');

    tc.setState('paused');
    labels = (lastBuiltMenu.template as Array<{ label?: string }>).map(
      (i) => i.label,
    );
    expect(labels).toContain('Resume');
  });

  it('menu items wire to the injected handler callbacks', () => {
    const handlers = makeHandlers();
    const tc = new TrayController(handlers);
    tc.init();

    type MenuItem = { label?: string; click?: () => void };
    const items = lastBuiltMenu.template as MenuItem[];
    const findClick = (label: string): (() => void) | undefined =>
      items.find((i) => i.label === label)?.click;

    findClick('Pause')!();
    expect(handlers.onPauseToggle).toHaveBeenCalled();

    findClick('Open HandControl')!();
    expect(handlers.onShow).toHaveBeenCalled();

    findClick('Settings')!();
    expect(handlers.onSettings).toHaveBeenCalled();

    findClick('Quit')!();
    expect(handlers.onQuit).toHaveBeenCalled();
  });

  it('handler exceptions are swallowed (do not crash the menu callback)', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handlers = {
      onPauseToggle: vi.fn(() => {
        throw new Error('boom');
      }),
      onShow: vi.fn(),
      onSettings: vi.fn(),
      onQuit: vi.fn(),
    };
    const tc = new TrayController(handlers);
    tc.init();
    type MenuItem = { label?: string; click?: () => void };
    const items = lastBuiltMenu.template as MenuItem[];
    const click = items.find((i) => i.label === 'Pause')?.click;
    expect(() => click?.()).not.toThrow();
    errSpy.mockRestore();
  });

  it('setState("mouse") tooltip reflects "Mouse Control" (Blocco 6)', () => {
    const tc = new TrayController(makeHandlers());
    tc.init();
    const tray = trayInstances[0]!;
    tray.setToolTip.mockClear();
    tc.setState('mouse');
    expect(tray.setToolTip).toHaveBeenCalledWith(
      expect.stringContaining('Mouse Control'),
    );
    // Glyph for mouse state — different from active/paused/dictating.
    expect(tray.setTitle).toHaveBeenCalledWith('M');
  });

  it('setState("mouse") does NOT show "Resume" (mouse state is not paused)', () => {
    const tc = new TrayController(makeHandlers());
    tc.init();
    tc.setState('mouse');
    const labels = (lastBuiltMenu.template as Array<{ label?: string }>).map(
      (i) => i.label,
    );
    expect(labels).toContain('Pause');
    expect(labels).not.toContain('Resume');
  });

  it('dispose() destroys the tray and is idempotent', () => {
    const tc = new TrayController(makeHandlers());
    tc.init();
    const tray = trayInstances[0]!;
    tc.dispose();
    tc.dispose();
    expect(tray.destroy).toHaveBeenCalledTimes(1);
  });
});

describe('TrayController — profile switcher submenu (TASK #v2.67)', () => {
  it('omits "Profilo gesti" when no profile handlers wired', () => {
    const tc = new TrayController(makeHandlers());
    tc.init();
    const labels = (lastBuiltMenu.template as Array<{ label?: string }>).map(
      (i) => i.label,
    );
    expect(labels).not.toContain('Profilo gesti');
  });

  it('omits "Profilo gesti" when profile list is empty', () => {
    const handlers = {
      ...makeHandlers(),
      getProfiles: () => [],
      getActiveProfileId: () => '',
      onProfileSelected: vi.fn(),
    };
    const tc = new TrayController(handlers);
    tc.init();
    const labels = (lastBuiltMenu.template as Array<{ label?: string }>).map(
      (i) => i.label,
    );
    expect(labels).not.toContain('Profilo gesti');
  });

  it('renders submenu with all profiles; current one checked', () => {
    const handlers = {
      ...makeHandlers(),
      getProfiles: () => [
        { id: 'p1', name: 'Default' },
        { id: 'p2', name: 'Gaming' },
        { id: 'p3', name: 'Browser' },
      ],
      getActiveProfileId: () => 'p2',
      onProfileSelected: vi.fn(),
    };
    const tc = new TrayController(handlers);
    tc.init();
    type Item = {
      label?: string;
      submenu?: Array<{ label?: string; type?: string; checked?: boolean }>;
    };
    const items = lastBuiltMenu.template as Item[];
    const profileItem = items.find((i) => i.label === 'Profilo gesti');
    expect(profileItem).toBeDefined();
    const sub = profileItem!.submenu!;
    expect(sub.map((i) => i.label)).toEqual(['Default', 'Gaming', 'Browser']);
    const checked = sub.filter((i) => i.checked).map((i) => i.label);
    expect(checked).toEqual(['Gaming']);
    // All items should be radio type so visual grouping works.
    for (const i of sub) expect(i.type).toBe('radio');
  });

  it('submenu click → calls onProfileSelected with the profile id', () => {
    const onProfileSelected = vi.fn();
    const handlers = {
      ...makeHandlers(),
      getProfiles: () => [
        { id: 'p1', name: 'Default' },
        { id: 'p2', name: 'Gaming' },
      ],
      getActiveProfileId: () => 'p1',
      onProfileSelected,
    };
    const tc = new TrayController(handlers);
    tc.init();
    type Item = {
      label?: string;
      submenu?: Array<{ label?: string; click?: () => void }>;
    };
    const items = lastBuiltMenu.template as Item[];
    const sub = items.find((i) => i.label === 'Profilo gesti')!.submenu!;
    sub.find((i) => i.label === 'Gaming')!.click!();
    expect(onProfileSelected).toHaveBeenCalledWith('p2');
  });

  it('refreshMenu() rebuilds the menu with the latest profile list', () => {
    const profilesRef = { value: [{ id: 'p1', name: 'Default' }] };
    const handlers = {
      ...makeHandlers(),
      getProfiles: () => profilesRef.value,
      getActiveProfileId: () => 'p1',
      onProfileSelected: vi.fn(),
    };
    const tc = new TrayController(handlers);
    tc.init();
    type Item = {
      label?: string;
      submenu?: Array<{ label?: string }>;
    };
    let sub = (lastBuiltMenu.template as Item[]).find(
      (i) => i.label === 'Profilo gesti',
    )!.submenu!;
    expect(sub.map((i) => i.label)).toEqual(['Default']);
    profilesRef.value = [
      { id: 'p1', name: 'Default' },
      { id: 'p2', name: 'Gaming' },
    ];
    tc.refreshMenu();
    sub = (lastBuiltMenu.template as Item[]).find(
      (i) => i.label === 'Profilo gesti',
    )!.submenu!;
    expect(sub.map((i) => i.label)).toEqual(['Default', 'Gaming']);
  });

  it('onProfileSelected throwing is caught and does not crash the menu callback', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handlers = {
      ...makeHandlers(),
      getProfiles: () => [{ id: 'p1', name: 'Default' }],
      getActiveProfileId: () => 'p1',
      onProfileSelected: vi.fn(() => {
        throw new Error('boom');
      }),
    };
    const tc = new TrayController(handlers);
    tc.init();
    type Item = {
      label?: string;
      submenu?: Array<{ click?: () => void }>;
    };
    const sub = (lastBuiltMenu.template as Item[]).find(
      (i) => i.label === 'Profilo gesti',
    )!.submenu!;
    expect(() => sub[0]!.click?.()).not.toThrow();
    errSpy.mockRestore();
  });

  it('getProfiles throwing is caught and submenu is omitted', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handlers = {
      ...makeHandlers(),
      getProfiles: () => {
        throw new Error('store unavailable');
      },
      getActiveProfileId: () => 'p1',
      onProfileSelected: vi.fn(),
    };
    const tc = new TrayController(handlers);
    expect(() => tc.init()).not.toThrow();
    const labels = (lastBuiltMenu.template as Array<{ label?: string }>).map(
      (i) => i.label,
    );
    expect(labels).not.toContain('Profilo gesti');
    errSpy.mockRestore();
  });
});
