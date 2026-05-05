// HandControl — v2 Action / GestureBinding / BindingProfile contract (TASK #v2.1).
//
// PURE shared module. No imports of `electron`, `nut-js`, `smart-whisper`, `fs`,
// `child_process`, MediaPipe, or any DOM/Node IO. Imports zod (runtime schemas)
// and `./gestures` (GestureLabel union for documentation only — the zod schema
// uses `z.string()` for the `gesture` field so future custom/ML-trained labels
// don't require a contract bump).
//
// This file is the SINGLE source of truth for the v2 binding shape. The renderer
// imports the inferred TypeScript types AND the schemas (BindingDispatcher
// validates user-edited bindings before dispatch). The main process imports the
// schemas (ActionExecutor + JSON-import paths run `safeParse` at every trust
// boundary, MUST-S-04).
//
// 9 ActionDescriptor kinds in MVP (Fase 1, DEC-025):
//   click, shortcut, launch_app, open_url, type_text, macro,
//   pause_toggle, ptt, system
// Deferred to Fase 2: arbitrary script execution, ML-trained gesture labels,
// foreground-window auto-detection of profiles (DEC-026).

import { z } from 'zod';
// `GestureLabel` import kept type-only — used only in JSDoc / for callers who
// want the canonical union; the zod schema validates `gesture` as a generic
// non-empty string so that swipes / future ML-trained labels (e.g. swipe_right,
// swipe_left, swipe_up referenced by the default profile) don't require
// extending the FROZEN GestureLabel union from gestures.ts.
import type { GestureLabel } from './gestures';

// ---------------------------------------------------------------------------
// ActionDescriptor — discriminated union of 9 action kinds.
//
// Recursion: `macro.steps[*].action` is itself an ActionDescriptor (so a macro
// can contain a macro). Zod requires `z.lazy()` for recursion, which in turn
// requires an explicit `z.ZodType<T>` type annotation on the schema. We
// therefore declare the TypeScript type FIRST (so the recursion has a name),
// then attach the schema with a matching annotation.
// ---------------------------------------------------------------------------

// `args?: string[] | undefined` (rather than just `args?: string[]`) is
// required because the project sets `exactOptionalPropertyTypes: true` —
// zod's inferred output type for `.optional()` is `T | undefined`, and the
// declared TS type must match.
export type ActionDescriptor =
  | { kind: 'click'; button: 'LEFT' | 'RIGHT' | 'MIDDLE' }
  | { kind: 'shortcut'; keys: string[] }
  | { kind: 'launch_app'; path: string; args?: string[] | undefined }
  | { kind: 'open_url'; url: string }
  | { kind: 'type_text'; text: string }
  | {
      kind: 'macro';
      steps: Array<{ action: ActionDescriptor; delayMs?: number | undefined }>;
    }
  | { kind: 'pause_toggle' }
  | { kind: 'ptt' }
  | {
      kind: 'system';
      cmd: 'vol_up' | 'vol_down' | 'mute' | 'media_play_pause' | 'brightness_up' | 'brightness_down';
    };

export const ActionDescriptor: z.ZodType<ActionDescriptor> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('click'),
      button: z.enum(['LEFT', 'RIGHT', 'MIDDLE']),
    }),
    z.object({
      kind: z.literal('shortcut'),
      // 1..6 keys, each non-empty. We deliberately do NOT regex-validate the
      // key tokens here — the OSController-side chord dispatcher is the
      // authoritative validator (it has the exhaustive nut-js Key map). The
      // schema's job is to reject obviously-malformed shapes (empty array,
      // 100-key chord, non-string entries).
      keys: z.array(z.string().min(1)).min(1).max(6),
    }),
    z.object({
      kind: z.literal('launch_app'),
      path: z.string().min(1),
      args: z.array(z.string()).optional(),
    }),
    z.object({
      kind: z.literal('open_url'),
      url: z.string().url(),
    }),
    z.object({
      kind: z.literal('type_text'),
      text: z.string().max(2000),
    }),
    z.object({
      kind: z.literal('macro'),
      steps: z
        .array(
          z.object({
            action: ActionDescriptor,
            delayMs: z.number().int().min(0).max(5000).optional(),
          }),
        )
        .min(1)
        .max(20),
    }),
    z.object({ kind: z.literal('pause_toggle') }),
    z.object({ kind: z.literal('ptt') }),
    z.object({
      kind: z.literal('system'),
      cmd: z.enum([
        'vol_up',
        'vol_down',
        'mute',
        'media_play_pause',
        'brightness_up',
        'brightness_down',
      ]),
    }),
  ]),
);

