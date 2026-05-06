// HandControl — BindingDispatcher (TASK #v2.61, AREA v2-7).
//
// Renderer-side advisory dispatch layer. Runs ALONGSIDE the existing
// IntentEmitter (not a replacement) and adds an ActionDescriptor side-path:
// every frame, after gesture classification, look up the active profile's
// bindings and route matching gestures to `executeAction` (an RPC into the
// main process's ActionExecutor).
//
// AUTHORITY MODEL:
//   - IntentEmitter still owns SAFETY-critical FSM transitions (PTT,
//     PAUSE_TOGGLE, MOVE_CURSOR, DRAG_*, CLICK). These flow through the
//     classic Intent path and the main FSMReducer is authoritative.
//   - BindingDispatcher owns USER-REBINDABLE actions (launch_app, open_url,
//     type_text, macro, system, arbitrary shortcut chords). These flow
//     through the new `executeAction` RPC and ActionExecutor handles them.
//
// FASE 1 LIMITATION (default-profile dedup):
//   The default profile reproduces every IntentEmitter mapping (so a hand-
//   edit of settings JSON never breaks the v1 experience). That means a
//   default-profile binding for `pinch_thumb_index R → click LEFT` would
//   FIRE TWICE — once via IntentEmitter's hardcoded click path, once via
//   BindingDispatcher's rebindable click path. To avoid the double-click,
//   BindingDispatcher SKIPS any binding whose action is `{kind:'click'}`
//   when the gesture/hand matches IntentEmitter's hardcoded click path
//   (pinch_thumb_index R, pinch_thumb_middle R). If the user rebinds those
//   gestures in v2-8 to a non-click action, both will fire (the FSM still
//   wires the click via the gesture, AND the BindingDispatcher fires the
//   new action) — documented in CODE_MAP. The v2-8 editor surfaces a
//   warning when a user creates a conflicting binding.
//
// PRIVACY:
//   - We NEVER log the action payload contents (path, args, url, text).
//     The ONLY external call is `deps.executeAction(action)` (which goes
//     through the preload bridge and main zod-validates). No console.log
//     of action contents anywhere in this module.

import type { ClassifiedHand, GestureLabel, Hand } from '@shared/gestures';
import type {
  ActionDescriptor,
  BindingProfile,
  GestureBinding,
} from '@shared/bindings';

export interface BindingDispatcherDeps {
  /**
   * RPC bridge: fires the action through main. Resolves to
   * `{ok, error?}`; on `ok:false` we log the error code (NOT payload).
   */
  executeAction: (action: ActionDescriptor) => Promise<{ ok: boolean; error?: string }>;
  /**
   * Per-binding cooldown in milliseconds. Keyed by `binding.id`. Default 350.
   * The ms-resolution check is `tMs - lastFire[id] < cooldownMs`, so a
   * value of 0 disables cooldown entirely (every rising-edge fires).
   */
  cooldownMs?: number;
}

const DEFAULT_COOLDOWN_MS = 350;

/**
 * Gesture/hand pairs that the renderer-side IntentEmitter ALREADY converts
 * into a CLICK Intent via the FSM-driven click path. BindingDispatcher
 * suppresses duplicate `click` actions for these.
 *
 * BUG-04 follow-up: aggiunte le coppie Left. Senza queste, un binding del
 * profilo default `pinch_thumb_index Left → click LEFT` faceva fire click
 * sul RISING EDGE (al primo contatto pollice-indice), bypassando il
 * release-fire + debounce di handleLeftClick — sintomo "il click avviene
 * al primo contatto" che persisteva nonostante i fix sull'IntentEmitter.
 * IntentEmitter resta l'autorità unica per i click pinch su ENTRAMBE le mani.
 */
const INTENT_EMITTER_CLICK_PAIRS: ReadonlyArray<{ gesture: GestureLabel; hand: Hand }> = [
  { gesture: 'pinch_thumb_index', hand: 'Right' },
  { gesture: 'pinch_thumb_middle', hand: 'Right' },
  { gesture: 'pinch_thumb_index', hand: 'Left' },
  { gesture: 'pinch_thumb_middle', hand: 'Left' },
];

/**
 * Map a binding's `'L' | 'R' | 'Either'` to the `Hand` short-name. Returns
 * `null` for `Either` (caller treats as "either matches").
 */
