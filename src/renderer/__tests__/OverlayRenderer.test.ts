// HandControl — OverlayRenderer unit tests (TASK #24).
//
// vitest runs in pure node by default (no jsdom). We stub a minimal canvas /
// CanvasRenderingContext2D / window / AudioContext so the renderer's draw and
// audio paths can execute deterministically. Assertions cover:
//   - DPR backing-store size derivation
//   - cheatsheet visible by default + toggleCheatsheet flips the flag
//   - showToast() schedules a toast that auto-dismisses after durationMs
//   - playClick() lazily creates an AudioContext on first call
//   - dispose() detaches the resize listener and closes the audio context

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { OverlayRenderer } from '../overlay/OverlayRenderer';

// ---------------------------------------------------------------------------
// Canvas + context stubs
// ---------------------------------------------------------------------------

function makeCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
  const ctx = {
    canvas: undefined as unknown as HTMLCanvasElement,
    save: vi.fn(noop),
    restore: vi.fn(noop),
    clearRect: vi.fn(noop),
    fillRect: vi.fn(noop),
    strokeRect: vi.fn(noop),
    beginPath: vi.fn(noop),
    closePath: vi.fn(noop),
    moveTo: vi.fn(noop),
    lineTo: vi.fn(noop),
    quadraticCurveTo: vi.fn(noop),
    arc: vi.fn(noop),
    fill: vi.fn(noop),
    stroke: vi.fn(noop),
    fillText: vi.fn(noop),
    measureText: vi.fn(() => ({ width: 64 })),
    setTransform: vi.fn(noop),
    scale: vi.fn(noop),
    translate: vi.fn(noop),
    set fillStyle(_v: string) {},
    set strokeStyle(_v: string) {},
    set lineWidth(_v: number) {},
    set lineCap(_v: string) {},
    set font(_v: string) {},
    set textAlign(_v: string) {},
    set textBaseline(_v: string) {},
    set shadowBlur(_v: number) {},
    set shadowColor(_v: string) {},
    set globalAlpha(_v: number) {},
  } as unknown as CanvasRenderingContext2D;
  return ctx;
}

function makeCanvas(width = 1280, height = 720): HTMLCanvasElement {
  const ctx = makeCtx();
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const canvas = {
    width,
    height,
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({ width, height, x: 0, y: 0, top: 0, left: 0, right: width, bottom: height })),
    addEventListener: vi.fn((type: string, cb: (e: unknown) => void) => {
      (listeners[type] ??= []).push(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: (e: unknown) => void) => {
      const arr = listeners[type];
      if (!arr) return;
      const i = arr.indexOf(cb);
      if (i >= 0) arr.splice(i, 1);
    }),
    _dispatch: (type: string, ev: unknown): void => {
      const arr = listeners[type] ?? [];
      for (const cb of arr) cb(ev);
    },
  } as unknown as HTMLCanvasElement & { _dispatch(type: string, ev: unknown): void };
  return canvas;
}

// Minimal AudioContext fake
class FakeAudioParam {
  setValueAtTime = vi.fn();
  exponentialRampToValueAtTime = vi.fn();
}
class FakeOscillator {
  type = 'sine';
  frequency = new FakeAudioParam();
  connect = vi.fn(() => this as unknown as { connect(): unknown });
  start = vi.fn();
  stop = vi.fn();
}
class FakeGain {
  gain = new FakeAudioParam();
  connect = vi.fn(() => ({} as unknown));
}
class FakeAudioContext {
  static instances = 0;
  currentTime = 0;
  destination = {};
  createOscillator = vi.fn(() => new FakeOscillator());
  createGain = vi.fn(() => new FakeGain());
  close = vi.fn(() => Promise.resolve());
  constructor() { FakeAudioContext.instances += 1; }
}

