// HandControl — OneEuroFilter (PRD §11.4, TASK #21).
//
// Inline ~30-line implementation per Casiez 2012 + research D
// (`docs/memory/knowledge/research_d_oneeuro_fsm.md`).
//
// Two independent instances are used by IntentEmitter (X and Y); never share
// state. Filter operates in normalized [0,1] coordinate space (DEC-006); if you
// move to pixel space, `beta` must be retuned by orders of magnitude.
//
// Frequency is derived per-sample from `performance.now()` timestamps — do NOT
// hardcode 30 fps (PRD §11.4, FR-C-02). MediaPipe at "30 fps" actually delivers
// 18–35 fps under load; using a measured `dt` keeps the cutoff math correct.

export interface OneEuroParams {
  /** Cutoff at zero velocity (Hz). Lower = smoother at rest, more lag. */
  mincutoff: number;
  /** Velocity coefficient. Higher = less lag during fast motion, more jitter. */
  beta: number;
  /** Derivative low-pass cutoff (Hz). Almost always 1.0. */
  dcutoff: number;
}

/**
 * Default parameters.
 *
 * cursor-smoothness-optimization AC-2: re-tuned from the original Casiez TL;DR
 * defaults (1.0 / 0.007 / 1.0) to **1.5 / 0.1 / 1.0**. Rationale:
 *   - higher `mincutoff` (1.5 Hz) lets small fingertip motions through faster,
 *     reducing the "underwater feel" at low velocity;
 *   - much higher `beta` (0.1) makes the filter aggressively chase fast
 *     motions, effectively eliminating lag during flick traversals;
 *   - `dcutoff` unchanged (Casiez recommends fixing it at 1.0).
 * Per-user override is exposed via Settings → Avanzate (3 sliders).
 */
export const DEFAULT_ONEEURO: OneEuroParams = { mincutoff: 1.5, beta: 0.1, dcutoff: 1.0 };

export class OneEuroFilter {
  private xPrev: number | null = null;
  private dxPrev = 0;
  private tPrev: number | null = null;

  constructor(private readonly params: OneEuroParams = DEFAULT_ONEEURO) {}

  /** Clear internal state — used on entering IDLE so re-entry doesn't ghost-sweep. */
  reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = null;
  }

  /**
   * Filter a sample.
   * @param x normalized value (e.g. landmark.x in [0,1])
   * @param tMs `performance.now()` timestamp in milliseconds
   */
  filter(x: number, tMs: number): number {
    if (this.tPrev === null || this.xPrev === null) {
      this.tPrev = tMs;
      this.xPrev = x;
      this.dxPrev = 0;
      return x;
    }
    // Guard: dt floor of 1ms keeps `freq = 1/dt` finite if two samples share a timestamp.
    const dt = Math.max(1e-3, (tMs - this.tPrev) / 1000);
    const dx = (x - this.xPrev) / dt;
    const aD = this.alpha(dt, this.params.dcutoff);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.params.mincutoff + this.params.beta * Math.abs(dxHat);
    const a = this.alpha(dt, cutoff);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.tPrev = tMs;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }

  private alpha(dt: number, cutoff: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
}
