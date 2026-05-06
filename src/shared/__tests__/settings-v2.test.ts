// HandControl — settings-v2.ts schema + migration tests (TASK #v2.4 sub-gate).
//
// Verifies:
//   - migrateSettings(undefined) → defaults
//   - migrateSettings(v1-shaped) → v2 with new fields defaulted, v1 fields preserved
//   - migrateSettings(v2-shaped) → idempotent (same shape returned)
//   - SettingsV2.parse fills nested defaults for cursor-feedback colors and ghost overlay
//   - calibrationCompleted defaults to false on v1→v2 migration (forces wizard once)

import { describe, it, expect } from 'vitest';
import {
  SettingsV2,
  defaultSettingsV2,
  migrateSettings,
  CalibrationData,
} from '../settings-v2';
import {
  DEFAULT_BINDING_PROFILE_ID,
  DEFAULT_CURSOR_FEEDBACK_COLORS,
  makeDefaultBindingProfile,
} from '../bindings';

describe('defaultSettingsV2', () => {
  it('produces a fully-populated, schema-valid v2 object', () => {
    const s = defaultSettingsV2();
    expect(s.schemaVersion).toBe(2);
    expect(s.model).toBe('base'); // BUG-03 Round 10: default back to base
    expect(s.calibration).toBeNull();
    expect(s.calibrationCompleted).toBe(false);
    expect(s.backgroundMode).toBe(false);
    expect(s.autoLaunchAtLogin).toBe(false);
    expect(s.activeProfileId).toBe(DEFAULT_BINDING_PROFILE_ID);
    expect(s.bindingProfiles).toHaveLength(1);
    expect(s.bindingProfiles[0]?.id).toBe(DEFAULT_BINDING_PROFILE_ID);
  });

  it('exposes the expected default cursor-feedback colors', () => {
    const s = defaultSettingsV2();
    expect(s.cursorFeedback.colors.LEFT).toBe(DEFAULT_CURSOR_FEEDBACK_COLORS.LEFT);
    expect(s.cursorFeedback.colors.RIGHT).toBe(DEFAULT_CURSOR_FEEDBACK_COLORS.RIGHT);
  });

  it('uses sentinel x=y=-1 on ghostOverlay (compute bottom-right at first show)', () => {
    const s = defaultSettingsV2();
    expect(s.ghostOverlay.x).toBe(-1);
    expect(s.ghostOverlay.y).toBe(-1);
    expect(s.ghostOverlay.opacity).toBeCloseTo(0.85);
  });
});

