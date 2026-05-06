// HandControl — GestureClassifier (PRD §11.3, TASK #19).
//
// Pure module. NO side effects, NO IO, NO `Date.now()`, NO `electron` / `fs`
// imports. Takes a single `HandLandmarkerResult`-shaped frame plus an optional
// prior-frame snapshot (for velocity-based gestures), returns one
// ClassifiedHand per visible hand.
//
// All distance math is in MediaPipe's normalized [0,1] coordinate space, so
// classifier thresholds are camera-resolution-independent. Distances are
// further normalized by the per-hand bounding-box diagonal so they survive
// hand size variance (children vs adults, near vs far from camera).
//
// MediaPipe landmark indices (canonical):
//   0  WRIST
//   1..4  THUMB:  CMC, MCP, IP, TIP
//   5..8  INDEX:  MCP, PIP, DIP, TIP
//   9..12 MIDDLE: MCP, PIP, DIP, TIP
//   13..16 RING:  MCP, PIP, DIP, TIP
//   17..20 PINKY: MCP, PIP, DIP, TIP

import type { NormalizedLandmark } from '@mediapipe/tasks-vision';

// v2.1 — pure gesture types live in `src/shared/gestures.ts` so main-process
// modules (BindingDispatcher, ActionExecutor in AREA v2-7) can import them
// without pulling renderer-only code. We re-export the same symbols here so
// every v1 callsite (`import type { ClassifiedHand, GestureLabel, Hand, Point2 }
// from '../tracking/GestureClassifier'`) keeps working unchanged.
export type { Hand, GestureLabel, Point2, ClassifiedHand } from '@shared/gestures';
import type { Hand, GestureLabel, ClassifiedHand, Point2 } from '@shared/gestures';

// --- Tunable thresholds (entry/exit hysteresis baked in) -------------------

/** Pinch ON threshold — distance < this enters pinch state. */
const PINCH_ENTER = 0.05;
/** Pinch OFF threshold — distance > this exits pinch state (hysteresis band). */
const PINCH_EXIT = 0.08;

/** Default exit-margin between PINCH_ENTER and PINCH_EXIT. Used when callers
 *  override the enter threshold via `opts.pinchThreshold` (TASK #v2.19). */
const PINCH_HYSTERESIS_MARGIN = 0.03;
/** Fist tightness — fingertip<->palm-center distance / bbox-diagonal.
 *  BUG-04 follow-up: bumped 0.5 → 0.6 perché in dogfood il classifier
 *  perdeva il fist da angolazioni laterali della mano (le fingertip
 *  sembrano leggermente più lontane dal palm-center quando la mano è
 *  inclinata) → la dettatura si interrompeva mid-frase. 0.6 è ancora
 *  ben sotto OPEN_PALM_RADIUS (0.55) — wait, sarebbe sopra. Calibriamo:
 *  fist=tip<0.6 vs open_palm=tip>0.55 si sovrappongono nella banda
 *  0.55-0.6, ma open_palm richiede ANCHE che tutte 4 dita siano extended,
 *  mentre fist richiede thumb folded. Quindi la sovrapposizione è
 *  innocua: la branch order del classifier (open_palm prima di fist)
 *  garantisce che pose ambigue ricadano correttamente. */
const FIST_RADIUS = 0.6;
/** Open palm — fingertips must be farther than this multiple of bbox diagonal. */
// Tightened from 0.45 (v0.2.0 dogfood feedback: false-positive PAUSED when hands shown naturally). See docs/plans/minimize-control-fix.md AC-1
const OPEN_PALM_RADIUS = 0.55;
/**
 * Finger extension ratio — `dist(TIP, palmCenter) / dist(MCP, palmCenter)`.
 * Extended when ratio > this (tip is much farther from palm than MCP is).
 * Folded fingers curl back so tip ends up closer to palm center than MCP.
 */
const EXTENDED_RATIO = 1.6;
/** Scissors close trigger — index↔middle distance below this fires the event. */
const SCISSORS_CLOSE_THRESHOLD = 0.04;
/** Scissors open band — index↔middle distance above this re-arms the trigger. */
const SCISSORS_OPEN_THRESHOLD = 0.06;
/** Palm flick downward velocity threshold (normalized units / second). */
const PALM_FLICK_VY = 0.6;
/** Thumbs-up vertical separation — THUMB_TIP must be at least this far above THUMB_MCP. */
const THUMB_UP_DELTA_Y = 0.1;

// --- Geometry helpers ------------------------------------------------------

