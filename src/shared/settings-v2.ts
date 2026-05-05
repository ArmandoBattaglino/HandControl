// HandControl — v2 Settings schema + v0.1.0 → v0.2.0 migration (TASK #v2.3 / #v2.4).
//
// PURE shared module. Imports zod and `./bindings`. NO `electron`, `fs`, `nut-js`,
// `smart-whisper`, `child_process`, MediaPipe, or any DOM globals — must be
// importable from main, preload, and renderer alike.
//
// The v1 `Settings` shape (in `src/main/settings/SettingsStore.ts`) is a
// PROPER SUBSET of `SettingsV2`: every v1 field exists here verbatim with the
// same default. The `schemaVersion` literal jumps from `1` to `2`; v1 callers
// still work because `migrateSettings()` accepts both shapes (and undefined,
// and {}) and always returns a SettingsV2.
//
// New v2-only fields (per AREA v2-1 spec):
//   calibration: CalibrationData | null      (Feature 2 — Calibration Wizard)
//   calibrationCompleted: boolean             (per-install gate; upgraders go
//                                              through the wizard on first
//                                              v0.2.0 launch — calibrationCompleted
//                                              defaults to false even on upgrade)
//   backgroundMode: boolean                   (Feature 3)
//   autoLaunchAtLogin: boolean                (Feature 3)
//   ghostOverlay: GhostOverlayConfig          (Feature 3)
//   cursorFeedback: CursorFeedbackConfig      (Feature 3-bis)
//   bindingProfiles: BindingProfile[]         (Feature 4)
//   activeProfileId: string                   (Feature 4)

import { z } from 'zod';
import {
  BindingProfile,
  DEFAULT_BINDING_PROFILE_ID,
  DEFAULT_CURSOR_FEEDBACK_COLORS,
  makeDefaultBindingProfile,
} from './bindings';

// ---------------------------------------------------------------------------
// CalibrationData (Feature 2). Persisted after the wizard's 5-step flow.
// `null` until completed; `calibrationCompleted` is the boolean gate.
// ---------------------------------------------------------------------------

export const CalibrationData = z.object({
  /** Active rectangle in normalized [0,1] camera space — bounds for cursor mapping. */
  activeRect: z.object({
    x1: z.number().min(0).max(1),
    y1: z.number().min(0).max(1),
    x2: z.number().min(0).max(1),
    y2: z.number().min(0).max(1),
  }),
  /** Pinch threshold (normalized landmark distance), measured by the wizard. */
  pinchThreshold: z.number().min(0.01).max(0.2),
  /** Open-palm radius (normalized fingertip↔palm distance). */
  openPalmRadius: z.number().min(0.2).max(0.8),
  dominantHand: z.enum(['L', 'R']),
  /** Reference hand bbox diagonal at the user's chosen distance. */
  referenceHandSize: z.number().min(0.05).max(1.0),
  /** ISO 8601 UTC timestamp at which the wizard was completed. */
  completedAt: z.string(),
});
export type CalibrationData = z.infer<typeof CalibrationData>;

// ---------------------------------------------------------------------------
// GhostOverlayConfig (Feature 3). Always-on-top click-through window shown in
// background mode. Sentinel x=y=-1 means "compute bottom-right at first show".
// ---------------------------------------------------------------------------

export const GhostOverlayConfig = z.object({
  enabled: z.boolean().default(true),
  x: z.number().int().default(-1),
  y: z.number().int().default(-1),
  w: z.number().int().min(120).max(800).default(200),
  h: z.number().int().min(80).max(600).default(120),
  opacity: z.number().min(0.3).max(1.0).default(0.85),
  showCamera: z.boolean().default(true),
  showSkeleton: z.boolean().default(true),
  showStateLabel: z.boolean().default(true),
});
export type GhostOverlayConfig = z.infer<typeof GhostOverlayConfig>;

// ---------------------------------------------------------------------------
// CursorFeedbackConfig (Feature 3-bis). Toggles + per-action color palette
// for the global cursor-feedback overlay window.
// ---------------------------------------------------------------------------

export const CursorFeedbackColors = z.object({
  LEFT: z.string().default(DEFAULT_CURSOR_FEEDBACK_COLORS.LEFT),
  RIGHT: z.string().default(DEFAULT_CURSOR_FEEDBACK_COLORS.RIGHT),
  DRAG: z.string().default(DEFAULT_CURSOR_FEEDBACK_COLORS.DRAG),
  COPY: z.string().default(DEFAULT_CURSOR_FEEDBACK_COLORS.COPY),
  PASTE: z.string().default(DEFAULT_CURSOR_FEEDBACK_COLORS.PASTE),
});
export type CursorFeedbackColors = z.infer<typeof CursorFeedbackColors>;

