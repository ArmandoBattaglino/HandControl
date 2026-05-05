---
name: One-Euro filter and gesture FSM patterns
topic: oneeuro-fsm
source: web research 2026
relevant_to: frontend-dev, architect
---

# One-Euro Filter + Gesture FSM — Production Patterns for HandControl

## Research Question

What are the production-tested parameters and implementation patterns for One-Euro filter applied to a webcam-based cursor in 2026? Specifically: parameter values for hand fingertip tracking at 30 fps, npm package availability, hand-left-frame handling, gesture FSM patterns from comparable open-source projects, and dwell/hold-to-confirm timing.

## TL;DR

- For MediaPipe fingertip → screen cursor at 30 fps, start with `mincutoff=1.0 Hz`, `beta=0.007`, `dcutoff=1.0 Hz`. Tune `mincutoff` down (toward 0.5–1.0) to kill jitter, then crank `beta` up by factors of 10 (typically lands between 0.001 and 0.1) until fast hand sweeps stop lagging. These are tuning-first parameters — there is no universal "correct" value, but these starting points come directly from Casiez and match values shipped by gesture-control projects.
- **Inline the filter** (~30 lines). Existing npm packages (`1eurofilter`, `@webarkit/oneeurofilter-ts`, `@david18284/one-euro-filter`) are all thin TypeScript ports of the same ~30-line algorithm with low maintenance activity. Adding a dependency for 30 lines of code is not worth the supply-chain surface.
- **Hand-left-frame: reset the filter, hold the last cursor position.** Resetting prevents the filter from "chasing" the new hand position with an averaged ghost when the hand re-enters; holding the cursor avoids visible jumps. This matches handsfree.js and Project Gameface UX.
- **FSM precedent**: handsfree.js uses a per-finger pinch state machine emitting `start`/`held`/`released` events with a ~250 ms transition delay. Project Gameface (Google) uses gesture confidence thresholds with hold-time gating. Both are time-based, not frame-counter-based.
- **Hold-to-confirm**: use **time-based** thresholds (milliseconds), not frame counts. 250–400 ms is the sweet spot for click confirmation; eye-tracking dwell research uses 400–850 ms but that is for true selection/dwell-click, not for gesture transitions where the user already commits with a hand pose.

## Findings

### 1. One-Euro Filter Parameters for 30 fps Fingertip Tracking

The 1€ filter (Casiez, Roussel, Vogel 2012) has three tunable parameters plus the input frequency:

| Parameter | Role | Direction |
|-----------|------|-----------|
| `freq` | Sampling rate (Hz). Set to actual measured rate, not nominal 30. Use timestamp-based frequency if available. | Match real frame rate |
| `mincutoff` (fcmin) | Cutoff at zero velocity. Lower = smoother when still, more lag. | Tune first |
| `beta` | Velocity coefficient. Higher = less lag during fast motion, more jitter. | Tune second |
| `dcutoff` | Derivative low-pass cutoff. Almost always 1.0 Hz. | Leave at 1.0 |

**Starting values for fingertip cursor (synthesized from sources):**

```
mincutoff = 1.0    // Casiez recommended starting point
beta      = 0.007  // typical landing zone for finger/hand tracking
dcutoff   = 1.0    // standard
freq      = 30     // or use measured per-frame dt
```

**Tuning recipe** (from Casiez official guide):

1. Set `beta = 0`, `mincutoff = 1.0`. Hold hand still — observe jitter.
2. Decrease `mincutoff` (try 0.5, 0.3, 0.1) until jitter is acceptable. Note the lag this introduces during slow movement.
3. Move hand fast in different directions. Increase `beta` from 0 by factors of 10 (0.0001 → 0.001 → 0.01 → 0.1) until fast-motion lag is gone.
4. Fine-tune both within the order of magnitude that worked.

**Key insight**: parameters are unit-dependent. If you filter normalized [0,1] landmarks, you get one set; if you filter in pixel space (post-multiplication by screen size), velocity is much larger and `beta` must be much smaller (roughly inversely proportional to scale). **Decide on filter coordinate space first, then tune.** Recommendation: filter in **normalized space** (smaller `beta` range, more portable across screen resolutions), then map to pixels.