const TIP_INDICES = [8, 12, 16, 20] as const;
const PALM_BASE_INDICES = [0, 5, 9, 13, 17] as const;

function dist(a: NormalizedLandmark, b: NormalizedLandmark): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

export function handBboxDiagonal(landmarks: readonly NormalizedLandmark[]): number {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const lm of landmarks) {
    if (lm.x < minX) minX = lm.x;
    if (lm.y < minY) minY = lm.y;
    if (lm.x > maxX) maxX = lm.x;
    if (lm.y > maxY) maxY = lm.y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  // Floor avoids divide-by-zero on synthetic point-cluster fixtures.
  return Math.max(1e-6, Math.sqrt(w * w + h * h));
}

export function palmCenter(landmarks: readonly NormalizedLandmark[]): Point2 {
  let sx = 0, sy = 0;
  for (const i of PALM_BASE_INDICES) {
    const p = landmarks[i];
    if (!p) continue;
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / PALM_BASE_INDICES.length, y: sy / PALM_BASE_INDICES.length };
}

interface FingerExtension {
  index: boolean;
  middle: boolean;
  ring: boolean;
  pinky: boolean;
}

/**
 * Per-finger extension flag.
 *
 * A finger is "extended" when its TIP is significantly farther from the WRIST
 * than its MCP joint is — i.e. `dist(WRIST, TIP) / dist(WRIST, MCP) >
 * EXTENDED_RATIO`. This anchors at the wrist (a stable pose-independent
 * reference) and correctly distinguishes:
 *   - Extended (straight, pointing away): TIP much farther from wrist (~3–5×).
 *   - Folded (curled toward palm): TIP nearly at MCP distance or closer (~1×).
 *
 * Anchoring at the wrist (not the palm center) avoids a fist-thumbs-up
 * ambiguity where curled fingers can lie below the palm center, which would
 * inflate `dist(TIP, palmCenter)` above `dist(MCP, palmCenter)` and
 * mis-classify a fold as an extension.
 */
function fingerExtension(
  lms: readonly NormalizedLandmark[],
): FingerExtension {
  const wrist = lms[0];
  const isExtended = (mcpIdx: number): boolean => {
    const mcp = lms[mcpIdx];
    const tip = lms[mcpIdx + 3];
    if (!wrist || !mcp || !tip) return false;
    const mcpW = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y);
    const tipW = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
    if (mcpW < 1e-6) return false;
    return tipW / mcpW > EXTENDED_RATIO;
  };
  return {
    index:  isExtended(5),
    middle: isExtended(9),
    ring:   isExtended(13),
    pinky:  isExtended(17),
  };
}

/**
 * Thumb folded heuristic.
 *
 * A folded thumb is one whose TIP isn't appreciably farther from the wrist
 * than its MCP is — i.e. it's curled across the palm rather than splayed out
 * (e.g. open palm) or pointed up (thumbs up). Same wrist-anchored ratio idea
 * as `fingerExtension`, just inverted: folded ⇔ NOT extended.
 */
function thumbFolded(lms: readonly NormalizedLandmark[]): boolean {
  const wrist = lms[0];
  const thumbTip = lms[4];
  const thumbMcp = lms[2];
  if (!wrist || !thumbTip || !thumbMcp) return false;
  const mcpW = Math.hypot(thumbMcp.x - wrist.x, thumbMcp.y - wrist.y);
  if (mcpW < 1e-6) return false;
  const tipW = Math.hypot(thumbTip.x - wrist.x, thumbTip.y - wrist.y);
  return tipW / mcpW < EXTENDED_RATIO;
}

// --- Pinch hysteresis state (kept in `prior`) ------------------------------

interface PinchState {
  thumbIndex: boolean;
  thumbMiddle: boolean;
  scissorsArmed: boolean; // true once index↔middle has been seen "open"
}

interface PriorAugment extends ClassifiedHand {
  /** Hysteresis state attached for downstream stability — optional. */
  pinchState?: PinchState;
}

// --- Per-hand classifier ---------------------------------------------------

/** Optional overrides for calibration-aware thresholds (TASK #v2.19). */
export interface ClassifyOpts {
  /** Override the pinch ENTER threshold (normalized distance). EXIT is set to
   *  `pinchThreshold + PINCH_HYSTERESIS_MARGIN`. Default: 0.05 / 0.08. */
  pinchThreshold?: number;
  /** Override the open-palm fingertip↔palm-center distance threshold. */
  openPalmRadius?: number;
}