export const CursorFeedbackConfig = z.object({
  enabled: z.boolean().default(true),
  ring: z.boolean().default(true),
  trail: z.boolean().default(false),
  aura: z.boolean().default(false),
  ripple: z.boolean().default(true),
  flash: z.boolean().default(false),
  sound: z.boolean().default(true),
  colors: CursorFeedbackColors.default({}),
});
export type CursorFeedbackConfig = z.infer<typeof CursorFeedbackConfig>;

// ---------------------------------------------------------------------------
// MouseDetectConfig (Blocco 1 / Blocco 4 — Mouse Control auto-detect).
// Polls the OS pointer position; when the cursor moves > movementThresholdPx
// since the last poll AND we're not in the post-MOVE_CURSOR settle window,
// the ControlStateService flips ControlSource to MOUSE. The user reclaims with
// the dedicated gesture (Blocco 5).
//
// `settleMs` is the post-MOVE_CURSOR ignore window: HandControl itself is the
// last actor that moved the cursor, so we mustn't interpret our own move as
// a physical-mouse wiggle (false positive that would yield control instantly
// after every cursor update).
// ---------------------------------------------------------------------------

export const MouseDetectConfig = z.object({
  enabled: z.boolean().default(true),
  /** Pixels of OS-cursor delta between polls before we declare "mouse moved". */
  movementThresholdPx: z.number().int().min(1).max(50).default(5),
  /** Polling cadence in ms. 100 ms = 10 Hz, cheap on Windows. */
  pollIntervalMs: z.number().int().min(20).max(1000).default(100),
  /**
   * Post-MOVE_CURSOR ignore window — see header comment above.
   * BUG-01: bumped 50 → 200 ms. The previous 50 ms was tighter than the
   * 100 ms poll cadence, so a tick falling 51-99 ms after a hand move was
   * already out of grace, causing spurious detections from any tiny
   * coordinate disagreement (rounding, OS scheduling).
   */
  settleMs: z.number().int().min(0).max(2000).default(200),
  /**
   * Asymmetric threshold (Step 3 / minimize-control-fix.md). When ControlSource
   * is currently HAND, the monitor uses this larger threshold so that small
   * stray OS-cursor jumps (notifications, hover effects, OS smoothing,
   * third-party software like FancyZones / OEM mouse drivers / hover-magnet
   * utilities) do not spuriously flip control back to MOUSE.
   * BUG-01 round 5 (2026-05-05 dogfood): bumped 50 → 80 px. With 50 px,
   * sustained small drifts (10-25 px per tick) still accumulated streak
   * and flipped to MOUSE. 80 px requires a clearly intentional motion.
   */
  handModeThresholdPx: z.number().int().min(10).max(200).default(80),
  /**
   * BUG-01 streak detection. How many CONSECUTIVE poll ticks must report
   * "delta > effectiveThreshold AND outside settle/debounce" before we
   * actually emit `'mouse-detected'` and flip ControlSource to MOUSE.
   *
   * - 1  = legacy behavior (single tick triggers, fragile to single-shot
   *        third-party cursor jumps).
   * - 3  = ~300 ms of sustained motion required.
   * - 5  = ~500 ms; was the previous default.
   * - 8  = current default (round 5). ~800 ms of sustained mouse motion.
   *        Adds latency to legit mouse hand-over but virtually eliminates
   *        spurious flips during hand-resume bursts (dogfood log shows the
   *        bursts last < 600 ms typically).
   */
  requiredStreak: z.number().int().min(1).max(20).default(8),
});
export type MouseDetectConfig = z.infer<typeof MouseDetectConfig>;

// ---------------------------------------------------------------------------
// PttSafetyConfig (Blocco 3 — PTT safety nets).
// Belt-and-braces guards around the dictation push-to-talk gesture so a stuck
// hand / lost-tracking event can't leave the recorder running indefinitely
// (battery + privacy + stuck-modifier risk).
//
// - maxHoldMs: hard cap on PTT hold time; force-release after this even if the
//   gesture appears still held.
// - handLostGraceMs: if the dictating hand disappears, wait this long before
//   ending PTT (tolerate brief MediaPipe dropouts).
// - cursorEscapeDeltaPct: if the cursor wanders > X% of screen diagonal during
//   PTT in cursorEscapeWindowMs, treat as accidental and end PTT.
// - cursorEscapeWindowMs: window over which the delta is measured.
// ---------------------------------------------------------------------------