MediaPipe ships its own One-Euro implementation in C++ at `mediapipe/util/filtering/one_euro_filter.cc` — confirms it's the canonical choice inside Google's own gesture pipeline.

### 2. NPM Package vs Inline

Available packages (all ~30-line ports of the same algorithm):

| Package | Notes |
|---------|-------|
| `1eurofilter` | TypeScript, minimal, includes setters for live tuning |
| `@webarkit/oneeurofilter-ts` | Port of Tollander's reference. Ships ESM + CJS. |
| `@david18284/one-euro-filter` | UMD build, ESM-compatible |
| `dli7319/one-euro-filter-js` (GitHub only) | Reference JS port |

**Recommendation: inline it.** The algorithm is short, well-documented, and stable since 2012. None of the npm packages have meaningful weekly downloads, none have active maintenance signals, and all are functionally identical wrappers. A 30-line `OneEuroFilter` class in `src/lib/oneEuro.ts` is the right choice for an Electron app where supply-chain hygiene matters and the dependency adds zero value over copying the code.

Reference inline implementation pattern (from Tollander / Casiez):

```ts
class LowPassFilter {
  private y: number | null = null;
  private a = 0;
  filter(x: number, alpha: number): number {
    this.a = alpha;
    if (this.y === null) { this.y = x; return x; }
    this.y = alpha * x + (1 - alpha) * this.y;
    return this.y;
  }
  hasLast() { return this.y !== null; }
  reset() { this.y = null; }
}

class OneEuroFilter {
  private xFilter = new LowPassFilter();
  private dxFilter = new LowPassFilter();
  private lastTime: number | null = null;
  constructor(
    public freq: number,
    public mincutoff = 1.0,
    public beta = 0.007,
    public dcutoff = 1.0,
  ) {}
  private alpha(cutoff: number) {
    const te = 1.0 / this.freq;
    const tau = 1.0 / (2 * Math.PI * cutoff);
    return 1.0 / (1.0 + tau / te);
  }
  filter(x: number, timestamp?: number): number {
    if (timestamp != null && this.lastTime != null && timestamp > this.lastTime) {
      this.freq = 1.0 / ((timestamp - this.lastTime) / 1000);
    }
    this.lastTime = timestamp ?? this.lastTime;
    const dx = this.xFilter.hasLast()
      ? (x - (this.xFilter as any).y) * this.freq
      : 0;
    const edx = this.dxFilter.filter(dx, this.alpha(this.dcutoff));
    const cutoff = this.mincutoff + this.beta * Math.abs(edx);
    return this.xFilter.filter(x, this.alpha(cutoff));
  }
  reset() { this.xFilter.reset(); this.dxFilter.reset(); this.lastTime = null; }
}
```

You need **two instances** (one for X, one for Y). Don't share state.

### 3. Hand Left Frame Handling

Two competing failure modes:

- **Don't reset → re-entry artifacts.** Filter still holds old position; first samples after re-entry look like a teleport from old to new, smoothing produces an awkward sweep across the screen.
- **Always reset + jump cursor → visible jump every time hand drops out briefly.**

**Recommended pattern** (synthesized from gesture-control project conventions):

1. When hand disappears (no detection for ≥2 frames): **freeze cursor at last filtered position** (do not move it). Do **not** reset filter yet.
2. After a short timeout (e.g. 500 ms): **reset filter state**.
3. On re-entry: filter starts fresh from the new sample (no ghost trail). Cursor jumps to new hand position — acceptable because user knowingly removed and replaced their hand.

Encode this in the FSM: the absence of a hand is a transition to `IDLE` (or `PAUSED` if explicit), and entering `IDLE` always calls `filter.reset()`.

### 4. Gesture FSM Open-Source Patterns

#### handsfree.js
- Per-finger pinch state machine: each finger (index, middle, ring, pinky) has its own state with `start` / `held` / `release` events — 24+ pinch events total.
- Pinch detection: distance between thumb tip and finger tip below a threshold (`compareD < 0.015` in normalized landmark space).
- **Transition delay ~250 ms** before emitting `pinch_stop` to avoid false negatives from a single noisy frame.
- Pattern: detection is per-frame, but state transitions are debounced over time.

#### Project Gameface (Google, MediaPipe-based)
- Uses MediaPipe Tasks gesture classifier with confidence thresholds.
- Each gesture has a configurable hold time and confidence floor.
- Gestures are mutually exclusive at the action layer (one mapped command at a time), even though the classifier could output multiple.