function bindingHandTo(short: 'L' | 'R' | 'Either'): Hand | null {
  if (short === 'L') return 'Left';
  if (short === 'R') return 'Right';
  return null;
}

/**
 * Does a binding's hand spec match the actual hand of the classified gesture?
 * `Either` matches both.
 */
function handMatches(spec: 'L' | 'R' | 'Either', actual: Hand): boolean {
  const target = bindingHandTo(spec);
  return target === null ? true : target === actual;
}

/**
 * Find any classified hand whose label === gesture and whose hand satisfies
 * the spec. Returns undefined if no hand matches.
 */
function findHandFor(
  hands: ReadonlyArray<ClassifiedHand>,
  gesture: string,
  handSpec: 'L' | 'R' | 'Either',
): ClassifiedHand | undefined {
  return hands.find((h) => h.label === gesture && handMatches(handSpec, h.hand));
}

export class BindingDispatcher {
  private profile: BindingProfile | null = null;
  private readonly cooldownMs: number;

  /** Last-fire timestamp per binding id (used for the ms-cooldown check). */
  private lastFire: Map<string, number> = new Map();

  /** Per-hand last classified label, for rising-edge detection. */
  private lastLabel: { Left: string | null; Right: string | null } = {
    Left: null,
    Right: null,
  };

  /**
   * BUG-02 / Policy A — current ControlSource as last reported by the main
   * process via the IPC `control-source:changed` event. AppRoot pushes the
   * value here through `setControlSource`. When 'MOUSE', `process(...)`
   * skips dispatch entirely (defense-in-depth: the main ActionExecutor and
   * FSMReducer also gate on ControlSource — this avoids the IPC roundtrip).
   */
  private currentSource: 'HAND' | 'MOUSE' = 'HAND';

  constructor(private readonly deps: BindingDispatcherDeps) {
    this.cooldownMs = deps.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  }

  /**
   * Update the renderer-side cache of the active ControlSource. Idempotent.
   * AppRoot calls this on every `control-source:changed` event from main.
   */
  setControlSource(source: 'HAND' | 'MOUSE'): void {
    this.currentSource = source;
  }

  /**
   * Update the active profile. Resets cooldown table + edge state so that
   * a profile swap can't carry stale "already fired this gesture" memory
   * across into the new mapping. Pass `null` to disable dispatch (no
   * bindings fire until `setProfile` is called again with a profile).
   */
  setProfile(profile: BindingProfile | null): void {
    this.profile = profile;
    this.lastFire.clear();
    this.lastLabel.Left = null;
    this.lastLabel.Right = null;
  }

  getProfile(): BindingProfile | null {
    return this.profile;
  }

  /**
   * Forget all in-flight state (cooldowns, rising-edge memory). Profile
   * stays attached. Used by tests + by AppRoot on a renderer reload.
   */
  reset(): void {
    this.lastFire.clear();
    this.lastLabel.Left = null;
    this.lastLabel.Right = null;
  }

