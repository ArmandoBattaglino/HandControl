// HandControl — bindings.ts schema tests (TASK #v2.2 sub-gate).
//
// Verifies:
//   - The 9 ActionDescriptor kinds round-trip through the discriminated union.
//   - The default profile parses cleanly and contains ≥8 bindings.
//   - HIGH_RISK_SHORTCUTS is matched by `isHighRiskShortcut` (case-insensitive).
//   - Negative validation: malformed shapes are rejected.

import { describe, it, expect } from 'vitest';
import {
  ActionDescriptor,
  GestureBinding,
  BindingProfile,
  HIGH_RISK_SHORTCUTS,
  isHighRiskShortcut,
  makeDefaultBindingProfile,
  makeDefaultBindingProfiles,
  DEFAULT_BINDING_PROFILE_ID,
  DEFAULT_CURSOR_FEEDBACK_COLORS,
} from '../bindings';

// ---------------------------------------------------------------------------
// ActionDescriptor — happy path for each of the 9 kinds
// ---------------------------------------------------------------------------

describe('ActionDescriptor', () => {
  it('accepts click LEFT/RIGHT/MIDDLE', () => {
    expect(ActionDescriptor.parse({ kind: 'click', button: 'LEFT' })).toEqual({
      kind: 'click',
      button: 'LEFT',
    });
    expect(ActionDescriptor.parse({ kind: 'click', button: 'RIGHT' })).toEqual({
      kind: 'click',
      button: 'RIGHT',
    });
    expect(ActionDescriptor.parse({ kind: 'click', button: 'MIDDLE' })).toEqual({
      kind: 'click',
      button: 'MIDDLE',
    });
  });

  it('accepts shortcut with 1..6 keys', () => {
    expect(ActionDescriptor.parse({ kind: 'shortcut', keys: ['Ctrl', 'c'] })).toEqual({
      kind: 'shortcut',
      keys: ['Ctrl', 'c'],
    });
    expect(
      ActionDescriptor.parse({ kind: 'shortcut', keys: ['A', 'B', 'C', 'D', 'E', 'F'] }),
    ).toBeTruthy();
  });

  it('rejects shortcut with empty keys', () => {
    expect(() => ActionDescriptor.parse({ kind: 'shortcut', keys: [] })).toThrow();
  });

  it('rejects shortcut with too many keys (>6)', () => {
    expect(() =>
      ActionDescriptor.parse({ kind: 'shortcut', keys: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] }),
    ).toThrow();
  });

  it('accepts launch_app with optional args', () => {
    expect(
      ActionDescriptor.parse({
        kind: 'launch_app',
        path: 'C:/Windows/notepad.exe',
        args: ['hello.txt'],
      }),
    ).toBeTruthy();
    expect(
      ActionDescriptor.parse({ kind: 'launch_app', path: 'C:/Windows/notepad.exe' }),
    ).toBeTruthy();
  });

  it('accepts open_url with http/https', () => {
    expect(ActionDescriptor.parse({ kind: 'open_url', url: 'https://example.com' })).toBeTruthy();
    expect(ActionDescriptor.parse({ kind: 'open_url', url: 'http://localhost:3000' })).toBeTruthy();
  });

  it('rejects open_url with malformed url', () => {
    expect(() => ActionDescriptor.parse({ kind: 'open_url', url: 'not a url' })).toThrow();
  });

  it('accepts type_text up to 2000 chars', () => {
    expect(ActionDescriptor.parse({ kind: 'type_text', text: 'hello world' })).toBeTruthy();
    expect(ActionDescriptor.parse({ kind: 'type_text', text: 'a'.repeat(2000) })).toBeTruthy();
  });

  it('rejects type_text >2000 chars', () => {
    expect(() => ActionDescriptor.parse({ kind: 'type_text', text: 'a'.repeat(2001) })).toThrow();
  });

  it('accepts macro with nested actions and optional delays', () => {
    const m = ActionDescriptor.parse({
      kind: 'macro',
      steps: [
        { action: { kind: 'shortcut', keys: ['Ctrl', 'c'] }, delayMs: 100 },
        { action: { kind: 'shortcut', keys: ['Ctrl', 'v'] } },
      ],
    });
    expect(m.kind).toBe('macro');
  });

  it('accepts a macro nested inside a macro (recursion)', () => {
    expect(
      ActionDescriptor.parse({
        kind: 'macro',
        steps: [
          {
            action: {
              kind: 'macro',
              steps: [{ action: { kind: 'click', button: 'LEFT' } }],
            },
          },
        ],
      }),
    ).toBeTruthy();
  });

  it('rejects macro with 0 steps or >20 steps', () => {
    expect(() => ActionDescriptor.parse({ kind: 'macro', steps: [] })).toThrow();
    const tooMany = Array.from({ length: 21 }, () => ({
      action: { kind: 'click' as const, button: 'LEFT' as const },
    }));
    expect(() => ActionDescriptor.parse({ kind: 'macro', steps: tooMany })).toThrow();
  });

  it('rejects macro step with delayMs out of range', () => {
    expect(() =>
      ActionDescriptor.parse({
        kind: 'macro',
        steps: [{ action: { kind: 'click', button: 'LEFT' }, delayMs: 6000 }],
      }),
    ).toThrow();
  });

  it('accepts pause_toggle, ptt, and all 6 system commands', () => {
    expect(ActionDescriptor.parse({ kind: 'pause_toggle' })).toEqual({ kind: 'pause_toggle' });
    expect(ActionDescriptor.parse({ kind: 'ptt' })).toEqual({ kind: 'ptt' });
    for (const cmd of [
      'vol_up',
      'vol_down',
      'mute',
      'media_play_pause',
      'brightness_up',
      'brightness_down',
    ] as const) {
      expect(ActionDescriptor.parse({ kind: 'system', cmd })).toEqual({ kind: 'system', cmd });
    }
  });

  it('rejects unknown action kind', () => {
    expect(() => ActionDescriptor.parse({ kind: 'launch_missile' })).toThrow();
  });
});