describe('migrateSettings — v1 → v2', () => {
  it('migrates a v1-shaped object preserving v1 field values', () => {
    const v1 = {
      schemaVersion: 1,
      model: 'small',
      modelDownloadedSmall: true,
      backgroundMode: true,
      pausedByDefault: true,
      clickSoundVolume: 0.7,
      filter: { mincutoff: 2.0, beta: 0.01, dcutoff: 1.5 },
      pinchThreshold: 0.06,
      panicHotkey: 'Escape',
    };
    const v2 = migrateSettings(v1);
    expect(v2.schemaVersion).toBe(2);
    expect(v2.model).toBe('small');
    expect(v2.modelDownloadedSmall).toBe(true);
    expect(v2.backgroundMode).toBe(true);
    expect(v2.pausedByDefault).toBe(true);
    expect(v2.clickSoundVolume).toBeCloseTo(0.7);
    expect(v2.filter.mincutoff).toBeCloseTo(2.0);
    expect(v2.filter.beta).toBeCloseTo(0.01);
    expect(v2.pinchThreshold).toBeCloseTo(0.06);
    // v2-new fields fall through to defaults
    expect(v2.calibration).toBeNull();
    expect(v2.calibrationCompleted).toBe(false);
    expect(v2.bindingProfiles).toHaveLength(1);
    expect(v2.activeProfileId).toBe(DEFAULT_BINDING_PROFILE_ID);
  });

  it('forces calibrationCompleted=false on upgrade so user goes through wizard', () => {
    const v1 = { schemaVersion: 1, model: 'base' };
    const v2 = migrateSettings(v1);
    expect(v2.calibrationCompleted).toBe(false);
    expect(v2.calibration).toBeNull();
  });

  it('migrates a v1 object missing schemaVersion entirely', () => {
    const v1NoVersion = { model: 'small', clickSoundVolume: 0.42 };
    const v2 = migrateSettings(v1NoVersion);
    expect(v2.schemaVersion).toBe(2);
    expect(v2.model).toBe('small');
    expect(v2.clickSoundVolume).toBeCloseTo(0.42);
  });

  it('migrates a partial v1 object filling missing v1 fields with defaults', () => {
    const v1Partial = { schemaVersion: 1 };
    const v2 = migrateSettings(v1Partial);
    expect(v2.model).toBe('base'); // BUG-03 Round 10: default back to base
    expect(v2.modelDownloadedSmall).toBe(false);
    expect(v2.clickSoundVolume).toBeCloseTo(0.3);
    // cursor-smoothness-optimization AC-2: re-tuned defaults.
    expect(v2.filter.mincutoff).toBeCloseTo(1.5);
    expect(v2.filter.beta).toBeCloseTo(0.1);
  });

  it('lifts the legacy exact One-Euro defaults (1.0/0.007) to the new defaults (1.5/0.1) on v1→v2', () => {
    // AC-2.5: a user who never customized smoothing sees the better feel
    // automatically; if they had typed 1.0 explicitly they re-get the new
    // recommended value (acceptable false-positive — slider is reachable).
    const v1 = {
      schemaVersion: 1,
      filter: { mincutoff: 1.0, beta: 0.007, dcutoff: 1.0 },
    };
    const v2 = migrateSettings(v1);
    expect(v2.filter.mincutoff).toBeCloseTo(1.5);
    expect(v2.filter.beta).toBeCloseTo(0.1);
    expect(v2.filter.dcutoff).toBeCloseTo(1.0);
  });

  it('preserves a custom v1 filter value across migration (does NOT lift)', () => {
    // AC-2.5: any value that is NOT the exact old default is treated as
    // user-customized and passes through untouched.
    const v1 = {
      schemaVersion: 1,
      filter: { mincutoff: 0.8, beta: 0.05, dcutoff: 1.0 },
    };
    const v2 = migrateSettings(v1);
    expect(v2.filter.mincutoff).toBeCloseTo(0.8);
    expect(v2.filter.beta).toBeCloseTo(0.05);
  });
});

describe('migrateSettings — defaults & idempotency', () => {
  it('undefined input returns defaultSettingsV2', () => {
    expect(migrateSettings(undefined)).toEqual(defaultSettingsV2());
  });

  it('null input returns defaultSettingsV2', () => {
    expect(migrateSettings(null)).toEqual(defaultSettingsV2());
  });

  it('non-object input (e.g. corrupted file parsed to a string) returns defaults', () => {
    expect(migrateSettings('garbage')).toEqual(defaultSettingsV2());
    expect(migrateSettings(42)).toEqual(defaultSettingsV2());
  });

  it('empty object input returns defaultSettingsV2', () => {
    expect(migrateSettings({})).toEqual(defaultSettingsV2());
  });

  it('is idempotent on an already-v2 object', () => {
    const v2 = defaultSettingsV2();
    const again = migrateSettings(v2);
    expect(again).toEqual(v2);
    // Run a third time — still stable.
    expect(migrateSettings(again)).toEqual(v2);
  });

  it('round-trips a v2 object with non-default values without losing them', () => {
    const v2: SettingsV2 = {
      ...defaultSettingsV2(),
      model: 'small',
      backgroundMode: true,
      calibrationCompleted: true,
      activeProfileId: DEFAULT_BINDING_PROFILE_ID,
    };
    const out = migrateSettings(v2);
    expect(out.model).toBe('small');
    expect(out.backgroundMode).toBe(true);
    expect(out.calibrationCompleted).toBe(true);
  });

  it('round-trips a fully-populated calibration object', () => {
    const cal = CalibrationData.parse({
      activeRect: { x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.9 },
      pinchThreshold: 0.05,
      openPalmRadius: 0.45,
      dominantHand: 'R',
      referenceHandSize: 0.3,
      completedAt: '2026-05-04T12:00:00.000Z',
    });
    const v2 = SettingsV2.parse({
      schemaVersion: 2,
      calibration: cal,
      calibrationCompleted: true,
    });
    expect(v2.calibration).toEqual(cal);
    expect(v2.calibrationCompleted).toBe(true);
    expect(migrateSettings(v2)).toEqual(v2);
  });
});