  /**
   * Process one frame of classified hands. Called by AppRoot AFTER
   * `IntentEmitter.process()` so the IntentEmitter wins for any gesture/hand
   * pair that's also present in IntentEmitter's hardcoded path.
   *
   * Composite gesture matching: a binding with `composite: { with, hand }`
   * fires only when BOTH gestures are simultaneously active in the SAME
   * FRAME. We do not impose a within-window timing rule on top of
   * "simultaneously visible" — a frame is the unit of simultaneity.
   *
   * Pulse vs hold: every binding fires on RISING EDGE of the per-hand
   * gesture (`lastLabel[hand] !== gesture && currentFrame[hand].label ===
   * gesture`). The cooldown table prevents repeats inside the cooldown
   * window if the user releases and re-holds quickly.
   */
  process(hands: ReadonlyArray<ClassifiedHand>, tMs: number): void {
    const profile = this.profile;
    if (!profile) {
      this.advanceLastLabel(hands);
      return;
    }
    // BUG-02 / Policy A: when ControlSource is MOUSE no binding fires.
    // We still advance `lastLabel` so the rising-edge state machine doesn't
    // accumulate phantom held gestures across the MOUSE→HAND boundary —
    // when the user reclaims via double-pinch, the next frame is treated
    // as if labels had been continuously updated.
    if (this.currentSource === 'MOUSE') {
      this.advanceLastLabel(hands);
      return;
    }

    // Compute current per-hand labels (or null if not visible this frame).
    const leftHand = hands.find((h) => h.hand === 'Left');
    const rightHand = hands.find((h) => h.hand === 'Right');
    const currentLeft = leftHand?.label ?? null;
    const currentRight = rightHand?.label ?? null;

    for (const binding of profile.bindings) {
      if (binding.enabled === false) continue;

      // Resolve the primary hand that satisfies the binding.
      const primary = findHandFor(hands, binding.gesture, binding.hand);
      if (!primary) continue;

      // Rising-edge check: this frame's label for `primary.hand` must differ
      // from last frame's label, AND must equal the binding gesture.
      const prevLabel = this.lastLabel[primary.hand];
      if (prevLabel === binding.gesture) continue;

      // Composite check (if any): the partner gesture must ALSO be present
      // on the named hand THIS frame.
      if (binding.composite) {
        const partner = findHandFor(hands, binding.composite.with, binding.composite.hand);
        if (!partner) continue;
        // Defensive: composite must be on a DIFFERENT hand from the primary
        // (a single hand can't show two distinct labels at the same frame).
        if (partner.hand === primary.hand) continue;
      }

      // Default-profile click-dedup: skip click bindings on the gestures
      // IntentEmitter ALREADY drives.
      if (this.shouldSkipForDedup(binding, primary.hand)) continue;

      // Cooldown.
      const last = this.lastFire.get(binding.id);
      if (last !== undefined && tMs - last < this.cooldownMs) continue;

      // FIRE. Non-blocking — capture the failure for diagnostics but never
      // await in the inner loop (we want sub-millisecond per-binding work).
      this.lastFire.set(binding.id, tMs);
      void this.dispatch(binding);
    }

    // Update edge state for next frame. We update ALL hands' last-seen
    // labels at the end so multiple bindings on the same hand-frame all
    // see the same `prevLabel` value.
    this.lastLabel.Left = currentLeft;
    this.lastLabel.Right = currentRight;
  }

  /**
   * If no profile is attached, we still need to advance the rising-edge
   * memory so that when a profile IS attached later we don't fire on a
   * gesture the user has been holding the entire time.
   */
  private advanceLastLabel(hands: ReadonlyArray<ClassifiedHand>): void {
    const leftHand = hands.find((h) => h.hand === 'Left');
    const rightHand = hands.find((h) => h.hand === 'Right');
    this.lastLabel.Left = leftHand?.label ?? null;
    this.lastLabel.Right = rightHand?.label ?? null;
  }

  /**
   * Default-profile dedup gate. Returns true when the binding is a `click`
   * action on a gesture/hand pair already handled by IntentEmitter. See the
   * file header for context on why this exists.
   */
  private shouldSkipForDedup(binding: GestureBinding, actualHand: Hand): boolean {
    if (binding.action.kind !== 'click') return false;
    return INTENT_EMITTER_CLICK_PAIRS.some(
      (pair) => pair.gesture === binding.gesture && pair.hand === actualHand,
    );
  }

  /**
   * Fire the binding's action through the RPC bridge. Errors are swallowed
   * (advisory dispatch — the main process is authoritative and surfaces its
   * own toast on failure). We log only `error` codes — never the action
   * payload content (privacy invariant in the file header).
   */
  private async dispatch(binding: GestureBinding): Promise<void> {
    try {
      const result = await this.deps.executeAction(binding.action);
      if (!result.ok) {
        // eslint-disable-next-line no-console
        console.warn(
          `[BindingDispatcher] action rejected: id=${binding.id} kind=${binding.action.kind} error=${result.error ?? 'unknown'}`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      // eslint-disable-next-line no-console
      console.warn(`[BindingDispatcher] dispatch error: ${msg}`);
    }
  }

  // ---- test hooks --------------------------------------------------------

  /** Test-only: read the cooldown ms value (constructor-baked). */
  __testCooldownMs(): number {
    return this.cooldownMs;
  }

  /** Test-only: peek at the lastFire map size. */
  __testLastFireCount(): number {
    return this.lastFire.size;
  }
}
