// HandControl — shared gesture types (TASK #v2.1).
//
// Pure type module. No imports of `electron`, `nut-js`, `smart-whisper`, `fs`,
// `child_process`, MediaPipe runtime, or any DOM globals. Used by:
//   - `src/renderer/tracking/GestureClassifier.ts` (re-exports these symbols
//     so the v1 import path still resolves)
//   - `src/renderer/intents/IntentEmitter.ts` (consumes ClassifiedHand)
//   - `src/main/...` v2 modules (BindingDispatcher, ActionExecutor — AREA v2-7)
//     that need to discriminate gestures without pulling renderer-only code.
//
// The GestureLabel union is FROZEN at v2.1 — any new label is a contract bump
// (DEC-026, TASK #v2.2 AC #4: identical to the v1 union via TS Equals<A,B>).
// Bindings can reference future labels by string (BindingProfile uses
// `gesture: z.string()`) without touching this union.

export type Hand = 'Left' | 'Right';

export type GestureLabel =
  | 'idle'
  | 'pinch_thumb_index'
  | 'pinch_thumb_middle'
  | 'fist'
  | 'open_palm'
  | 'thumbs_up'
  | 'scissors_close'
  | 'palm_flick_down';

/** All 8 GestureLabel values as a const tuple — for runtime enumeration. */
export const GESTURE_LABELS = [
  'idle',
  'pinch_thumb_index',
  'pinch_thumb_middle',
  'fist',
  'open_palm',
  'thumbs_up',
  'scissors_close',
  'palm_flick_down',
] as const satisfies readonly GestureLabel[];

export interface Point2 {
  x: number;
  y: number;
}

export interface ClassifiedHand {
  hand: Hand;
  label: GestureLabel;
  confidence: number;
  /** INDEX_FINGER_TIP in normalized [0,1] space. */
  fingertip: Point2;
  /** Average of wrist + 4 finger MCPs. */
  palmCenter: Point2;
  /** Optional per-axis velocity (normalized units / sec) — only when prior supplied. */
  velocity?: Point2;
  /** Frame timestamp (ms, performance.now-style) for downstream velocity math. */
  timestamp: number;
}
