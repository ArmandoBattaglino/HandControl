// HandControl — ghost-renderer RAF guard tests (Bug B fix).
//
// vitest pure-node — installs minimal DOM stubs (same pattern as
// feedback-renderer.test.ts) and exercises the bootstrap path. Verifies that:
//   - bootstrap registers callbacks with the GhostBridge.
//   - the FIRST RAF tick after bootstrap does NOT redraw (counter unchanged).
//   - a frame/config/state callback bumps the counter, so the NEXT RAF tick
//     redraws exactly once.
//   - subsequent RAF ticks with no input changes do NOT redraw.
//
// We capture rAF callbacks instead of letting them run on the real animation
// loop, then drain them manually via `flushRaf()`. clearRect is the first
// call in every `draw()` pass, so its call count is a reliable proxy for
// "draw ran".

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

interface FakeCtx {
  setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
  clearRect: (x: number, y: number, w: number, h: number) => void;
  fillRect: (x: number, y: number, w: number, h: number) => void;
  beginPath: () => void;
  arc: (x: number, y: number, r: number, s: number, e: number) => void;
  moveTo: (x: number, y: number) => void;
  lineTo: (x: number, y: number) => void;
  stroke: () => void;
  fill: () => void;
  fillText: (text: string, x: number, y: number) => void;
  strokeStyle: string;
  fillStyle: string;
  shadowColor: string;
  shadowBlur: number;
  lineWidth: number;
  font: string;
  textBaseline: string;
}

function makeFakeCtx(): FakeCtx {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    fillText: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    shadowColor: '',
    shadowBlur: 0,
    lineWidth: 0,
    font: '',
    textBaseline: '',
  };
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
    width: 320,
    height: 200,
    style: {},
    getContext: () => ctx,
    _ctx: ctx,
  };
}

interface FakeBridge {
  onGhostFrame?: (cb: (landmarks: number[][][]) => void) => () => void;
  onGhostConfig?: (cb: (config: unknown) => void) => () => void;
  onGhostState?: (cb: (state: string) => void) => () => void;
}

let frameCb: ((landmarks: number[][][]) => void) | null = null;
let configCb: ((config: unknown) => void) | null = null;
let stateCb: ((state: string) => void) | null = null;
let rafQueue: Array<(t: number) => void> = [];

function flushRaf(): void {
  // Drain the current queue exactly once. Each callback typically reschedules
  // itself, so after the flush there's a fresh queue waiting for the next call.
  const queue = rafQueue;
  rafQueue = [];
  for (const cb of queue) cb(0);
}

function installDom(canvas: FakeCanvas): void {
  const w = globalThis as unknown as Record<string, unknown>;
  const bridge: FakeBridge = {
    onGhostFrame: (cb) => {
      frameCb = cb;
      return () => {};
    },
    onGhostConfig: (cb) => {
      configCb = cb;
      return () => {};
    },
    onGhostState: (cb) => {
      stateCb = cb;
      return () => {};
    },
  };
  w.window = {
    innerWidth: 320,
    innerHeight: 200,
    devicePixelRatio: 1,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    handcontrol: bridge,
  };
  w.document = {
    readyState: 'complete',
    getElementById: (id: string) => (id === 'ghost-canvas' ? canvas : null),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  rafQueue = [];
  (globalThis as unknown as Record<string, unknown>).requestAnimationFrame = (
    cb: (t: number) => void,
  ) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame = vi.fn();
}

describe('ghost-renderer — RAF redraw guard (Bug B)', () => {
  let canvas: FakeCanvas;

  beforeEach(() => {
    vi.resetModules();
    frameCb = null;
    configCb = null;
    stateCb = null;
    canvas = makeFakeCanvas();
    installDom(canvas);
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
  });

  it('skips draw() on RAF ticks when no input has changed since last paint', async () => {
    const mod = await import('../ghost/ghost-renderer');
    mod.__ghostBootstrap();
    expect(frameCb).not.toBeNull();

    // Bootstrap schedules the first RAF tick. currentFrameId starts at 0
    // and lastRenderedFrameId starts at 0 — first tick must NOT draw.
    flushRaf();
    const baseline = (canvas._ctx.clearRect as unknown as { mock: { calls: unknown[] } }).mock
      .calls.length;

    // Push a landmark frame — bumps currentFrameId. Next RAF tick draws once.
    frameCb?.([[[0.1, 0.2]]]);
    flushRaf();
    const afterFrame = (canvas._ctx.clearRect as unknown as { mock: { calls: unknown[] } }).mock
      .calls.length;
    expect(afterFrame).toBe(baseline + 1);

    // Two more RAF ticks without any new frame data — draw must NOT run.
    flushRaf();
    flushRaf();
    expect(
      (canvas._ctx.clearRect as unknown as { mock: { calls: unknown[] } }).mock.calls.length,
    ).toBe(afterFrame);
  });

  it('config update bumps the counter and triggers a single redraw on next tick', async () => {
    const mod = await import('../ghost/ghost-renderer');
    mod.__ghostBootstrap();
    flushRaf();
    const baseline = (canvas._ctx.clearRect as unknown as { mock: { calls: unknown[] } }).mock
      .calls.length;

    expect(configCb).not.toBeNull();
    configCb?.({ showCamera: false, showSkeleton: true, showStateLabel: true, opacity: 0.5 });
    flushRaf();
    expect(
      (canvas._ctx.clearRect as unknown as { mock: { calls: unknown[] } }).mock.calls.length,
    ).toBe(baseline + 1);

    flushRaf();
    flushRaf();
    expect(
      (canvas._ctx.clearRect as unknown as { mock: { calls: unknown[] } }).mock.calls.length,
    ).toBe(baseline + 1);
  });

  it('state update bumps the counter and triggers a single redraw on next tick', async () => {
    const mod = await import('../ghost/ghost-renderer');
    mod.__ghostBootstrap();
    flushRaf();
    const baseline = (canvas._ctx.clearRect as unknown as { mock: { calls: unknown[] } }).mock
      .calls.length;

    expect(stateCb).not.toBeNull();
    stateCb?.('PAUSED');
    flushRaf();
    expect(
      (canvas._ctx.clearRect as unknown as { mock: { calls: unknown[] } }).mock.calls.length,
    ).toBe(baseline + 1);

    flushRaf();
    flushRaf();
    expect(
      (canvas._ctx.clearRect as unknown as { mock: { calls: unknown[] } }).mock.calls.length,
    ).toBe(baseline + 1);
  });
});
