// HandControl — FSM state union, allowed transitions, and timing constants.
//
// Specified in PRD §7.1 (state names), §7.4 (cooldowns), §11.6 / §11.9 (hold
// thresholds in renderer advisory FSM and main authoritative FSM), and Research D
// (One-Euro filter + gesture FSM patterns).
//
// IMPORTANT: All times are milliseconds measured from `performance.now()` (renderer)
// or `Date.now()` (main). Frame counters are forbidden (DEC-008) — frame rate
// varies 18–35 fps under real load and frame-counter holds drift visibly.

export type FsmState =
  | 'IDLE'        // No hands tracked, or app starting up
  | 'CURSOR'      // Right hand visible, cursor following
  | 'CLICKING'    // Right thumb-index pinch held briefly (<300 ms)
  | 'DRAGGING'    // Right thumb-index pinch held (>=300 ms), mouse button down
  | 'DICTATING'   // Left fist held, capturing audio
  | 'PAUSED';     // User paused; tracking continues but no actuation

export const FSM_STATES = [
  'IDLE',
  'CURSOR',
  'CLICKING',
  'DRAGGING',
  'DICTATING',
  'PAUSED',
] as const;

/**
 * Allowed transitions per PRD §7.1.
 *
 * Notes:
 *  - PAUSED is reachable from any state via `PAUSE_TOGGLE` (FR-P-04). The map
 *    below lists the *direct successor* states — main FSM also accepts
 *    `* -> PAUSED` and `* -> IDLE` on safety paths (panic exit, hand-lost).
 *  - DICTATING is reachable from IDLE/CURSOR (left fist gesture). Transitioning
 *    out of DICTATING goes back to IDLE (transcription complete) or CURSOR
 *    (transcription complete and right hand still in frame).
 *  - CLICKING and DRAGGING return to CURSOR after the gesture completes; if the
 *    right hand leaves the frame, the FSM walks CURSOR -> IDLE on the 500 ms
 *    hand-lost grace timer (HOLD_THRESHOLDS_MS.HAND_LOST_GRACE).
 */
export const FSM_TRANSITIONS: Record<FsmState, FsmState[]> = {
  IDLE:      ['CURSOR', 'PAUSED', 'DICTATING'],
  CURSOR:    ['IDLE', 'CLICKING', 'DRAGGING', 'PAUSED', 'DICTATING'],
  CLICKING:  ['CURSOR', 'IDLE', 'PAUSED'],
  DRAGGING:  ['CURSOR', 'IDLE', 'PAUSED'],
  DICTATING: ['IDLE', 'CURSOR', 'PAUSED'],
  PAUSED:    ['IDLE'],
};

/** Returns true if `from -> to` is a permitted transition. */
export function canTransition(from: FsmState, to: FsmState): boolean {
  return FSM_TRANSITIONS[from].includes(to);
}

/**
 * Hold-time thresholds in milliseconds.
 *
 * Source: Research D synthesis + handsfree.js precedent + Project Gameface
 * defaults. Drives the renderer advisory FSM in IntentEmitter (PRD §11.6)
 * and is mirrored in the main authoritative FSM for defense in depth.
 */
export const HOLD_THRESHOLDS_MS = {
  /** Pinch must be held >=150 ms before CLICK fires (false-positive guard). */
  CLICK_PINCH: 150,
  /** Pinch held >=400 ms enters DRAG (distinguishes tap from press-and-drag). */
  DRAG_TRIGGER: 400,
  /** Both hands open held >=1500 ms toggles PAUSED (FR-P-04). */
  PAUSE_GESTURE: 1500,
  /**
   * Left fist closed >=600 ms triggers DICTATE_START (PTT acquire).
   * BUG-03 round 6 (2026-05-05 dogfood): bumped 250 → 600 ms after a
   * dogfood report of "went into dictation without me closing my fist".
   * MediaPipe occasionally classifies a relaxed hand pose as `fist` for
   * 1-2 frames; 250 ms (~7 frames at 30 fps) was too short to filter
   * those flickers. 600 ms requires a deliberate hold.
   */
  PTT_GESTURE: 600,
  /** Grace period before treating an absent hand as lost (tolerate dropouts). */
  HAND_LOST_GRACE: 500,
} as const;

/**
 * Cooldowns in milliseconds — main FSM is authoritative (PRD §7.4).
 *
 * The renderer IntentEmitter SHOULD also debounce at these values (defense in
 * depth) but the main FSM reducer is the source of truth: an Intent that
 * arrives during a cooldown is dropped with `{ ok: false, reason: 'cooldown' }`.
 */
export const COOLDOWNS_MS = {
  CLICK: 300,
  SHORTCUT: 500,
  DICTATE: 800,
  PAUSE: 1500,
} as const;

/**
 * Watchdog interval (modifier-stuck check). Per PRD §11.13 / DEC-007.
 * If `heldModifiers.size > 0 && now - lastActivity > 2000`, panicReleaseAll().
 */
export const WATCHDOG_INTERVAL_MS = 500;
export const WATCHDOG_HELD_THRESHOLD_MS = 2000;

/**
 * Active control source — which input device is currently driving the cursor.
 *
 * Per `cursor-control-and-state-indicator.md` (Blocco 1 / Blocco 4 — Mouse
 * Control auto-detect): when the user wiggles the physical mouse, HandControl
 * yields cursor control to the OS pointer (HAND → MOUSE) until the user
 * performs the `RECLAIM` gesture, which flips the source back to HAND.
 *
 * - `HAND`  — hand-tracking is driving cursor moves and clicks.
 * - `MOUSE` — physical mouse / trackpad is driving the cursor; tracking still
 *             runs (FSM stays in CURSOR/IDLE) but `MOVE_CURSOR` Intents are
 *             suppressed by ControlStateService.
 *
 * Orthogonal to `FsmState`: a (FsmState, ControlSource) tuple is the full
 * input-mode identity. PAUSED and DICTATING dominate when computing the
 * user-facing indicator (see `computeIndicatorState` below).
 */
export type ControlSource = 'HAND' | 'MOUSE';
export const CONTROL_SOURCES = ['HAND', 'MOUSE'] as const;

/**
 * Human-facing indicator state shown in the banner / mini overlay / tray
 * tooltip (Blocco 6). PAUSED and DICTATING dominate over the underlying
 * control source — when the user has paused, "Paused" is the only label that
 * matters; dictation is similarly an explicit user action, so DICTATING wins
 * over both Hand and Mouse.
 */
export type IndicatorState = 'Hand Control' | 'Mouse Control' | 'Paused' | 'Dictating';

/**
 * Compute the indicator state from the (FSM, ControlSource) tuple.
 *
 * Precedence (load-bearing — the renderer banner, mini overlay, and tray
 * tooltip ALL derive from this single function so the surfaces never diverge):
 *   1. PAUSED      → 'Paused'        (regardless of source)
 *   2. DICTATING   → 'Dictating'     (regardless of source)
 *   3. source MOUSE → 'Mouse Control'
 *   4. otherwise    → 'Hand Control'
 *
 * Pure function — no IO, no time. Trivially testable.
 */
export function computeIndicatorState(fsm: FsmState, source: ControlSource): IndicatorState {
  if (fsm === 'PAUSED') return 'Paused';
  if (fsm === 'DICTATING') return 'Dictating';
  if (source === 'MOUSE') return 'Mouse Control';
  return 'Hand Control';
}