describe('SettingsV2 schema — validation', () => {
  it('rejects schemaVersion that is not literal 2', () => {
    expect(() => SettingsV2.parse({ schemaVersion: 1 })).toThrow();
    expect(() => SettingsV2.parse({ schemaVersion: 99 })).toThrow();
  });

  it('rejects out-of-range clickSoundVolume', () => {
    expect(() => SettingsV2.parse({ schemaVersion: 2, clickSoundVolume: 1.5 })).toThrow();
    expect(() => SettingsV2.parse({ schemaVersion: 2, clickSoundVolume: -0.1 })).toThrow();
  });

  it('rejects bindingProfiles = []', () => {
    expect(() => SettingsV2.parse({ schemaVersion: 2, bindingProfiles: [] })).toThrow();
  });

  // SECURITY_AUDIT_V2 LOW-1: bindingProfiles is capped at 20 to prevent
  // unbounded settings file growth from a malicious profile import.
  it('accepts bindingProfiles array of 20 (the cap)', () => {
    const profiles = Array.from({ length: 20 }, (_, i) => ({
      ...makeDefaultBindingProfile(),
      id: `p-${i}`,
      name: `Profile ${i}`,
    }));
    expect(() =>
      SettingsV2.parse({
        schemaVersion: 2,
        bindingProfiles: profiles,
        activeProfileId: 'p-0',
      }),
    ).not.toThrow();
  });

  it('rejects bindingProfiles array of 21 (one over the cap)', () => {
    const profiles = Array.from({ length: 21 }, (_, i) => ({
      ...makeDefaultBindingProfile(),
      id: `p-${i}`,
      name: `Profile ${i}`,
    }));
    expect(() =>
      SettingsV2.parse({
        schemaVersion: 2,
        bindingProfiles: profiles,
        activeProfileId: 'p-0',
      }),
    ).toThrow();
  });
});

// -------------------------------------------------------------------------
// cursor-control-and-state-indicator.md (Blocco 1) — three new sub-configs.
// -------------------------------------------------------------------------

describe('SettingsV2 — mouseDetect (Blocco 1)', () => {
  it('defaults to enabled with the documented thresholds', () => {
    const s = defaultSettingsV2();
    expect(s.mouseDetect.enabled).toBe(true);
    expect(s.mouseDetect.movementThresholdPx).toBe(5);
    expect(s.mouseDetect.pollIntervalMs).toBe(100);
    // BUG-01: settleMs default bumped 50 → 200, handModeThresholdPx 30 → 50,
    // requiredStreak introduced with default 3.
    expect(s.mouseDetect.settleMs).toBe(200);
    expect(s.mouseDetect.handModeThresholdPx).toBe(80);
    expect(s.mouseDetect.requiredStreak).toBe(8);
  });

  it('rejects movementThresholdPx < 1', () => {
    expect(() =>
      SettingsV2.parse({
        schemaVersion: 2,
        mouseDetect: { enabled: true, movementThresholdPx: 0, pollIntervalMs: 100, settleMs: 50 },
      }),
    ).toThrow();
  });

  it('rejects movementThresholdPx > 50', () => {
    expect(() =>
      SettingsV2.parse({
        schemaVersion: 2,
        mouseDetect: { enabled: true, movementThresholdPx: 51, pollIntervalMs: 100, settleMs: 50 },
      }),
    ).toThrow();
  });

  it('accepts boundary values 1 and 50', () => {
    expect(() =>
      SettingsV2.parse({
        schemaVersion: 2,
        mouseDetect: { enabled: true, movementThresholdPx: 1, pollIntervalMs: 100, settleMs: 50 },
      }),
    ).not.toThrow();
    expect(() =>
      SettingsV2.parse({
        schemaVersion: 2,
        mouseDetect: { enabled: true, movementThresholdPx: 50, pollIntervalMs: 100, settleMs: 50 },
      }),
    ).not.toThrow();
  });
});