/** Legacy alias kept for callers that prefer the explicit `*Schema` suffix. */
export const ActionDescriptorSchema = ActionDescriptor;

// ---------------------------------------------------------------------------
// GestureBinding — one row in a profile.
//
// `gesture` is `z.string()` for forward-compat with future ML-trained labels
// (DEC-025 Fase 2) and intermediate composite labels like `swipe_right` /
// `swipe_left` / `swipe_up` that the default profile already references. The
// canonical FROZEN union of supported labels lives at
// `@shared/gestures`#GestureLabel.
//
// `id` accepts any non-empty string (UUID v4 OR the human-readable slug used
// by the default profile, e.g. `'b-001-pinch-ti-left'`). We validate
// non-emptiness here; uniqueness within a profile is checked at the profile
// level.
// ---------------------------------------------------------------------------

export const GestureBinding = z.object({
  id: z.string().min(1),
  /** GestureLabel string — see `@shared/gestures`#GestureLabel for the canonical union. */
  gesture: z.string().min(1),
  hand: z.enum(['L', 'R', 'Either']),
  /** Optional second-hand modifier — both hands must show their gesture concurrently. */
  composite: z
    .object({
      with: z.string().min(1),
      hand: z.enum(['L', 'R', 'Either']),
    })
    .optional(),
  action: ActionDescriptor,
  enabled: z.boolean().default(true),
  /** Set by the UI after the user acknowledges a high-risk shortcut (e.g. Win+L). */
  highRiskAcknowledged: z.boolean().optional(),
});
export type GestureBinding = z.infer<typeof GestureBinding>;
export const GestureBindingSchema = GestureBinding;

// ---------------------------------------------------------------------------
// BindingProfile — named bag of bindings the user can switch between via Tray.
// MVP: manual switching only (no foreground-window auto-detect, DEC-026).
// ---------------------------------------------------------------------------

export const BindingProfile = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(60),
  bindings: z.array(GestureBinding).max(60),
  createdAt: z.string(), // ISO 8601 UTC
});
export type BindingProfile = z.infer<typeof BindingProfile>;
export const BindingProfileSchema = BindingProfile;

// ---------------------------------------------------------------------------
// High-risk shortcuts — the binding UI MUST require an explicit user
// acknowledgement (`highRiskAcknowledged: true`) before saving any binding
// whose action is a `shortcut` matching one of these chords. Lock screen,
// app-kill, and task manager are the obvious footguns; we don't BLOCK them
// (some users genuinely want a "lock screen on triple-fist" binding) but we
// do force a confirm dialog before the binding lands on disk.
//
// Comparison is case-insensitive but order-sensitive (chord order matters for
// some shells). The lookup is O(N) but N=6 and called once per save — fine.
// ---------------------------------------------------------------------------

export const HIGH_RISK_SHORTCUTS: ReadonlyArray<readonly string[]> = [
  ['Win', 'L'],
  ['Alt', 'F4'],
  ['Ctrl', 'Alt', 'Delete'],
  ['Win', 'D'],
  ['Win', 'R'],
  ['Ctrl', 'Shift', 'Esc'], // task manager
] as const;

export function isHighRiskShortcut(keys: readonly string[]): boolean {
  return HIGH_RISK_SHORTCUTS.some(
    (combo) =>
      combo.length === keys.length &&
      combo.every((k, i) => {
        const candidate = keys[i];
        return typeof candidate === 'string' && k.toLowerCase() === candidate.toLowerCase();
      }),
  );
}

// ---------------------------------------------------------------------------
// Default per-action cursor-feedback colors (Feature 3-bis, DEC-024).
// Centralized here so SettingsV2 can default to them without circular import.
// ---------------------------------------------------------------------------

export const DEFAULT_CURSOR_FEEDBACK_COLORS = {
  LEFT: '#00E5FF', // cyan — left click
  RIGHT: '#FF2EC4', // magenta — right click
  DRAG: '#FFB020', // amber — drag in progress
  COPY: '#3CFF8E', // green — Ctrl+C
  PASTE: '#B85CFF', // purple — Ctrl+V
} as const;