// ---------------------------------------------------------------------------
// GestureBinding & BindingProfile
// ---------------------------------------------------------------------------

describe('GestureBinding', () => {
  it('accepts a minimal binding and fills enabled=true by default', () => {
    const b = GestureBinding.parse({
      id: 'b-001',
      gesture: 'pinch_thumb_index',
      hand: 'R',
      action: { kind: 'click', button: 'LEFT' },
    });
    expect(b.enabled).toBe(true);
  });

  it('accepts a binding with composite second-hand modifier', () => {
    expect(
      GestureBinding.parse({
        id: 'b-002',
        gesture: 'pinch_thumb_index',
        hand: 'R',
        composite: { with: 'open_palm', hand: 'L' },
        action: { kind: 'click', button: 'LEFT' },
        enabled: true,
      }),
    ).toBeTruthy();
  });

  it('rejects a binding with invalid hand value', () => {
    expect(() =>
      GestureBinding.parse({
        id: 'b-003',
        gesture: 'fist',
        hand: 'WRIST',
        action: { kind: 'ptt' },
      }),
    ).toThrow();
  });

  it('rejects a binding with empty id', () => {
    expect(() =>
      GestureBinding.parse({
        id: '',
        gesture: 'fist',
        hand: 'L',
        action: { kind: 'ptt' },
      }),
    ).toThrow();
  });
});

describe('BindingProfile', () => {
  it('accepts a profile with up to 60 bindings', () => {
    const profile = makeDefaultBindingProfile();
    expect(profile.id).toBe(DEFAULT_BINDING_PROFILE_ID);
    expect(profile.name).toBe('Default');
    expect(profile.bindings.length).toBeGreaterThanOrEqual(8);
  });

  it('rejects a profile with >60 bindings', () => {
    const tooMany = Array.from({ length: 61 }, (_, i) => ({
      id: `b-${i}`,
      gesture: 'pinch_thumb_index',
      hand: 'R' as const,
      action: { kind: 'click' as const, button: 'LEFT' as const },
      enabled: true,
    }));
    expect(() =>
      BindingProfile.parse({
        id: 'p-too-many',
        name: 'Too Many',
        bindings: tooMany,
        createdAt: new Date().toISOString(),
      }),
    ).toThrow();
  });

  it('rejects a profile with empty name', () => {
    expect(() =>
      BindingProfile.parse({
        id: 'p-1',
        name: '',
        bindings: [],
        createdAt: new Date().toISOString(),
      }),
    ).toThrow();
  });
});