describe('SettingsV2 — pttSafety (Blocco 1)', () => {
  it('exposes the documented PTT-safety defaults', () => {
    const s = defaultSettingsV2();
    expect(s.pttSafety.maxHoldMs).toBe(30000); // BUG-04 follow-up: long phrases
    expect(s.pttSafety.handLostGraceMs).toBe(500);
    expect(s.pttSafety.cursorEscapeDeltaPct).toBeCloseTo(0.1);
    expect(s.pttSafety.cursorEscapeWindowMs).toBe(500);
  });

  it('rejects cursorEscapeDeltaPct outside [0,1]', () => {
    expect(() =>
      SettingsV2.parse({
        schemaVersion: 2,
        pttSafety: {
          maxHoldMs: 30000,
          handLostGraceMs: 500,
          cursorEscapeDeltaPct: 1.5,
          cursorEscapeWindowMs: 500,
        },
      }),
    ).toThrow();
  });
});

describe('SettingsV2 — stateIndicator (Blocco 1)', () => {
  it('defaults to banner+miniOverlay enabled with sentinel coordinates', () => {
    const s = defaultSettingsV2();
    expect(s.stateIndicator.showBanner).toBe(true);
    expect(s.stateIndicator.showMiniOverlay).toBe(true);
    expect(s.stateIndicator.miniOverlayX).toBe(-1);
    expect(s.stateIndicator.miniOverlayY).toBe(-1);
  });
});

