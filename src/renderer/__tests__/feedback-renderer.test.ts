// HandControl — feedback-renderer smoke tests (TASK #v2.38).
//
// vitest pure-node — exercises the exported helpers (__feedbackSpawnEffect,
// __feedbackState, __feedbackDraw) without bootstrapping the full DOM.
// We DO install minimal canvas + window stubs so draw() can run without
// throwing.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

interface FakeCtx {
  calls: string[];
  setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
  clearRect: (x: number, y: number, w: number, h: number) => void;
  beginPath: () => void;
  arc: (x: number, y: number, r: number, s: number, e: number) => void;
  moveTo: (x: number, y: number) => void;
  lineTo: (x: number, y: number) => void;
  stroke: () => void;
  fill: () => void;
  fillRect: (x: number, y: number, w: number, h: number) => void;
  save: () => void;
  restore: () => void;
  strokeStyle: string;
  fillStyle: string;
  shadowColor: string;
  shadowBlur: number;
  lineWidth: number;
  globalAlpha: number;
}

function makeFakeCtx(): FakeCtx {
  const ctx = {
    calls: [] as string[],
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    shadowColor: '',
    shadowBlur: 0,
    lineWidth: 0,
    globalAlpha: 1,
  } as FakeCtx;
  return ctx;
}

interface FakeCanvas {
  width: number;
  height: number;
  style: Record<string, string>;
  getContext: (k: string) => FakeCtx | null;
  _ctx: FakeCtx;
}

function makeFakeCanvas(): FakeCanvas {
  const ctx = makeFakeCtx();
  return {
    width: 1920,
    height: 1080,
    style: {},
    getContext: () => ctx,
    _ctx: ctx,
  };
}

function installDom(): FakeCanvas {
  const canvas = makeFakeCanvas();
  const w = globalThis as unknown as Record<string, unknown>;
  w.window = {
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    screenX: 0,
    screenY: 0,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  w.document = {
    readyState: 'complete',
    getElementById: () => canvas,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  // The renderer's bootstrap kicks off a rAF loop; we stub it as a no-op so
  // the test environment doesn't pile up frames.
  (globalThis as unknown as Record<string, unknown>).requestAnimationFrame = vi.fn(() => 0);
  (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame = vi.fn();
  return canvas;
}

describe('feedback-renderer', () => {
  let canvas: FakeCanvas;

  beforeEach(() => {
    vi.resetModules();
    canvas = installDom();
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
  });

  it('spawnEffect adds a ripple to activeEffects when ripple is enabled', async () => {
    const mod = await import('../feedback/feedback-renderer');
    mod.__feedbackState.config = { ...mod.__feedbackDefaultConfig };
    mod.__feedbackState.activeEffects = [];
    mod.__feedbackSpawnEffect('LEFT', 100, 200);
    const ripples = mod.__feedbackState.activeEffects.filter((e) => e.fx === 'ripple');
    expect(ripples).toHaveLength(1);
    expect(ripples[0]!.kind).toBe('LEFT');
    expect(ripples[0]!.xPx).toBe(100);
    expect(ripples[0]!.yPx).toBe(200);
  });

  it('spawnEffect adds a flash only when config.flash=true', async () => {
    const mod = await import('../feedback/feedback-renderer');
    mod.__feedbackState.config = { ...mod.__feedbackDefaultConfig, flash: false };
    mod.__feedbackState.activeEffects = [];
    mod.__feedbackSpawnEffect('LEFT', 0, 0);
    expect(mod.__feedbackState.activeEffects.filter((e) => e.fx === 'flash')).toHaveLength(0);

    mod.__feedbackState.config = { ...mod.__feedbackDefaultConfig, flash: true };
    mod.__feedbackState.activeEffects = [];
    mod.__feedbackSpawnEffect('RIGHT', 0, 0);
    expect(mod.__feedbackState.activeEffects.filter((e) => e.fx === 'flash')).toHaveLength(1);
  });

  it('spawnEffect updates lastActionKind so idle ring picks up the new color', async () => {
    const mod = await import('../feedback/feedback-renderer');
    mod.__feedbackState.config = { ...mod.__feedbackDefaultConfig };
    mod.__feedbackSpawnEffect('PASTE', 50, 50);
    expect(mod.__feedbackState.lastActionKind).toBe('PASTE');
  });

  it('draw advances effect lifetimes and culls expired ones', async () => {
    const mod = await import('../feedback/feedback-renderer');
    mod.__feedbackState.config = { ...mod.__feedbackDefaultConfig };
    mod.__feedbackState.activeEffects = [];
    mod.__feedbackState.cursorPx = { x: 100, y: 100 };

    // Spawn one effect just before t=0.
    const t0 = performance.now();
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => t0);
    mod.__feedbackSpawnEffect('LEFT', 100, 100);
    expect(mod.__feedbackState.activeEffects.length).toBeGreaterThan(0);

    // Draw at t = lifetime + 1ms — effect should be culled.
    nowSpy.mockImplementation(() => t0 + mod.__RIPPLE_LIFETIME_MS + 1);
    mod.__feedbackDraw(canvas as unknown as HTMLCanvasElement);
    nowSpy.mockRestore();

    expect(mod.__feedbackState.activeEffects).toHaveLength(0);
  });

  it('draw is a no-op when config.enabled === false (only clearRect called)', async () => {
    const mod = await import('../feedback/feedback-renderer');
    mod.__feedbackState.config = { ...mod.__feedbackDefaultConfig, enabled: false };
    mod.__feedbackState.cursorPx = { x: 100, y: 100 };
    canvas._ctx.calls = [];
    canvas._ctx.beginPath = vi.fn();
    mod.__feedbackDraw(canvas as unknown as HTMLCanvasElement);
    // beginPath() is called by ring/aura/trail/effects — none should run.
    expect(canvas._ctx.beginPath).not.toHaveBeenCalled();
  });
});
