// HandControl — Intent contract (renderer -> main) + reverse-channel events (main -> renderer)
//
// This file is THE source of truth for the IPC boundary. The renderer imports the
// inferred TypeScript types only (`type Intent`, `type FsmStateEventT`, …). The main
// process imports the full zod schemas and validates every payload at the IPC handler.
//
// Any change to this file is a contract bump and MUST be paired with:
//   - update to docs/ARCHITECTURE.md §"Intent Boundary"
//   - new entry in docs/memory/DECISIONS.md
//   - schema-version bump in src/shared/settings.ts if persisted shape changes
//
// Privacy invariant (DEC-016 / MUST-S-04 / MUST-S-05):
//   - DICTATE_AUDIO_CHUNK ships PCM as opaque ArrayBuffer; main never echoes it back.
//   - DictateResultEvent NEVER contains transcript text — success boolean + error
//     category only. Including transcript text in the reverse channel would expose
//     dictation to a renderer-side compromise and is forbidden.

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Forward channel: renderer -> main (10 Intent types per PRD §7.3)
// ---------------------------------------------------------------------------

const Coord = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const MoveCursorIntent = z.object({
  type: z.literal('MOVE_CURSOR'),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const ClickIntent = z.object({
  type: z.literal('CLICK'),
  button: z.enum(['LEFT', 'RIGHT']),
});

export const DragStartIntent = z.object({
  type: z.literal('DRAG_START'),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const DragEndIntent = z.object({
  type: z.literal('DRAG_END'),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const ShortcutIntent = z.object({
  type: z.literal('SHORTCUT'),
  kind: z.enum(['alt+tab', 'alt+shift+tab', 'ctrl+tab', 'ctrl+c', 'ctrl+v']),
});

export const DictateStartIntent = z.object({
  type: z.literal('DICTATE_START'),
});

export const DictateAudioChunkIntent = z.object({
  type: z.literal('DICTATE_AUDIO_CHUNK'),
  pcm: z.instanceof(ArrayBuffer),
  sampleRate: z.literal(16000),
  channels: z.literal(1),
});

export const DictateStopIntent = z.object({
  type: z.literal('DICTATE_STOP'),
});

export const PauseToggleIntent = z.object({
  type: z.literal('PAUSE_TOGGLE'),
});

export const PanicExitIntent = z.object({
  type: z.literal('PANIC_EXIT'),
});

/**
 * Discriminated union of all 10 Intent shapes.
 *
 * Specified in PRD §7.3 (renderer -> main contract) with field-level constraints
 * locked in PRD §11.8 (IPCBridge zod schema). Every `ipcMain.handle` callback in
 * the main process MUST run `IntentSchema.parse(payload)` (or per-Intent schema)
 * before dispatching to the FSM reducer (DEC-017, MUST-S-04).
 *
 * Renderer is treated as untrusted: even though it is sandboxed
 * (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`), a
 * Chromium RCE could bypass that. Defense in depth: main refuses out-of-spec
 * Intents with `{ ok: false, reason: 'invalid_payload' }` and a logged warning.
 */
export const IntentSchema = z.discriminatedUnion('type', [
  MoveCursorIntent,
  ClickIntent,
  DragStartIntent,
  DragEndIntent,
  ShortcutIntent,
  DictateStartIntent,
  DictateAudioChunkIntent,
  DictateStopIntent,
  PauseToggleIntent,
  PanicExitIntent,
]);

export type Intent = z.infer<typeof IntentSchema>;
export type IntentType = Intent['type'];

// Per-Intent inferred types (useful for narrowing in handlers)
export type MoveCursorIntentT = z.infer<typeof MoveCursorIntent>;
export type ClickIntentT = z.infer<typeof ClickIntent>;
export type DragStartIntentT = z.infer<typeof DragStartIntent>;
export type DragEndIntentT = z.infer<typeof DragEndIntent>;
export type ShortcutIntentT = z.infer<typeof ShortcutIntent>;
export type DictateStartIntentT = z.infer<typeof DictateStartIntent>;
export type DictateAudioChunkIntentT = z.infer<typeof DictateAudioChunkIntent>;
export type DictateStopIntentT = z.infer<typeof DictateStopIntent>;
export type PauseToggleIntentT = z.infer<typeof PauseToggleIntent>;
export type PanicExitIntentT = z.infer<typeof PanicExitIntent>;

/** All 10 Intent type strings as a const tuple (for runtime enumeration). */
export const IntentTypeEnum = [
  'MOVE_CURSOR',
  'CLICK',
  'DRAG_START',
  'DRAG_END',
  'SHORTCUT',
  'DICTATE_START',
  'DICTATE_AUDIO_CHUNK',
  'DICTATE_STOP',
  'PAUSE_TOGGLE',
  'PANIC_EXIT',
] as const;

// ---------------------------------------------------------------------------
// Reverse channel: main -> renderer (4 event types per PRD §11.8)
// ---------------------------------------------------------------------------

/**
 * `fsm:state` — emitted by FSMReducer/IPCBridge on every authoritative
 * transition. Renderer's advisory FSM aligns to this; OverlayRenderer paints
 * the HUD label from the `state` field.
 */
export const FsmStateEvent = z.object({
  state: z.enum(['IDLE', 'CURSOR', 'CLICKING', 'DRAGGING', 'DICTATING', 'PAUSED']),
  previous: z.enum(['IDLE', 'CURSOR', 'CLICKING', 'DRAGGING', 'DICTATING', 'PAUSED']),
  reason: z.string(),
});

/**
 * `toast:show` — emitted by AppShell, STTService, Watchdog, ShortcutGuard for
 * user-facing notifications. `message` is human-readable and MUST NEVER
 * contain transcript content (MUST-S-05 / DEC-016).
 */
export const ToastShowEvent = z.object({
  level: z.enum(['info', 'warn', 'error']),
  message: z.string(),
  durationMs: z.number().int().positive().optional(),
});

/**
 * `dictate:result` — emitted by STTService after transcription completes.
 *
 * INVARIANT: NEVER includes transcript text. Privacy MUST-S-04 / MUST-S-05 /
 * DEC-016. The renderer learns only success/failure; the main process holds
 * the transcript briefly in memory, runs PasswordFieldGuard, pastes via
 * OSController, and immediately releases the buffer for GC.
 */
export const DictateResultEvent = z.object({
  success: z.boolean(),
  error: z.string().optional(),
});

/**
 * `settings:updated` — emitted by SettingsStore after any persisted change.
 * `settings` is the full Settings object (typed via Settings schema in
 * `src/shared/settings.ts`, populated in a separate task).
 */
export const SettingsUpdatedEvent = z.object({
  settings: z.unknown(),
});

export type FsmStateEventT = z.infer<typeof FsmStateEvent>;
export type ToastShowEventT = z.infer<typeof ToastShowEvent>;
export type DictateResultEventT = z.infer<typeof DictateResultEvent>;
export type SettingsUpdatedEventT = z.infer<typeof SettingsUpdatedEvent>;

// ---------------------------------------------------------------------------
// Handler response shape (main -> renderer ack on every Intent invoke)
// ---------------------------------------------------------------------------

/**
 * Standard ack returned by every IPCBridge handler. Per PRD §11.8.
 * `ok: false` is informational — renderer uses it to log dropped Intents in
 * dev mode but never to retry (cooldowns and mode invariants are authoritative).
 */
export const IntentAck = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    reason: z.enum([
      'invalid_payload',
      'cooldown',
      'mode_invariant',
      'paused',
      // Per `cursor-control-and-state-indicator.md` Step 12 (Blocco 4): the
      // FSMReducer rejects MOVE_CURSOR / DRAG_START / DRAG_END when the
      // ControlStateService reports MOUSE — the user is driving the cursor
      // physically, so HandControl yields. Reclaim is via the dedicated
      // gesture (Blocco 5).
      'mouse_control_active',
    ]),
  }),
]);

export type IntentAckT = z.infer<typeof IntentAck>;