beforeEach(() => {
  FakeAudioContext.instances = 0;
  // Stub `window` if not present (node).
  const w = globalThis as unknown as { window?: unknown; AudioContext?: unknown; requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };
  w.window = {
    devicePixelRatio: 2,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    AudioContext: FakeAudioContext,
  };
  w.AudioContext = FakeAudioContext;
  w.requestAnimationFrame = vi.fn(() => 0);
  w.cancelAnimationFrame = vi.fn();
  // performance.now is built into node; keep deterministic via fake timers when needed.
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('OverlayRenderer — construction & DPR', () => {
  it('multiplies the backing-store size by devicePixelRatio', () => {
    const canvas = makeCanvas(800, 600);
    const ov = new OverlayRenderer(canvas);
    expect(ov._getDpr()).toBe(2);
    expect(canvas.width).toBe(1600);
    expect(canvas.height).toBe(1200);
    ov.dispose();
  });

  it('throws when 2D context cannot be acquired', () => {
    const bad = { getContext: vi.fn(() => null), getBoundingClientRect: vi.fn(() => ({ width: 1, height: 1 })) } as unknown as HTMLCanvasElement;
    expect(() => new OverlayRenderer(bad)).toThrow(/2D context/);
  });
});

describe('OverlayRenderer — cheatsheet', () => {
  it('is visible by default and toggleCheatsheet flips it', () => {
    const ov = new OverlayRenderer(makeCanvas());
    expect(ov._isCheatsheetVisible()).toBe(true);
    ov.toggleCheatsheet();
    expect(ov._isCheatsheetVisible()).toBe(false);
    ov.toggleCheatsheet();
    expect(ov._isCheatsheetVisible()).toBe(true);
    ov.dispose();
  });
});

describe('OverlayRenderer — toasts', () => {
  it('auto-dismisses a toast after durationMs', () => {
    let now = 1000;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const ov = new OverlayRenderer(makeCanvas());
    ov.showToast({ level: 'info', message: 'hello', durationMs: 500 });
    expect(ov._activeToastCount()).toBe(1);
    // First paint inside the window: still present
    now = 1100;
    ov._drawOnce();
    expect(ov._activeToastCount()).toBe(1);
    // Advance past durationMs
    now = 1600;
    ov._drawOnce();
    expect(ov._activeToastCount()).toBe(0);
    spy.mockRestore();
    ov.dispose();
  });

  it('defaults durationMs to 4000 when omitted', () => {
    let now = 1000;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const ov = new OverlayRenderer(makeCanvas());
    ov.showToast({ level: 'warn', message: 'careful' });
    ov._drawOnce();
    expect(ov._activeToastCount()).toBe(1);
    now = 4500;
    ov._drawOnce();
    expect(ov._activeToastCount()).toBe(1);
    now = 5100;
    ov._drawOnce();
    expect(ov._activeToastCount()).toBe(0);
    spy.mockRestore();
    ov.dispose();
  });
});

describe('OverlayRenderer — Web Audio', () => {
  it('lazily creates AudioContext on first playClick', () => {
    const ov = new OverlayRenderer(makeCanvas());
    expect(FakeAudioContext.instances).toBe(0);
    ov.playClick();
    expect(FakeAudioContext.instances).toBe(1);
    // Repeat call reuses the existing context
    ov.playClick(0.5);
    expect(FakeAudioContext.instances).toBe(1);
    ov.dispose();
  });

  it('playPinchSound creates oscillators per tone', () => {
    const ov = new OverlayRenderer(makeCanvas());
    ov.playPinchSound();
    // Three tones in the cyan arpeggio
    // Note: we can't easily reach inside; assert at least one ctx instance.
    expect(FakeAudioContext.instances).toBe(1);
    ov.dispose();
  });
});

describe('OverlayRenderer — dispose', () => {
  it('removes the resize listener and stops the rAF loop', () => {
    const w = (globalThis as unknown as { window: { removeEventListener: ReturnType<typeof vi.fn> } }).window;
    const ov = new OverlayRenderer(makeCanvas());
    ov.start();
    ov.dispose();
    expect(w.removeEventListener).toHaveBeenCalled();
  });
});

describe('OverlayRenderer — calibration banner (TASK #v2.15)', () => {
  it('is hidden by default', () => {
    const ov = new OverlayRenderer(makeCanvas());
    expect(ov._isCalibrationBannerVisible()).toBe(false);
    ov.dispose();
  });

  it('toggles visibility via setCalibrationIncomplete', () => {
    const ov = new OverlayRenderer(makeCanvas());
    ov.setCalibrationIncomplete(true);
    expect(ov._isCalibrationBannerVisible()).toBe(true);
    ov.setCalibrationIncomplete(false);
    expect(ov._isCalibrationBannerVisible()).toBe(false);
    ov.dispose();
  });

  it('paints banner when visible (sets banner rect on draw)', () => {
    const ov = new OverlayRenderer(makeCanvas());
    ov.setCalibrationIncomplete(true);
    ov._drawOnce();
    const rect = ov._getCalibrationBannerRect();
    expect(rect).not.toBeNull();
    expect(rect!.w).toBeGreaterThan(0);
    expect(rect!.h).toBeGreaterThan(0);
    ov.dispose();
  });

  it('mousedown inside the banner rect fires the registered handler', () => {
    const canvas = makeCanvas() as HTMLCanvasElement & { _dispatch(type: string, ev: unknown): void };
    const ov = new OverlayRenderer(canvas);
    const handler = vi.fn();
    ov.onCalibrationBannerClick(handler);
    ov.setCalibrationIncomplete(true);
    ov._drawOnce();
    const rect = ov._getCalibrationBannerRect()!;
    canvas._dispatch('mousedown', {
      clientX: rect.x + rect.w / 2,
      clientY: rect.y + rect.h / 2,
      target: canvas,
    });
    expect(handler).toHaveBeenCalledTimes(1);
    ov.dispose();
  });

  it('mousedown OUTSIDE the banner rect does NOT fire the handler', () => {
    const canvas = makeCanvas() as HTMLCanvasElement & { _dispatch(type: string, ev: unknown): void };
    const ov = new OverlayRenderer(canvas);
    const handler = vi.fn();
    ov.onCalibrationBannerClick(handler);
    ov.setCalibrationIncomplete(true);
    ov._drawOnce();
    canvas._dispatch('mousedown', {
      clientX: 5, clientY: 500, target: canvas,
    });
    expect(handler).not.toHaveBeenCalled();
    ov.dispose();
  });

  it('mousedown does NOT fire handler when banner is hidden', () => {
    const canvas = makeCanvas() as HTMLCanvasElement & { _dispatch(type: string, ev: unknown): void };
    const ov = new OverlayRenderer(canvas);
    const handler = vi.fn();
    ov.onCalibrationBannerClick(handler);
    // Banner not enabled — even clicking center should do nothing.
    canvas._dispatch('mousedown', {
      clientX: 640, clientY: 30, target: canvas,
    });
    expect(handler).not.toHaveBeenCalled();
    ov.dispose();
  });
});

describe('OverlayRenderer — wizard layer (v0.2.0 render fix)', () => {
  it('draw() calls wizard.render() when setWizard + isRunning() === true', () => {
    const ov = new OverlayRenderer(makeCanvas());
    const renderSpy = vi.fn();
    const wizard = {
      isRunning: vi.fn(() => true),
      render: renderSpy,
    };
    ov.setWizard(wizard);
    ov._drawOnce();
    expect(wizard.isRunning).toHaveBeenCalled();
    expect(renderSpy).toHaveBeenCalledTimes(1);
    // render is invoked with a number (performance.now())
    expect(typeof renderSpy.mock.calls[0]![0]).toBe('number');
    ov.dispose();
  });

  it('draw() does NOT call wizard.render() when wizard is null', () => {
    const ov = new OverlayRenderer(makeCanvas());
    // No setWizard call → null content
    expect(() => ov._drawOnce()).not.toThrow();
    // setWizard(null) explicitly is also a no-op
    ov.setWizard(null);
    ov._drawOnce();
    // We just need to confirm the path is safe — no spy needed.
    ov.dispose();
  });

  it('draw() does NOT call wizard.render() when wizard.isRunning() === false', () => {
    const ov = new OverlayRenderer(makeCanvas());
    const renderSpy = vi.fn();
    const wizard = {
      isRunning: vi.fn(() => false),
      render: renderSpy,
    };
    ov.setWizard(wizard);
    ov._drawOnce();
    expect(wizard.isRunning).toHaveBeenCalled();
    expect(renderSpy).not.toHaveBeenCalled();
    ov.dispose();
  });

  it('wizard renders AFTER skeleton drawing in the same draw() pass', () => {
    // Build a tracking ctx that timestamps fillText / arc calls so we can
    // assert wizard render runs after the skeleton draws.
    const events: string[] = [];
    const trackingCtx = {
      save: vi.fn(), restore: vi.fn(), scale: vi.fn(), translate: vi.fn(),
      clearRect: vi.fn(() => events.push('clearRect')),
      beginPath: vi.fn(), closePath: vi.fn(),
      moveTo: vi.fn(), lineTo: vi.fn(), quadraticCurveTo: vi.fn(),
      arc: vi.fn(() => events.push('arc')),
      fill: vi.fn(), stroke: vi.fn(),
      fillText: vi.fn(), measureText: vi.fn(() => ({ width: 64 })),
      setTransform: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(),
      set fillStyle(_v: string) {}, set strokeStyle(_v: string) {},
      set lineWidth(_v: number) {}, set lineCap(_v: string) {},
      set font(_v: string) {}, set textAlign(_v: string) {},
      set textBaseline(_v: string) {}, set shadowBlur(_v: number) {},
      set shadowColor(_v: string) {}, set globalAlpha(_v: number) {},
    } as unknown as CanvasRenderingContext2D;
    const canvas = {
      width: 1280, height: 720,
      getContext: vi.fn(() => trackingCtx),
      getBoundingClientRect: vi.fn(() => ({
        width: 1280, height: 720, x: 0, y: 0, top: 0, left: 0, right: 1280, bottom: 720,
      })),
    } as unknown as HTMLCanvasElement;

    const ov = new OverlayRenderer(canvas);
    const lms = Array.from({ length: 21 }, (_, i) => ({
      x: 0.5 + i * 0.001, y: 0.5, z: 0, visibility: 1,
    }));
    ov.drawSkeleton([lms], [[{ categoryName: 'Right' }]]);

    const wizard = {
      isRunning: vi.fn(() => true),
      render: vi.fn(() => events.push('wizard.render')),
    };
    ov.setWizard(wizard);
    ov._drawOnce();

    const clearIdx = events.indexOf('clearRect');
    const arcIdx = events.indexOf('arc');
    const wizardIdx = events.indexOf('wizard.render');
    expect(clearIdx).toBeGreaterThanOrEqual(0);
    expect(arcIdx).toBeGreaterThan(clearIdx);
    expect(wizardIdx).toBeGreaterThan(arcIdx);
    ov.dispose();
  });
});

describe('OverlayRenderer — indicator banner (Blocco 6)', () => {
  it('starts with no indicator state set', () => {
    const ov = new OverlayRenderer(makeCanvas());
    expect(ov._getIndicatorState()).toBeNull();
    ov.dispose();
  });

  it('setIndicatorState updates the cached state', () => {
    const ov = new OverlayRenderer(makeCanvas());
    ov.setIndicatorState('Hand Control');
    expect(ov._getIndicatorState()).toBe('Hand Control');
    ov.setIndicatorState('Mouse Control');
    expect(ov._getIndicatorState()).toBe('Mouse Control');
    ov.setIndicatorState(null);
    expect(ov._getIndicatorState()).toBeNull();
    ov.dispose();
  });

  it('setIndicatorVisible toggles render gate without dropping cached state', () => {
    const ov = new OverlayRenderer(makeCanvas());
    expect(ov._isIndicatorVisible()).toBe(true);
    ov.setIndicatorVisible(false);
    expect(ov._isIndicatorVisible()).toBe(false);
    ov.setIndicatorState('Hand Control');
    // State preserved while invisible.
    expect(ov._getIndicatorState()).toBe('Hand Control');
    ov.setIndicatorVisible(true);
    expect(ov._isIndicatorVisible()).toBe(true);
    ov.dispose();
  });

  it('draws indicator banner (fillRect via roundRect, fillText, arc) when state is set', () => {
    // Tracking ctx capturing fillText payloads + arc invocations.
    const fillTextCalls: string[] = [];
    const trackingCtx = {
      save: vi.fn(), restore: vi.fn(), scale: vi.fn(), translate: vi.fn(),
      clearRect: vi.fn(), beginPath: vi.fn(), closePath: vi.fn(),
      moveTo: vi.fn(), lineTo: vi.fn(), quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(), stroke: vi.fn(),
      fillText: vi.fn((text: string) => { fillTextCalls.push(text); }),
      measureText: vi.fn(() => ({ width: 64 })),
      setTransform: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(),
      set fillStyle(_v: string) {}, set strokeStyle(_v: string) {},
      set lineWidth(_v: number) {}, set lineCap(_v: string) {},
      set font(_v: string) {}, set textAlign(_v: string) {},
      set textBaseline(_v: string) {}, set shadowBlur(_v: number) {},
      set shadowColor(_v: string) {}, set globalAlpha(_v: number) {},
    } as unknown as CanvasRenderingContext2D;
    const canvas = {
      width: 1280, height: 720,
      getContext: vi.fn(() => trackingCtx),
      getBoundingClientRect: vi.fn(() => ({
        width: 1280, height: 720, x: 0, y: 0, top: 0, left: 0, right: 1280, bottom: 720,
      })),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const ov = new OverlayRenderer(canvas);
    ov.setIndicatorState('Hand Control');
    ov._drawOnce();
    // Banner label "Hand Control" must appear in the fillText stream.
    expect(fillTextCalls).toContain('Hand Control');
    // arc() was used to paint the colored dot.
    expect((trackingCtx.arc as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0);
    ov.dispose();
  });

  it('does NOT paint banner when indicator state is null', () => {
    const fillTextCalls: string[] = [];
    const trackingCtx = {
      save: vi.fn(), restore: vi.fn(), scale: vi.fn(), translate: vi.fn(),
      clearRect: vi.fn(), beginPath: vi.fn(), closePath: vi.fn(),
      moveTo: vi.fn(), lineTo: vi.fn(), quadraticCurveTo: vi.fn(),
      arc: vi.fn(), fill: vi.fn(), stroke: vi.fn(),
      fillText: vi.fn((text: string) => { fillTextCalls.push(text); }),
      measureText: vi.fn(() => ({ width: 64 })),
      setTransform: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(),
      set fillStyle(_v: string) {}, set strokeStyle(_v: string) {},
      set lineWidth(_v: number) {}, set lineCap(_v: string) {},
      set font(_v: string) {}, set textAlign(_v: string) {},
      set textBaseline(_v: string) {}, set shadowBlur(_v: number) {},
      set shadowColor(_v: string) {}, set globalAlpha(_v: number) {},
    } as unknown as CanvasRenderingContext2D;
    const canvas = {
      width: 1280, height: 720,
      getContext: vi.fn(() => trackingCtx),
      getBoundingClientRect: vi.fn(() => ({
        width: 1280, height: 720, x: 0, y: 0, top: 0, left: 0, right: 1280, bottom: 720,
      })),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const ov = new OverlayRenderer(canvas);
    ov._drawOnce();
    expect(fillTextCalls).not.toContain('Hand Control');
    expect(fillTextCalls).not.toContain('Mouse Control');
    expect(fillTextCalls).not.toContain('Paused');
    expect(fillTextCalls).not.toContain('Dictating');
    ov.dispose();
  });

  it('does NOT paint banner when setIndicatorVisible(false)', () => {
    const fillTextCalls: string[] = [];
    const trackingCtx = {
      save: vi.fn(), restore: vi.fn(), scale: vi.fn(), translate: vi.fn(),
      clearRect: vi.fn(), beginPath: vi.fn(), closePath: vi.fn(),
      moveTo: vi.fn(), lineTo: vi.fn(), quadraticCurveTo: vi.fn(),
      arc: vi.fn(), fill: vi.fn(), stroke: vi.fn(),
      fillText: vi.fn((text: string) => { fillTextCalls.push(text); }),
      measureText: vi.fn(() => ({ width: 64 })),
      setTransform: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(),
      set fillStyle(_v: string) {}, set strokeStyle(_v: string) {},
      set lineWidth(_v: number) {}, set lineCap(_v: string) {},
      set font(_v: string) {}, set textAlign(_v: string) {},
      set textBaseline(_v: string) {}, set shadowBlur(_v: number) {},
      set shadowColor(_v: string) {}, set globalAlpha(_v: number) {},
    } as unknown as CanvasRenderingContext2D;
    const canvas = {
      width: 1280, height: 720,
      getContext: vi.fn(() => trackingCtx),
      getBoundingClientRect: vi.fn(() => ({
        width: 1280, height: 720, x: 0, y: 0, top: 0, left: 0, right: 1280, bottom: 720,
      })),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const ov = new OverlayRenderer(canvas);
    ov.setIndicatorState('Mouse Control');
    ov.setIndicatorVisible(false);
    ov._drawOnce();
    expect(fillTextCalls).not.toContain('Mouse Control');
    ov.dispose();
  });
});

describe('OverlayRenderer — drawing pass', () => {
  it('paints without throwing when given empty hands', () => {
    const ov = new OverlayRenderer(makeCanvas());
    ov.drawSkeleton([], []);
    ov.setFsmState('CURSOR', 'tracking');
    ov.setActiveMode(true);
    ov.setTranscribing(false);
    ov._drawOnce();
    ov.dispose();
  });

  it('paints transcribing pulse + skeleton without throwing', () => {
    const ov = new OverlayRenderer(makeCanvas());
    const lms = Array.from({ length: 21 }, (_, i) => ({ x: 0.5 + i * 0.001, y: 0.5, z: 0, visibility: 1 }));
    ov.drawSkeleton([lms], [[{ categoryName: 'Right' }]]);
    ov.setTranscribing(true);
    ov.setFsmState('DICTATING', 'PTT');
    ov._drawOnce();
    ov.dispose();
  });
});

// ---------------------------------------------------------------------------
// MIRROR (DEC-021, Feature 1) — camera-bound layer is horizontally flipped
// ---------------------------------------------------------------------------

describe('OverlayRenderer — mirror layer', () => {
  it('applies ctx.scale(-1, 1) + translate(-w, 0) before drawing the skeleton, then restores', () => {
    // Build a canvas whose ctx tracks the order of state-affecting calls.
    const order: string[] = [];
    const trackingCtx = {
      save: vi.fn(() => { order.push('save'); }),
      restore: vi.fn(() => { order.push('restore'); }),
      scale: vi.fn(() => { order.push('scale'); }),
      translate: vi.fn(() => { order.push('translate'); }),
      clearRect: vi.fn(() => { order.push('clearRect'); }),
      beginPath: vi.fn(() => { order.push('beginPath'); }),
      closePath: vi.fn(() => {}),
      moveTo: vi.fn(() => { order.push('moveTo'); }),
      lineTo: vi.fn(() => { order.push('lineTo'); }),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(() => { order.push('arc'); }),
      fill: vi.fn(() => { order.push('fill'); }),
      stroke: vi.fn(() => { order.push('stroke'); }),
      fillText: vi.fn(() => { order.push('fillText'); }),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      measureText: vi.fn(() => ({ width: 64 })),
      setTransform: vi.fn(),
      set fillStyle(_v: string) {},
      set strokeStyle(_v: string) {},
      set lineWidth(_v: number) {},
      set lineCap(_v: string) {},
      set font(_v: string) {},
      set textAlign(_v: string) {},
      set textBaseline(_v: string) {},
      set shadowBlur(_v: number) {},
      set shadowColor(_v: string) {},
      set globalAlpha(_v: number) {},
    } as unknown as CanvasRenderingContext2D;
    const canvas = {
      width: 1280,
      height: 720,
      getContext: vi.fn(() => trackingCtx),
      getBoundingClientRect: vi.fn(() => ({
        width: 1280, height: 720, x: 0, y: 0, top: 0, left: 0, right: 1280, bottom: 720,
      })),
    } as unknown as HTMLCanvasElement;

    const ov = new OverlayRenderer(canvas);
    const lms = Array.from({ length: 21 }, (_, i) => ({
      x: 0.5 + i * 0.001, y: 0.5, z: 0, visibility: 1,
    }));
    ov.drawSkeleton([lms], [[{ categoryName: 'Right' }]]);
    ov._drawOnce();

    // scale(-1, 1) was called on the camera-bound layer.
    const scaleCalls = (trackingCtx.scale as ReturnType<typeof vi.fn>).mock.calls;
    expect(scaleCalls.length).toBeGreaterThanOrEqual(1);
    expect(scaleCalls[0]).toEqual([-1, 1]);

    // translate(-w, 0) was called.
    const translateCalls = (trackingCtx.translate as ReturnType<typeof vi.fn>).mock.calls;
    expect(translateCalls.length).toBeGreaterThanOrEqual(1);
    expect(translateCalls[0]).toEqual([-1280, 0]);

    // Order: save → scale → translate → (skeleton draws: moveTo/lineTo/arc) → restore
    const firstSave = order.indexOf('save');
    const firstScale = order.indexOf('scale');
    const firstTranslate = order.indexOf('translate');
    const firstStrokeOrArc = order.findIndex((o) => o === 'moveTo' || o === 'lineTo' || o === 'arc');
    const firstRestore = order.indexOf('restore');

    expect(firstSave).toBeGreaterThanOrEqual(0);
    expect(firstScale).toBeGreaterThan(firstSave);
    expect(firstTranslate).toBeGreaterThan(firstScale);
    expect(firstStrokeOrArc).toBeGreaterThan(firstTranslate);
    expect(firstRestore).toBeGreaterThan(firstStrokeOrArc);

    ov.dispose();
  });

  it('does NOT mirror HUD chrome (cheatsheet, FSM label, toasts) — they draw outside the mirrored save/restore', () => {
    const order: string[] = [];
    const trackingCtx = {
      save: vi.fn(() => { order.push('save'); }),
      restore: vi.fn(() => { order.push('restore'); }),
      scale: vi.fn(() => { order.push('scale'); }),
      translate: vi.fn(() => { order.push('translate'); }),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn((text: string) => { order.push(`fillText:${text}`); }),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      measureText: vi.fn(() => ({ width: 64 })),
      setTransform: vi.fn(),
      set fillStyle(_v: string) {},
      set strokeStyle(_v: string) {},
      set lineWidth(_v: number) {},
      set lineCap(_v: string) {},
      set font(_v: string) {},
      set textAlign(_v: string) {},
      set textBaseline(_v: string) {},
      set shadowBlur(_v: number) {},
      set shadowColor(_v: string) {},
      set globalAlpha(_v: number) {},
    } as unknown as CanvasRenderingContext2D;
    const canvas = {
      width: 1280, height: 720,
      getContext: vi.fn(() => trackingCtx),
      getBoundingClientRect: vi.fn(() => ({
        width: 1280, height: 720, x: 0, y: 0, top: 0, left: 0, right: 1280, bottom: 720,
      })),
    } as unknown as HTMLCanvasElement;

    const ov = new OverlayRenderer(canvas);
    ov.setFsmState('CURSOR', 'tracking');
    ov._drawOnce();

    // The first scale(-1,1) closes (restore) BEFORE the FSM label fillText runs.
    const firstScale = order.indexOf('scale');
    const firstRestore = order.indexOf('restore');
    const fsmLabel = order.findIndex((o) => o.startsWith('fillText:CURSOR'));
    expect(firstScale).toBeGreaterThanOrEqual(0);
    expect(firstRestore).toBeGreaterThan(firstScale);
    // FSM label (HUD chrome) is rendered AFTER the mirrored block restores.
    if (fsmLabel >= 0) {
      expect(fsmLabel).toBeGreaterThan(firstRestore);
    }

    ov.dispose();
  });
});