#### TalonVoice (voice + eye tracking, similar architecture)
- Modes are stack-based ("contexts") rather than a flat enum, but for HandControl's scope a flat enum FSM is simpler and equivalent.

**FSM recommendations for HandControl:**

```
IDLE ──[hand detected + open palm 200ms]──> CURSOR
CURSOR ──[hand lost 500ms]──> IDLE
CURSOR ──[pinch detected 150ms]──> CLICKING
CLICKING ──[pinch released]──> CURSOR        // tap = click
CLICKING ──[pinch held 400ms + hand moved >threshold]──> DRAGGING
DRAGGING ──[pinch released]──> CURSOR        // mousedown released
CURSOR ──[fist held 300ms]──> DICTATING       // example
DICTATING ──[open palm 300ms]──> CURSOR
ANY ──[explicit pause gesture]──> PAUSED
PAUSED ──[explicit resume gesture]──> CURSOR (or previous)
```

Key principles distilled from the references:

1. **One state at a time** (matches your stated requirement). Mutual exclusion is enforced at the FSM layer, not at the detection layer.
2. **Debounce every transition.** Never transition on a single frame's classifier output.
3. **Reset filter on IDLE entry.** State entry/exit hooks own filter lifecycle.
4. **Cursor position is owned by CURSOR/CLICKING/DRAGGING states only.** IDLE / PAUSED / DICTATING freeze cursor.
5. **Drag is a sub-state of click**, not a sibling: you can't drag without first pinching.

### 5. Hold-Gesture Timing: Frames vs Time

**Use time (milliseconds), not frame counts.** Reasons:

- Frame rate is variable. MediaPipe at "30 fps" actually delivers anywhere from 18–35 fps depending on CPU load. A "10-frame hold" means 285 ms on a fast machine and 555 ms on a slow one — inconsistent UX.
- Time-based code reads naturally: `if (state.enteredAt + 250 < now) transition()`.
- All major gesture/eye-tracking systems (handsfree.js 250 ms, Apple Dwell, Microsoft Eye Control 400 ms+, Project Gameface) specify holds in milliseconds.

**Recommended timings for HandControl** (synthesized from references; all tunable in user settings):

| Transition | Hold | Source rationale |
|------------|------|------------------|
| IDLE → CURSOR (palm shown) | 200 ms | Fast acquire, low cost if false-positive |
| CURSOR → CLICKING (pinch start) | 100–150 ms | handsfree.js debounces pinch ~250 ms; can be tighter for click latency |
| CLICKING → DRAGGING | 300–400 ms hold + spatial threshold | Distinguish tap from press-and-drag |
| Any state → PAUSED (explicit pause gesture) | 500 ms | Avoid accidental pause |
| Hand lost → IDLE | 500 ms | Tolerate brief detection dropouts |
| CURSOR → DICTATING (mode switch) | 300–500 ms | Mode switches should feel intentional |

**Implementation pattern:**

```ts
type StateName = 'IDLE' | 'CURSOR' | 'CLICKING' | 'DRAGGING' | 'DICTATING' | 'PAUSED';
type CandidateTransition = { to: StateName; since: number /* ms timestamp */ };

interface FSM {
  current: StateName;
  enteredAt: number;
  candidate: CandidateTransition | null;  // gesture seen but not yet held long enough
}

function tick(fsm: FSM, gesture: GestureFrame, now: number) {
  const target = pickTargetState(fsm.current, gesture);
  if (target === fsm.current) { fsm.candidate = null; return; }
  if (fsm.candidate?.to !== target) {
    fsm.candidate = { to: target, since: now };
    return;
  }
  if (now - fsm.candidate.since >= holdTimeFor(fsm.current, target)) {
    transition(fsm, target, now);
    fsm.candidate = null;
  }
}
```

This pattern is robust to dropped frames, handles mid-hold gesture changes (resets candidate), and keeps timing logic centralized.

## Recommendation