describe('migrateSettings — fills new Blocco 1 fields with defaults', () => {
  it('v1 doc → migrated v2 has mouseDetect/pttSafety/stateIndicator filled', () => {
    const v1 = { schemaVersion: 1, model: 'base' as const };
    const v2 = migrateSettings(v1);
    expect(v2.mouseDetect.enabled).toBe(true);
    expect(v2.mouseDetect.movementThresholdPx).toBe(5);
    expect(v2.pttSafety.maxHoldMs).toBe(30000); // BUG-04 follow-up: long phrases
    expect(v2.stateIndicator.showBanner).toBe(true);
    expect(v2.stateIndicator.miniOverlayX).toBe(-1);
  });

  it('already-v2 doc missing the new fields → migrate fills defaults (forward compat)', () => {
    // Simulate a settings file written by a pre-Blocco-1 v0.2.x release that
    // already had schemaVersion=2 but did not yet know about the new fields.
    const v2Pre = {
      schemaVersion: 2,
      model: 'small',
      modelDownloadedSmall: true,
      pausedByDefault: false,
      clickSoundVolume: 0.3,
      filter: { mincutoff: 1.0, beta: 0.007, dcutoff: 1.0 },
      pinchThreshold: 0.05,
      panicHotkey: 'Escape',
      calibration: null,
      calibrationCompleted: true,
      backgroundMode: false,
      autoLaunchAtLogin: false,
      ghostOverlay: {
        enabled: true,
        x: -1,
        y: -1,
        w: 200,
        h: 120,
        opacity: 0.85,
        showCamera: true,
        showSkeleton: true,
        showStateLabel: true,
      },
      cursorFeedback: {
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
      },
      bindingProfiles: [makeDefaultBindingProfile()],
      activeProfileId: DEFAULT_BINDING_PROFILE_ID,
      // mouseDetect, pttSafety, stateIndicator absent — must be backfilled.
    };
    const out = migrateSettings(v2Pre);
    expect(out.mouseDetect.enabled).toBe(true);
    expect(out.mouseDetect.movementThresholdPx).toBe(5);
    expect(out.pttSafety.handLostGraceMs).toBe(500);
    expect(out.stateIndicator.showMiniOverlay).toBe(true);
    // Pre-existing fields must be preserved through the round-trip.
    expect(out.model).toBe('small');
    expect(out.modelDownloadedSmall).toBe(true);
    expect(out.calibrationCompleted).toBe(true);
  });

  it('already-v2 doc WITH the new fields → migrate preserves user values', () => {
    const v2 = {
      ...defaultSettingsV2(),
      mouseDetect: {
        enabled: false,
        movementThresholdPx: 12,
        pollIntervalMs: 200,
        settleMs: 100,
      },
      pttSafety: {
        maxHoldMs: 15000,
        handLostGraceMs: 250,
        cursorEscapeDeltaPct: 0.2,
        cursorEscapeWindowMs: 750,
      },
      stateIndicator: {
        showBanner: false,
        showMiniOverlay: true,
        miniOverlayX: 100,
        miniOverlayY: 200,
      },
    };
    const out = migrateSettings(v2);
    expect(out.mouseDetect.enabled).toBe(false);
    expect(out.mouseDetect.movementThresholdPx).toBe(12);
    expect(out.pttSafety.maxHoldMs).toBe(15000);
    expect(out.stateIndicator.showBanner).toBe(false);
    expect(out.stateIndicator.miniOverlayX).toBe(100);
  });

  // BUG-01: patch migration that lifts the legacy defaults to the new defaults.
  // We detect the EXACT old default values (settleMs=50, handModeThresholdPx=30)
  // and lift them in-place. Custom user overrides are preserved.
  it('BUG-01 patch: legacy mouseDetect defaults lifted to new defaults', () => {
    const v2WithOldDefaults = {
      ...defaultSettingsV2(),
      mouseDetect: {
        enabled: true,
        movementThresholdPx: 5,
        pollIntervalMs: 100,
        settleMs: 50,             // legacy default
        handModeThresholdPx: 30,  // legacy default
      },
    };
    const out = migrateSettings(v2WithOldDefaults);
    expect(out.mouseDetect.settleMs).toBe(200);
    expect(out.mouseDetect.handModeThresholdPx).toBe(80);
    expect(out.mouseDetect.requiredStreak).toBe(8); // backfilled
  });

  it('BUG-01 patch: custom mouseDetect overrides preserved (not lifted)', () => {
    const v2WithCustom = {
      ...defaultSettingsV2(),
      mouseDetect: {
        enabled: true,
        movementThresholdPx: 5,
        pollIntervalMs: 100,
        settleMs: 80,             // custom (not legacy default)
        handModeThresholdPx: 25,  // custom (not 30 / 50 legacy defaults)
        requiredStreak: 7,        // custom (not 3 / 5 legacy defaults)
      },
    };
    const out = migrateSettings(v2WithCustom);
    expect(out.mouseDetect.settleMs).toBe(80);
    expect(out.mouseDetect.handModeThresholdPx).toBe(25);
    expect(out.mouseDetect.requiredStreak).toBe(7);
  });

  it('BUG-01 patch: only legacy settleMs lifted, custom handModeThresholdPx preserved', () => {
    const v2Mixed = {
      ...defaultSettingsV2(),
      mouseDetect: {
        enabled: true,
        movementThresholdPx: 5,
        pollIntervalMs: 100,
        settleMs: 50,             // legacy
        handModeThresholdPx: 25,  // custom
      },
    };
    const out = migrateSettings(v2Mixed);
    expect(out.mouseDetect.settleMs).toBe(200); // lifted
    expect(out.mouseDetect.handModeThresholdPx).toBe(25); // preserved
  });
});