// ---------------------------------------------------------------------------
// HIGH_RISK_SHORTCUTS
// ---------------------------------------------------------------------------

describe('isHighRiskShortcut', () => {
  it('matches all 6 known dangerous combos exactly', () => {
    expect(HIGH_RISK_SHORTCUTS.length).toBe(6);
    for (const combo of HIGH_RISK_SHORTCUTS) {
      expect(isHighRiskShortcut([...combo])).toBe(true);
    }
  });

  it('matches case-insensitively', () => {
    expect(isHighRiskShortcut(['win', 'l'])).toBe(true);
    expect(isHighRiskShortcut(['ALT', 'F4'])).toBe(true);
    expect(isHighRiskShortcut(['CTRL', 'alt', 'DELETE'])).toBe(true);
  });

  it('rejects safe combos', () => {
    expect(isHighRiskShortcut(['Ctrl', 'c'])).toBe(false);
    expect(isHighRiskShortcut(['Ctrl', 'v'])).toBe(false);
    expect(isHighRiskShortcut(['Alt', 'Tab'])).toBe(false);
    expect(isHighRiskShortcut(['Win'])).toBe(false);
  });

  it('rejects super-strings of dangerous combos (length-sensitive)', () => {
    // ['Win','L','X'] is NOT 'Win+L' — different chord, length differs.
    expect(isHighRiskShortcut(['Win', 'L', 'X'])).toBe(false);
  });

  it('rejects empty input', () => {
    expect(isHighRiskShortcut([])).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// makeDefaultBindingProfile
// ---------------------------------------------------------------------------

describe('makeDefaultBindingProfile', () => {
  it('returns a parseable BindingProfile', () => {
    const profile = makeDefaultBindingProfile();
    // Round-trip — should not throw.
    expect(() => BindingProfile.parse(profile)).not.toThrow();
  });

  it('contains the v0.1.0 hardcoded mapping (≥8 bindings)', () => {
    const profile = makeDefaultBindingProfile();
    expect(profile.bindings.length).toBeGreaterThanOrEqual(8);
    const ids = profile.bindings.map((b) => b.id);
    expect(ids).toContain('b-001-pinch-ti-left');
    expect(ids).toContain('b-002-pinch-tm-right');
    expect(ids).toContain('b-003-fist-ptt');
    expect(ids).toContain('b-004-scissors-copy');
    expect(ids).toContain('b-005-flick-paste');
  });

  it('every binding has valid non-empty id and gesture', () => {
    for (const b of makeDefaultBindingProfile().bindings) {
      expect(typeof b.id).toBe('string');
      expect(b.id.length).toBeGreaterThan(0);
      expect(typeof b.gesture).toBe('string');
      expect(b.gesture.length).toBeGreaterThan(0);
    }
  });

  it('makeDefaultBindingProfiles returns array form for SettingsV2 default', () => {
    const profiles = makeDefaultBindingProfiles();
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.id).toBe(DEFAULT_BINDING_PROFILE_ID);
  });
});

// ---------------------------------------------------------------------------
// DEFAULT_CURSOR_FEEDBACK_COLORS
// ---------------------------------------------------------------------------

describe('DEFAULT_CURSOR_FEEDBACK_COLORS', () => {
  it('exposes hex color strings for every action kind', () => {
    for (const key of ['LEFT', 'RIGHT', 'DRAG', 'COPY', 'PASTE'] as const) {
      const value = DEFAULT_CURSOR_FEEDBACK_COLORS[key];
      expect(typeof value).toBe('string');
      expect(value).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
  });
});