export const PttSafetyConfig = z.object({
  // BUG-03 round 6: hard cap lowered 30000 → 10000 ms. A real PTT
  // dictation rarely exceeds 8 s (the 60 s buffer cap is a separate hard
  // limit). 10 s is enough for a long sentence but fast enough to release
  // the user from a stuck DICTATING state if the classifier gets confused.
  maxHoldMs: z.number().int().min(1000).max(120000).default(10000),
  handLostGraceMs: z.number().int().min(0).max(5000).default(500),
  /** Fraction of screen diagonal — 0.10 = 10%. */
  cursorEscapeDeltaPct: z.number().min(0).max(1).default(0.1),
  cursorEscapeWindowMs: z.number().int().min(50).max(5000).default(500),
});
export type PttSafetyConfig = z.infer<typeof PttSafetyConfig>;

// ---------------------------------------------------------------------------
// StateIndicatorConfig (Blocco 6 — triple-surface indicator).
// Toggles for the in-app HUD banner and the always-on-top mini overlay.
// `miniOverlayX/Y === -1` is the sentinel "compute top-right of primary
// display at first show" (mirrors the ghost overlay convention).
// ---------------------------------------------------------------------------

export const StateIndicatorConfig = z.object({
  showBanner: z.boolean().default(true),
  showMiniOverlay: z.boolean().default(true),
  miniOverlayX: z.number().int().default(-1),
  miniOverlayY: z.number().int().default(-1),
});
export type StateIndicatorConfig = z.infer<typeof StateIndicatorConfig>;

// ---------------------------------------------------------------------------
// FilterSettings — One-Euro filter parameters (v1, preserved verbatim).
// ---------------------------------------------------------------------------

export const FilterSettings = z.object({
  mincutoff: z.number().default(1.0),
  beta: z.number().default(0.007),
  dcutoff: z.number().default(1.0),
});
export type FilterSettings = z.infer<typeof FilterSettings>;

// ---------------------------------------------------------------------------
// SettingsV2 — the full persisted shape.
// ---------------------------------------------------------------------------

export const SettingsV2 = z.object({
  schemaVersion: z.literal(2),

  // --- v1 fields preserved (same defaults as v0.1.0) ---
  // BUG-03 Round 8i: default flipped to 'tiny' because dogfood showed
  // 'base' triggers STATUS_STACK_BUFFER_OVERRUN inside whisper.cpp on
  // every transcribe — even isolated in a UtilityProcess. Tiny has
  // smaller internal buffers and the crash is virtually eliminated.
  // Users who want better quality can upgrade to 'base' or 'small' from
  // Settings (F2 → Vocale) or by editing the settings JSON.
  model: z.enum(['tiny', 'base', 'small']).default('tiny'),
  modelDownloadedSmall: z.boolean().default(false),
  pausedByDefault: z.boolean().default(false),
  /**
   * Master switch for the PTT dictation feature.
   *
   * BUG-03 round 7 (2026-05-05): introduced as default-OFF because the
   * Worker-thread implementation still let STATUS_STACK_BUFFER_OVERRUN
   * inside whisper.cpp kill the Electron main process.
   *
   * BUG-03 round 8 (2026-05-05): re-enabled (default true) after the
   * refactor to `Electron.utilityProcess.fork()`. The whisper runtime now
   * lives in a SEPARATE OS process; a native crash there can only kill
   * the child, the main keeps running. Worst case is a categorised
   * `transcribe_failed` toast and the next dictation respawns a fresh
   * utility.
   */
  dictationEnabled: z.boolean().default(true),
  clickSoundVolume: z.number().min(0).max(1).default(0.3),
  filter: FilterSettings.default({}),
  /** Legacy fallback used by IntentEmitter when calibration is null. */
  pinchThreshold: z.number().default(0.05),
  panicHotkey: z.string().default('Escape'),

  // --- v2 NEW fields ---
  calibration: CalibrationData.nullable().default(null),
  /** Wizard-completion gate. Forced to false on upgrade so users go through it once. */
  calibrationCompleted: z.boolean().default(false),
  backgroundMode: z.boolean().default(false),
  autoLaunchAtLogin: z.boolean().default(false),
  ghostOverlay: GhostOverlayConfig.default({}),
  cursorFeedback: CursorFeedbackConfig.default({}),
  // Cap to mitigate DoS via unbounded settings file growth from a malicious
  // profile import (SECURITY_AUDIT_V2 LOW-1). 20 is generous vs realistic use
  // (per-profile binding cap is 60 in bindings.ts).
  bindingProfiles: z
    .array(BindingProfile)
    .min(1)
    .max(20)
    .default(() => [makeDefaultBindingProfile()]),
  activeProfileId: z.string().min(1).default(DEFAULT_BINDING_PROFILE_ID),

  // --- Cursor-control + state-indicator follow-up (cursor-control-and-state-indicator.md) ---
  mouseDetect: MouseDetectConfig.default({}),
  pttSafety: PttSafetyConfig.default({}),
  stateIndicator: StateIndicatorConfig.default({}),
});
export type SettingsV2 = z.infer<typeof SettingsV2>;

