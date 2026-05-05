// HandControl — DoublePinchReclaimDetector (PRD §11.6 v2 — Blocco 5).
//
// Pure detector for the "reclaim" gesture that exits the MOUSE control source
// and returns control to HAND. The user must:
//   1. Pinch (thumb+index) on BOTH hands within `syncToleranceMs` of each
//      other (so both are pinching simultaneously, not in sequence).
//   2. Release BOTH hands (neither at pinch_thumb_index).
//   3. Re-pinch on BOTH hands again, with the WHOLE sequence completing
//      within `windowMs` of the first simultaneous pinch.
//
// The detector is intentionally pure — no DOM, no IO, no network, no
// `Date.now()` — it advances state purely from the per-frame inputs
// (`hands`, `tMs`). The caller (IntentEmitter) is responsible for time
// sourcing (typically `performance.now()`).
//
// Time model: every transition reads `tMs` from the caller (DEC-008). State
// changes record `lastTransitionAt`; if no transition occurs within
// `resetAfterMs`, the detector reverts to idle so a half-completed sequence
// never strands the FSM.

import type { ClassifiedHand } from '@shared/gestures';

export interface DoublePinchReclaimDetectorOpts {
  /** Total window (from first simultaneous pinch to second) in ms. Default 900. */
  windowMs?: number;
  /** How close in time both hands must START pinching to count as "simultaneous". Default 180. */
  syncToleranceMs?: number;
  /** Auto-reset to idle if no transition occurs within this window. Default 1500. */
  resetAfterMs?: number;
}

type DetectorState =
  | { kind: 'idle' }
  /** Both hands pinch_thumb_index, started within syncToleranceMs of each other.
   *  `startedAt` = max(leftPinchStartedAt, rightPinchStartedAt) — the moment
   *  both were confirmed pinching together. */
  | { kind: 'first-pinch-both'; startedAt: number }
  /** Both hands released after the first simultaneous pinch. `startedAt`
   *  reused as the release timestamp for telemetry/debugging — the windowMs
   *  budget is measured from the ORIGINAL first-pinch entry (we keep that in
   *  `firstPinchAt` separately). */
  | { kind: 'first-released'; startedAt: number; firstPinchAt: number };

export class DoublePinchReclaimDetector {
  private state: DetectorState = { kind: 'idle' };

  /** Per-hand "pinch began at" timestamps. Set on rising edge (first frame
   *  the hand is at pinch_thumb_index after being released or absent), cleared
   *  when the hand releases or disappears. */
  private leftPinchStartedAt: number | null = null;
  private rightPinchStartedAt: number | null = null;

  /** Wall-time of the most recent state transition. Used by the resetAfterMs
   *  watchdog so half-completed sequences don't strand the FSM. */
  private lastTransitionAt: number | null = null;

  /** After firing, the user is most likely STILL holding both pinches for
   *  several frames. We must NOT immediately re-enter `first-pinch-both` on
   *  the next frame, because that would let a single double-pinch produce
   *  multiple fires (the still-held second pinch becomes the "first pinch"
   *  of a new cycle). We require BOTH hands to release at least once after
   *  a fire before re-arming. */
  private blockUntilBothReleased = false;

  private readonly windowMs: number;
  private readonly syncToleranceMs: number;
  private readonly resetAfterMs: number;

  constructor(opts: DoublePinchReclaimDetectorOpts = {}) {
    // BUGFIX (v0.2.0 lag-when-minimized): defaults loosened from 600/100/800
    // to 900/180/1500. Rationale: even after the canvas-pipeline fix raises
    // background FPS back to ~30, the wall-clock between the user's two
    // finger-pinches is human-paced (typically 400–700 ms total) and the
    // sync-tolerance has to absorb the inevitable per-hand classifier
    // jitter (one hand can register pinch a frame or two before the other
    // even when the user moves both fingers simultaneously). A 100 ms
    // tolerance at 30 FPS leaves only 3 frames of slack which is too
    // tight for natural use; 180 ms gives ~5–6 frames. The 1500 ms reset
    // window prevents stranding when the user pauses mid-sequence.
    this.windowMs = opts.windowMs ?? 900;
    this.syncToleranceMs = opts.syncToleranceMs ?? 180;
    this.resetAfterMs = opts.resetAfterMs ?? 1500;
  }