export type CursorFeedbackColors = {
  -readonly [K in keyof typeof DEFAULT_CURSOR_FEEDBACK_COLORS]: string;
};

// ---------------------------------------------------------------------------
// Default binding profile = the v0.1.0 hardcoded mapping reified.
//
// Reproduces the v1 IntentEmitter switch verbatim so a fresh install of
// v0.2.0 behaves identically to v0.1.0. The BindingDispatcher refactor in
// AREA v2-7 will read THIS profile instead of the hardcoded switch — same
// behavior, new pluggable mechanism.
//
// Notes:
//  - `pause_toggle` (both-open held 1.5s) and `panic` (Escape global accel)
//    are SAFETY paths and NOT user-rebindable. They are handled directly by
//    FSMReducer / ShortcutGuard and intentionally absent from this list.
//  - swipe_right / swipe_left / swipe_up are referenced as gesture strings
//    even though the GestureClassifier doesn't currently emit them — the
//    swipe detectors land in AREA v2-7 alongside BindingDispatcher. Until
//    then, those bindings are "dormant" (the matching gesture is never seen
//    by the dispatcher).
// ---------------------------------------------------------------------------

export const DEFAULT_BINDING_PROFILE_ID = '00000000-0000-0000-0000-000000000001';

/**
 * createdAt is fixed (not `new Date().toISOString()`) so the default profile
 * is deterministic across machines/installs — handy for tests and for
 * reasoning about "is this the untouched factory profile?" checks.
 */
const DEFAULT_PROFILE_CREATED_AT = '2026-05-04T00:00:00.000Z';

export function makeDefaultBindingProfile(): BindingProfile {
  const profile = {
    id: DEFAULT_BINDING_PROFILE_ID,
    name: 'Default',
    createdAt: DEFAULT_PROFILE_CREATED_AT,
    bindings: [
      {
        id: 'b-001-pinch-ti-left',
        gesture: 'pinch_thumb_index' satisfies GestureLabel,
        hand: 'R' as const,
        action: { kind: 'click' as const, button: 'LEFT' as const },
        enabled: true,
      },
      {
        id: 'b-002-pinch-tm-right',
        gesture: 'pinch_thumb_middle' satisfies GestureLabel,
        hand: 'R' as const,
        action: { kind: 'click' as const, button: 'RIGHT' as const },
        enabled: true,
      },
      {
        id: 'b-003-fist-ptt',
        gesture: 'fist' satisfies GestureLabel,
        hand: 'L' as const,
        action: { kind: 'ptt' as const },
        enabled: true,
      },
      {
        id: 'b-004-scissors-copy',
        gesture: 'scissors_close' satisfies GestureLabel,
        hand: 'R' as const,
        action: { kind: 'shortcut' as const, keys: ['Ctrl', 'c'] },
        enabled: true,
      },
      {
        id: 'b-005-flick-paste',
        gesture: 'palm_flick_down' satisfies GestureLabel,
        hand: 'R' as const,
        action: { kind: 'shortcut' as const, keys: ['Ctrl', 'v'] },
        enabled: true,
      },
      {
        id: 'b-006-swipe-r-tab',
        gesture: 'swipe_right',
        hand: 'L' as const,
        action: { kind: 'shortcut' as const, keys: ['Alt', 'Tab'] },
        enabled: true,
      },
      {
        id: 'b-007-swipe-l-tab',
        gesture: 'swipe_left',
        hand: 'L' as const,
        action: { kind: 'shortcut' as const, keys: ['Alt', 'Shift', 'Tab'] },
        enabled: true,
      },
      {
        id: 'b-008-swipe-up-tab',
        gesture: 'swipe_up',
        hand: 'L' as const,
        action: { kind: 'shortcut' as const, keys: ['Ctrl', 'Tab'] },
        enabled: true,
      },
    ],
  };
  // Round-trip through the schema so the returned object has all default
  // fields filled in (defensive — parse adds `enabled: true` if missing).
  return BindingProfile.parse(profile);
}

/** Convenience: array form for callers that want SettingsV2.bindingProfiles directly. */
export function makeDefaultBindingProfiles(): BindingProfile[] {
  return [makeDefaultBindingProfile()];
}