/** Build a fresh SettingsV2 with every field at its documented default. */
export function defaultSettingsV2(): SettingsV2 {
  return SettingsV2.parse({ schemaVersion: 2 });
}

// ---------------------------------------------------------------------------
// Migration v0.1.0 (schemaVersion 1, or no schemaVersion) → v0.2.0 (schemaVersion 2).
//
// Idempotent: passing an already-v2 object returns it unchanged (after a
// validation round-trip that fills in any newly-added defaults).
//
// Strategy:
//   1. If input is null/undefined → return defaultSettingsV2().
//   2. If input.schemaVersion === 2 → SettingsV2.parse(input) (round-trip).
//   3. Otherwise treat as v1: copy known v1 fields verbatim, drop unknown
//      fields, fill v2-new fields from defaults via `SettingsV2.parse`. The
//      parse step also validates that v1 field values are still in-range
//      (e.g. clickSoundVolume in [0,1]). Out-of-range v1 values fall back to
//      their defaults via the schema's `.default()` clauses — this is the
//      desired "don't crash on a hand-edited settings file" behavior.
//
// On unrecoverable parse failure, the `.parse` call throws — the SettingsStore
// caller catches and either (a) falls back to defaults + warn-toast, or (b)
// surfaces the error in a dev-mode-only crash dialog. We do NOT log the raw
// payload (privacy: settings can include user paths via launch_app bindings).
// ---------------------------------------------------------------------------

export function migrateSettings(input: unknown): SettingsV2 {
  if (input === null || input === undefined) {
    return defaultSettingsV2();
  }
  if (typeof input !== 'object') {
    // Corrupted file (e.g. JSON parsed to a string/number) — reset to defaults.
    return defaultSettingsV2();
  }
  const obj = input as Record<string, unknown>;

  // Already v2: round-trip through the schema so any newly-added defaults
  // backfill (forward compat across patch releases of v0.2.x).
  if (obj['schemaVersion'] === 2) {
    // BUG-01 patch migration: users running v0.2.0 had the OLD defaults
    // for mouseDetect.settleMs (50) and mouseDetect.handModeThresholdPx (30)
    // baked into their persisted JSON because zod parses defaults at write
    // time. To get the fix without forcing a schemaVersion bump, we detect
    // the legacy defaults and lift them to the new defaults. Any user who
    // explicitly set a different value (e.g. 80, 25) is preserved — only
    // the exact pair (50, 30) is treated as "unmigrated default". The new
    // `requiredStreak` field is filled by the parse step below.
    const md = obj['mouseDetect'];
    if (md !== null && typeof md === 'object') {
      const m = md as Record<string, unknown>;
      if (m['settleMs'] === 50) m['settleMs'] = 200;
      // round 5: lift legacy 30 px AND legacy 50 px to the new 80 px default.
      if (m['handModeThresholdPx'] === 30 || m['handModeThresholdPx'] === 50) {
        m['handModeThresholdPx'] = 80;
      }
      // round 5: lift legacy streak 3 and 5 to the new 8 default.
      if (m['requiredStreak'] === 3 || m['requiredStreak'] === 5) {
        m['requiredStreak'] = 8;
      }
    }
    return SettingsV2.parse(obj);
  }

  // v1 (schemaVersion 1, or missing entirely). Copy known fields, fill the rest.
  const v1Filter = obj['filter'];
  const merged: Record<string, unknown> = {
    schemaVersion: 2,
    // BUG-03 Round 8i: default model flipped 'base' → 'tiny' to avoid
    // the STATUS_STACK_BUFFER_OVERRUN crash on transcribe.
    model: obj['model'] ?? 'tiny',
    modelDownloadedSmall: obj['modelDownloadedSmall'] ?? false,
    pausedByDefault: obj['pausedByDefault'] ?? false,
    clickSoundVolume: obj['clickSoundVolume'] ?? 0.3,
    filter:
      typeof v1Filter === 'object' && v1Filter !== null
        ? v1Filter
        : { mincutoff: 1.0, beta: 0.007, dcutoff: 1.0 },
    pinchThreshold: obj['pinchThreshold'] ?? 0.05,
    panicHotkey: obj['panicHotkey'] ?? 'Escape',
    // backgroundMode existed in v1 — preserve the user's setting; v2 introduces
    // a richer interaction (ghost overlay) but the toggle itself is the same.
    backgroundMode: obj['backgroundMode'] ?? false,
    // Other v2-new fields fall through to schema defaults
  };
  return SettingsV2.parse(merged);
}
