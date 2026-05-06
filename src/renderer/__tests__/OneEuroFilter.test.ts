// HandControl — OneEuroFilter unit tests (TASK #22 sub-gate).
//
// Verifies:
//  - sine + noise input has lower variance after filtering than before;
//  - reset() truly clears state;
//  - re-feeding after reset does NOT produce a "ghost sweep" toward the prior
//    filtered position (PRD §11.4 acceptance #3);
//  - default parameters exposed are the v0.2.0+ tuned values (1.5, 0.1, 1.0).

import { describe, it, expect } from 'vitest';
import { OneEuroFilter, DEFAULT_ONEEURO } from '../filter/OneEuroFilter';

function variance(values: number[]): number {
  const n = values.length;
  if (n === 0) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  let s = 0;
  for (const v of values) s += (v - mean) ** 2;
  return s / n;
}

describe('DEFAULT_ONEEURO', () => {
  it('has the v0.2.0+ re-tuned defaults (1.5, 0.1, 1.0)', () => {
    // cursor-smoothness-optimization AC-2: re-tuned from Casiez TL;DR
    // (1.0/0.007/1.0) to (1.5/0.1/1.0) for less "underwater" feel.
    expect(DEFAULT_ONEEURO.mincutoff).toBe(1.5);
    expect(DEFAULT_ONEEURO.beta).toBe(0.1);
    expect(DEFAULT_ONEEURO.dcutoff).toBe(1.0);
  });
});

describe('OneEuroFilter', () => {
  it('reduces variance on a noisy sine wave', () => {
    const f = new OneEuroFilter();
    const dt = 1000 / 30; // ~33ms per sample
    const raw: number[] = [];
    const filtered: number[] = [];

    let seed = 42;
    const rand = (): number => {
      // Deterministic LCG so the test is reproducible.
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return ((seed / 0x7fffffff) - 0.5) * 0.05; // ±0.025 noise
    };

    for (let i = 0; i < 120; i++) {
      const t = i * dt;
      const clean = 0.5 + 0.3 * Math.sin((2 * Math.PI * 0.5 * t) / 1000); // 0.5 Hz sine
      const sample = clean + rand();
      raw.push(sample);
      filtered.push(f.filter(sample, t));
    }

    // Skip warmup samples for both arrays.
    const rawTail = raw.slice(20);
    const filteredTail = filtered.slice(20);
    expect(variance(filteredTail)).toBeLessThan(variance(rawTail));
  });

  it('first sample is returned verbatim (no smoothing without history)', () => {
    const f = new OneEuroFilter();
    const out = f.filter(0.42, 100);
    expect(out).toBeCloseTo(0.42, 10);
  });

  it('reset() clears history so first post-reset sample is verbatim', () => {
    const f = new OneEuroFilter();
    // Drive to a far-away steady state at value 1.0
    for (let i = 0; i < 30; i++) f.filter(1.0, i * 33);
    // Then reset and feed a value far from that prior state
    f.reset();
    const post = f.filter(0.0, 1000);
    // Without reset, smoothing would land somewhere between 1.0 and 0.0;
    // with reset, the new history starts fresh and the first sample is exact.
    expect(post).toBeCloseTo(0.0, 10);
  });

  it('does not produce a "ghost sweep" after reset on the next sample', () => {
    const f = new OneEuroFilter();
    for (let i = 0; i < 30; i++) f.filter(1.0, i * 33);
    f.reset();
    f.filter(0.0, 1000);
    // The second post-reset sample at the SAME value 0.0 must stay at 0.0,
    // not drift toward the previous 1.0 steady state.
    const second = f.filter(0.0, 1033);
    expect(second).toBeLessThan(0.05);
  });

  it('handles duplicate timestamps without dividing by zero', () => {
    const f = new OneEuroFilter();
    f.filter(0.5, 100);
    const out = f.filter(0.6, 100); // dt == 0 hits the 1e-3 floor
    expect(Number.isFinite(out)).toBe(true);
  });

  it('respects custom parameters passed to the constructor', () => {
    // Both start with x=0 (first sample returned verbatim), then we feed 1.0 once.
    // Aggressive smoothing → output stays close to 0; light smoothing → close to 1.
    const slow = new OneEuroFilter({ mincutoff: 0.01, beta: 0, dcutoff: 1.0 });
    const fast = new OneEuroFilter({ mincutoff: 50, beta: 0, dcutoff: 1.0 });
    slow.filter(0, 0);
    fast.filter(0, 0);
    const slowOut = slow.filter(1.0, 33);
    const fastOut = fast.filter(1.0, 33);
    expect(fastOut).toBeGreaterThan(slowOut);
    // And in absolute terms, the light filter should be much closer to the input.
    expect(Math.abs(1 - fastOut)).toBeLessThan(Math.abs(1 - slowOut));
  });
});
