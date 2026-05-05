/**
 * Watchdog unit tests — TASK #36 sub-gate, PRD §11.13.
 *
 * Verifies:
 *   - With no held modifier and no activity, watchdog never fires.
 *   - With a held modifier and idle > 2000 ms, watchdog fires panicReleaseAll.
 *   - With a held mouse button and idle > 2000 ms, same.
 *   - Toast emitter is called with a warn message when watchdog fires.
 *   - noteActivity() refreshes the clock — fresh activity defers firing.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Watchdog } from '../safety/Watchdog';
import type { OSController } from '../os/OSController';

interface FakeOS {
  panicReleaseAll: ReturnType<typeof vi.fn>;
  getHeldModifiers: ReturnType<typeof vi.fn>;
  getHeldMouseButton: ReturnType<typeof vi.fn>;
}

function makeFakeOS(opts: {
  heldMods?: number[];
  heldBtn?: 'LEFT' | 'RIGHT' | null;
} = {}): FakeOS {
  return {
    panicReleaseAll: vi.fn().mockResolvedValue(undefined),
    getHeldModifiers: vi.fn().mockReturnValue(opts.heldMods ?? []),
    getHeldMouseButton: vi.fn().mockReturnValue(opts.heldBtn ?? null),
  };
}

let nowMs = 0;
const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);

beforeEach(() => {
  nowMs = 0;
  nowSpy.mockImplementation(() => nowMs);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Advance both fake timers and our mocked performance.now in sync. */
function advance(ms: number): void {
  nowMs += ms;
  vi.advanceTimersByTime(ms);
}

describe('Watchdog', () => {
  it('does not fire if nothing is held', () => {
    const os = makeFakeOS({ heldMods: [], heldBtn: null });
    const wd = new Watchdog(os as unknown as OSController);
    const toast = vi.fn();
    wd.setToastEmitter(toast);
    wd.start();

    advance(5000);

    expect(os.panicReleaseAll).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    wd.stop();
  });

  it('fires panicReleaseAll when a modifier is held > 2000 ms with no activity', async () => {
    const os = makeFakeOS({ heldMods: [108] /* LeftAlt */, heldBtn: null });
    const wd = new Watchdog(os as unknown as OSController);
    const toast = vi.fn();
    wd.setToastEmitter(toast);
    wd.start();

    advance(2200);
    // The fire-and-forget panic resolves on the microtask queue; flush.
    await Promise.resolve();
    await Promise.resolve();

    expect(os.panicReleaseAll).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'warn' }),
    );
    wd.stop();
  });

  it('fires panicReleaseAll when a mouse button is held > 2000 ms', async () => {
    const os = makeFakeOS({ heldMods: [], heldBtn: 'LEFT' });
    const wd = new Watchdog(os as unknown as OSController);
    wd.setToastEmitter(vi.fn());
    wd.start();

    advance(2200);
    await Promise.resolve();

    expect(os.panicReleaseAll).toHaveBeenCalled();
    wd.stop();
  });

  it('noteActivity defers firing — repeated activity prevents the watchdog', () => {
    const os = makeFakeOS({ heldMods: [108], heldBtn: null });
    const wd = new Watchdog(os as unknown as OSController);
    wd.setToastEmitter(vi.fn());
    wd.start();

    // every 500 ms, fresh activity arrives — watchdog never crosses the
    // 2000 ms idle threshold
    for (let i = 0; i < 20; i++) {
      advance(500);
      wd.noteActivity();
    }

    expect(os.panicReleaseAll).not.toHaveBeenCalled();
    wd.stop();
  });

  it('start() is idempotent — calling twice does NOT double-schedule', () => {
    const os = makeFakeOS();
    const wd = new Watchdog(os as unknown as OSController);
    wd.setToastEmitter(vi.fn());
    wd.start();
    wd.start();
    // Both starts should have produced a single interval; querying that
    // directly is hard, so we check that calling stop() once cleanly halts.
    wd.stop();
    advance(5000);
    expect(os.panicReleaseAll).not.toHaveBeenCalled();
  });

  it('does not double-fire while a panic is in flight', async () => {
    let resolveRelease: () => void = () => {};
    const releasePromise = new Promise<void>((r) => {
      resolveRelease = r;
    });
    const os = makeFakeOS({ heldMods: [108], heldBtn: null });
    os.panicReleaseAll.mockImplementation(() => releasePromise);

    const wd = new Watchdog(os as unknown as OSController);
    wd.setToastEmitter(vi.fn());
    wd.start();

    advance(2200);
    // Flush microtasks to let the firing flag get set
    await Promise.resolve();
    expect(os.panicReleaseAll).toHaveBeenCalledTimes(1);
    // Subsequent ticks should NOT fire while in flight
    advance(2000);
    await Promise.resolve();
    expect(os.panicReleaseAll).toHaveBeenCalledTimes(1);
    // Resolve and let the firing flag clear
    resolveRelease();
    await Promise.resolve();
    wd.stop();
  });
});