interface ClassifyContext {
  prior?: PriorAugment;
  timestamp: number;
  opts?: ClassifyOpts;
}

function classifyOne(
  hand: Hand,
  lms: readonly NormalizedLandmark[],
  ctx: ClassifyContext,
): PriorAugment {
  const pc = palmCenter(lms);
  const diag = handBboxDiagonal(lms);
  const tip8 = lms[8] ?? { x: 0, y: 0, z: 0, visibility: 0 };
  const tip12 = lms[12] ?? { x: 0, y: 0, z: 0, visibility: 0 };
  const tip4 = lms[4] ?? { x: 0, y: 0, z: 0, visibility: 0 };

  // Degenerate hand (all landmarks collapsed to a point) — return idle without
  // accidentally firing pinch on the zero-distance numerator.
  if (diag < 1e-3) {
    return {
      hand,
      label: 'idle',
      confidence: 0,
      fingertip: { x: tip8.x, y: tip8.y },
      palmCenter: pc,
      timestamp: ctx.timestamp,
      pinchState: { thumbIndex: false, thumbMiddle: false, scissorsArmed: false },
    };
  }

  // Distances normalized by bbox diagonal so thresholds are scale-invariant.
  const dThumbIndex = dist(tip4, tip8) / diag;
  const dThumbMiddle = dist(tip4, tip12) / diag;
  const dIndexMiddle = dist(tip8, tip12) / diag;

  const ext = fingerExtension(lms);
  const tFolded = thumbFolded(lms);

  // Hysteresis state lifted from prior frame (so a flicker doesn't drop the gesture).
  const prevPinch: PinchState = ctx.prior?.pinchState ?? {
    thumbIndex: false,
    thumbMiddle: false,
    scissorsArmed: false,
  };

  // TASK #v2.19 — when calibration provides a per-user pinch threshold, use it
  // as the ENTER bound and derive EXIT by adding the hysteresis margin.
  const enter = ctx.opts?.pinchThreshold ?? PINCH_ENTER;
  const exit = ctx.opts?.pinchThreshold !== undefined
    ? enter + PINCH_HYSTERESIS_MARGIN
    : PINCH_EXIT;
  const thumbIndexPinched = prevPinch.thumbIndex
    ? dThumbIndex < exit
    : dThumbIndex < enter;
  const thumbMiddlePinched = prevPinch.thumbMiddle
    ? dThumbMiddle < exit
    : dThumbMiddle < enter;

  // Velocity (only if prior supplied for same hand)
  let velocity: Point2 | undefined;
  if (ctx.prior) {
    const dt = (ctx.timestamp - ctx.prior.timestamp) / 1000;
    if (dt > 1e-3) {
      velocity = {
        x: (pc.x - ctx.prior.palmCenter.x) / dt,
        y: (pc.y - ctx.prior.palmCenter.y) / dt,
      };
    }
  }

  // Distance-based fingertip-to-palm checks (using the same diag normalization)
  const tipDistances = TIP_INDICES.map((i) => {
    const tip = lms[i];
    if (!tip) return 0;
    return Math.hypot(tip.x - pc.x, tip.y - pc.y) / diag;
  });
  const allTipsClose = tipDistances.every((d) => d < FIST_RADIUS);
  const palmRadius = ctx.opts?.openPalmRadius ?? OPEN_PALM_RADIUS;
  const allTipsFar = tipDistances.every((d) => d > palmRadius);

  // ----- Classify (priority order matters for ambiguous cases) -----

  let label: GestureLabel = 'idle';
  let confidence = 0;

  // Pinch (thumb-index)
  if (thumbIndexPinched) {
    label = 'pinch_thumb_index';
    confidence = clamp01(1 - dThumbIndex / PINCH_ENTER);
  }
  // Pinch (thumb-middle) — only fires when thumb-index isn't already pinching
  else if (thumbMiddlePinched) {
    label = 'pinch_thumb_middle';
    confidence = clamp01(1 - dThumbMiddle / PINCH_ENTER);
  }
  // Thumbs up — thumb extended upward, all four other fingers folded
  else if (
    !ext.index && !ext.middle && !ext.ring && !ext.pinky &&
    lms[4] && lms[2] && lms[4]!.y < lms[2]!.y - THUMB_UP_DELTA_Y
  ) {
    label = 'thumbs_up';
    const delta = (lms[2]!.y - lms[4]!.y);
    confidence = clamp01(delta / (THUMB_UP_DELTA_Y * 2));
  }
  // Open palm — all four fingertips far from palm center AND fingers extended
  else if (
    allTipsFar &&
    ext.index && ext.middle && ext.ring && ext.pinky
  ) {
    label = 'open_palm';
    const minTip = Math.min(...tipDistances);
    confidence = clamp01((minTip - palmRadius) / 0.4);
  }
  // Fist — all four fingertips close to palm center, thumb folded
  else if (allTipsClose && tFolded) {
    label = 'fist';
    const maxTip = Math.max(...tipDistances);
    confidence = clamp01(1 - maxTip / FIST_RADIUS);
  }
  // Scissors — index + middle extended, ring + pinky folded, thumb folded.
  // Static V; the "close" event fires when index↔middle drops below threshold
  // after having been above it (requires prior).
  else if (
    ext.index && ext.middle && !ext.ring && !ext.pinky && tFolded
  ) {
    const prevDIM = (ctx.prior?.label === 'scissors_close')
      ? null // we just fired; require an open frame in between to re-arm
      : null;
    void prevDIM;
    if (
      prevPinch.scissorsArmed &&
      dIndexMiddle < SCISSORS_CLOSE_THRESHOLD
    ) {
      label = 'scissors_close';
      confidence = clamp01(1 - dIndexMiddle / SCISSORS_CLOSE_THRESHOLD);
    } else {
      label = 'idle';
      confidence = 0;
    }
  }

  // Palm flick down — open-palm pose + downward velocity over threshold
  if (
    label === 'open_palm' &&
    velocity &&
    velocity.y > PALM_FLICK_VY
  ) {
    label = 'palm_flick_down';
    confidence = clamp01(velocity.y / (PALM_FLICK_VY * 2));
  }

  // Update scissors arming for the next frame
  const scissorsArmed = dIndexMiddle > SCISSORS_OPEN_THRESHOLD ? true
    : dIndexMiddle < SCISSORS_CLOSE_THRESHOLD ? false
    : prevPinch.scissorsArmed;

  return {
    hand,
    label,
    confidence,
    fingertip: { x: tip8.x, y: tip8.y },
    palmCenter: pc,
    ...(velocity ? { velocity } : {}),
    timestamp: ctx.timestamp,
    pinchState: {
      thumbIndex: thumbIndexPinched,
      thumbMiddle: thumbMiddlePinched,
      scissorsArmed,
    },
  };
}

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