  /**
   * Process a single frame. Returns `true` exactly once when the reclaim
   * gesture completes; the detector resets internally so the next frame
   * starts fresh in `idle`.
   */
  process(hands: ReadonlyArray<ClassifiedHand>, tMs: number): boolean {
    const left = hands.find((h) => h.hand === 'Left');
    const right = hands.find((h) => h.hand === 'Right');

    const leftPinch = !!(left && left.label === 'pinch_thumb_index');
    const rightPinch = !!(right && right.label === 'pinch_thumb_index');

    // ---- Per-hand pinch-edge tracking -----------------------------------
    // Rising edge: the hand transitions FROM not-pinching (or absent) TO
    // pinch_thumb_index. Falling edge: anything else clears the timer.
    if (leftPinch) {
      if (this.leftPinchStartedAt === null) this.leftPinchStartedAt = tMs;
    } else {
      this.leftPinchStartedAt = null;
    }
    if (rightPinch) {
      if (this.rightPinchStartedAt === null) this.rightPinchStartedAt = tMs;
    } else {
      this.rightPinchStartedAt = null;
    }

    // ---- Post-fire release latch ---------------------------------------
    // Clear the block once both hands have released after a fire. Until
    // then, no state-machine transitions are evaluated.
    if (this.blockUntilBothReleased) {
      if (!leftPinch && !rightPinch) {
        this.blockUntilBothReleased = false;
      } else {
        return false;
      }
    }

    // ---- Watchdog: auto-reset stranded states ---------------------------
    // If we've been in a non-idle state for longer than `resetAfterMs` with
    // no progress, return to idle. This prevents the user's half-completed
    // gesture from blocking a fresh attempt indefinitely.
    if (this.state.kind !== 'idle'
        && this.lastTransitionAt !== null
        && tMs - this.lastTransitionAt > this.resetAfterMs) {
      this.resetState(tMs);
    }

    // ---- State machine --------------------------------------------------
    switch (this.state.kind) {
      case 'idle': {
        // Need both hands pinching, with start times within syncToleranceMs.
        if (leftPinch && rightPinch
            && this.leftPinchStartedAt !== null
            && this.rightPinchStartedAt !== null) {
          const offset = Math.abs(this.leftPinchStartedAt - this.rightPinchStartedAt);
          if (offset <= this.syncToleranceMs) {
            const startedAt = Math.max(this.leftPinchStartedAt, this.rightPinchStartedAt);
            this.state = { kind: 'first-pinch-both', startedAt };
            this.lastTransitionAt = tMs;
          }
        }
        break;
      }

      case 'first-pinch-both': {
        // Wait for BOTH hands to release. Either-still-pinching keeps us here.
        if (!leftPinch && !rightPinch) {
          this.state = {
            kind: 'first-released',
            startedAt: tMs,
            firstPinchAt: this.state.startedAt,
          };
          this.lastTransitionAt = tMs;
        }
        break;
      }

      case 'first-released': {
        // Wait for both hands to re-pinch within windowMs of the FIRST pinch.
        // If we've already exceeded the window, reset to idle — the user can
        // start a brand-new attempt.
        if (tMs - this.state.firstPinchAt > this.windowMs) {
          this.resetState(tMs);
          break;
        }
        if (leftPinch && rightPinch
            && this.leftPinchStartedAt !== null
            && this.rightPinchStartedAt !== null) {
          const offset = Math.abs(this.leftPinchStartedAt - this.rightPinchStartedAt);
          if (offset <= this.syncToleranceMs) {
            // Fire — reset internal state and arm the post-fire latch so the
            // currently-held pinches don't immediately seed a new cycle.
            this.resetState(tMs);
            this.blockUntilBothReleased = true;
            return true;
          }
        }
        break;
      }
    }

    return false;
  }

  /** Public reset — clears all internal state. */
  reset(): void {
    this.state = { kind: 'idle' };
    this.leftPinchStartedAt = null;
    this.rightPinchStartedAt = null;
    this.lastTransitionAt = null;
    this.blockUntilBothReleased = false;
  }

  /** Internal reset — used after firing or watchdog timeout. We keep
   *  `lastTransitionAt` aligned to the current frame so a brand-new attempt
   *  starts with a fresh watchdog budget. */
  private resetState(tMs: number): void {
    this.state = { kind: 'idle' };
    this.leftPinchStartedAt = null;
    this.rightPinchStartedAt = null;
    this.lastTransitionAt = tMs;
  }

  /** Test-only: peek the current state kind. */
  _getStateKind(): DetectorState['kind'] {
    return this.state.kind;
  }
}