1. **Filter**: Inline a ~30-line `OneEuroFilter` class in `src/lib/oneEuro.ts`. Two instances (X, Y). Initial parameters: `mincutoff=1.0, beta=0.007, dcutoff=1.0`. Filter in **normalized [0,1] coordinates**, then scale to screen. Use timestamp-based `freq` recalc per sample.
2. **Filter lifecycle**: Reset on entering IDLE; freeze cursor (don't move) when hand absent for <500 ms; transition to IDLE after 500 ms absence (which resets filter).
3. **FSM**: Time-based holds in milliseconds (not frame counters). Single-active-state enum. Per-transition hold thresholds in a config table. Candidate-transition pattern: track "the gesture I'm seeing now and when it started," only commit when held long enough.
4. **Reference implementations to study**: handsfree.js source (pinch state machine), MediaPipe one_euro_filter.cc (canonical filter), Project Gameface (gesture mapping UX).
5. **Expose tuning UI**: `mincutoff` and `beta` should be user-adjustable sliders in settings — Casiez explicitly notes these need tuning per application, and "feels right" varies by hand size, camera, and lighting.

## Sources

- [Casiez official 1€ filter site](https://gery.casiez.net/1euro/) — author's tuning recipe
- [Tollander de Balsch — Noise Filtering Using 1€ Filter](https://jaantollander.com/post/noise-filtering-using-one-euro-filter/) — clearest tutorial with code
- [Casiez OneEuroFilter GitHub](https://github.com/casiez/OneEuroFilter) — reference implementations
- [MediaPipe one_euro_filter.cc](https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/util/filtering/one_euro_filter.cc) — Google's production C++ port
- [1eurofilter npm](https://www.npmjs.com/package/1eurofilter)
- [@webarkit/oneeurofilter-ts](https://github.com/webarkit/OneEuroFilter-ts)
- [@david18284/one-euro-filter](https://www.npmjs.com/package/@david18284/one-euro-filter)
- [dli7319/one-euro-filter-js](https://github.com/dli7319/one-euro-filter-js)
- [Handsfree.js docs](https://handsfreejs.netlify.app/) — pinch event model
- [Handsfree.js Hands model reference](https://handsfreejs.netlify.app/ref/model/hands.html) — pinch threshold and event semantics
- [Stack Builders — Virtual Camera Hand Gesture Detection](https://www.stackbuilders.com/insights/how-to-build-a-virtual-camera-with-hand-gesture-detection-in-javascript/) — pinch_start/move/stop with 250 ms transition delay
- [Apple — Control the pointer using Dwell](https://support.apple.com/guide/accessibility-mac/control-the-pointer-using-dwell-mchl437b47b0/mac) — accessibility dwell precedent
- [Microsoft — Eye control basics in Windows](https://support.microsoft.com/en-us/windows/eye-control-basics-in-windows-97d68837-b993-8462-1f9d-3c957117b1cf) — dwell timing
- [Microsoft Learn — Eye-gaze and dwell (Mixed Reality)](https://learn.microsoft.com/en-us/windows/mixed-reality/design/gaze-and-dwell-eyes) — 400 ms typical dwell
- [Pinch, Click, or Dwell (ACM ETRA 2021)](https://dl.acm.org/doi/10.1145/3448018.3457998) — selection-technique research
- [Neural-Hand (Mo-Abdalkader)](https://github.com/Mo-Abdalkader/Neural-Hand) — MediaPipe + cursor with adjustable smoothing slider precedent
- [Virtual-Mouse (whitehatboy005)](https://github.com/whitehatboy005/Virtual-Mouse) — comparable Python project

## Caveats

- **Parameter values are starting points only.** Casiez explicitly warns parameters depend on coordinate units, application, and user — `beta=0.007` is a typical landing zone but verify with actual users on your camera/lighting setup.
- **Coordinate-space choice changes `beta` by orders of magnitude.** Filtering normalized vs pixel space requires re-tuning. Pick one and stick with it.
- **MediaPipe frame rate is not 30.** Always use timestamp-based frequency; do not hardcode `freq=30`.
- **handsfree.js's 250 ms debounce is a starting reference**, not a constant — tune per gesture; click should feel snappier (~150 ms), drag confirmation slower (~400 ms).
- **Could not find published numbers from Project Gameface** for exact hold-time defaults; the recommended timings here are synthesized from comparable systems (handsfree.js, Apple Dwell, eye-tracking research) and should be validated through user testing.
- **No npm package has strong maintenance signal as of 2026** — another argument for inlining.