// --- Public entry ----------------------------------------------------------

/**
 * Classify the visible hands in a single MediaPipe frame.
 *
 * @param landmarks    `result.landmarks` — `NormalizedLandmark[][]` (one row per hand).
 * @param handedness   `result.handedness` — parallel array of category arrays.
 * @param prior        Previous frame's classification, used for velocity
 *                     (palm flick, swipes) and for scissors-close arming.
 * @param timestamp    `performance.now()` of the current frame. Required for velocity.
 *                     If omitted, defaults to `0` (deterministic for unit tests).
 *
 * The return is one ClassifiedHand per detected hand, ordered to match
 * MediaPipe's index ordering. Hands not visible are simply absent from the
 * returned array — callers that need an explicit `idle` slot should construct
 * their own placeholder.
 */
export function classifyFrame(
  landmarks: readonly NormalizedLandmark[][],
  handedness: ReadonlyArray<ReadonlyArray<{ categoryName: string; score: number }>>,
  prior?: readonly ClassifiedHand[],
  timestamp = 0,
  opts?: ClassifyOpts,
): ClassifiedHand[] {
  const out: ClassifiedHand[] = [];

  for (let i = 0; i < landmarks.length; i++) {
    const lms = landmarks[i];
    if (!lms || lms.length < 21) continue;

    const handLabel = pickHandLabel(handedness[i]);
    const priorMatch = prior?.find((p) => p.hand === handLabel) as PriorAugment | undefined;
    const classified = classifyOne(handLabel, lms, {
      ...(priorMatch ? { prior: priorMatch } : {}),
      timestamp,
      ...(opts ? { opts } : {}),
    });
    out.push(classified);
  }

  return out;
}

function pickHandLabel(
  cats: ReadonlyArray<{ categoryName: string; score: number }> | undefined,
): Hand {
  if (!cats || cats.length === 0) return 'Right';
  // Pick highest-confidence category
  let best = cats[0]!;
  for (const c of cats) {
    if (c.score > best.score) best = c;
  }
  return best.categoryName === 'Left' ? 'Left' : 'Right';
}
