// HandControl — AppShell ghost:frame-update-from-renderer validation tests
// (SECURITY_AUDIT_V2 LOW-2). The AppShell handler caps the OUTER array at 4
// hands AND structurally validates each landmark via zod before forwarding to
// the ghost. Malformed payloads from a hijacked renderer are dropped silently.
//
// We mirror the same handler shape AppShell.ts uses inline (the schema lives
// alongside the handler) so we can pin the contract down without bootstrapping
// the full AppShell dep graph (whisper, nut-js, electron, etc.).

import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';

// Mirror of the AppShell schema. Keep in sync with src/main/AppShell.ts.
const GhostLandmark = z.tuple([z.number(), z.number()]);
const GhostLandmarksFrame = z.array(z.array(GhostLandmark).max(21)).max(4);

interface FakeGhost {
  pushFrame: ReturnType<typeof vi.fn>;
}

function makeGhost(): FakeGhost {
  return { pushFrame: vi.fn() };
}

function frameHandlerImpl(payload: unknown, ghost: FakeGhost): void {
  const parsed = GhostLandmarksFrame.safeParse(payload);
  if (!parsed.success) return;
  ghost.pushFrame(parsed.data);
}

describe('ghost:frame-update-from-renderer (SECURITY_AUDIT_V2 LOW-2)', () => {
  it('valid 1-hand frame with 21 [x,y] landmarks → forwarded to ghost', () => {
    const ghost = makeGhost();
    const hand = Array.from({ length: 21 }, (_, i) => [i / 21, i / 42] as [number, number]);
    frameHandlerImpl([hand], ghost);
    expect(ghost.pushFrame).toHaveBeenCalledTimes(1);
    expect(ghost.pushFrame.mock.calls[0]![0]).toHaveLength(1);
  });

  it('valid 2-hand frame → forwarded', () => {
    const ghost = makeGhost();
    const hand = Array.from({ length: 21 }, (_, i) => [i / 21, i / 42] as [number, number]);
    frameHandlerImpl([hand, hand], ghost);
    expect(ghost.pushFrame).toHaveBeenCalledTimes(1);
  });

  it('empty outer array (no hands) → forwarded (still valid)', () => {
    const ghost = makeGhost();
    frameHandlerImpl([], ghost);
    expect(ghost.pushFrame).toHaveBeenCalledTimes(1);
  });

  it('non-array payload → dropped silently', () => {
    const ghost = makeGhost();
    frameHandlerImpl({ not: 'an array' }, ghost);
    frameHandlerImpl(null, ghost);
    frameHandlerImpl(undefined, ghost);
    frameHandlerImpl('string', ghost);
    frameHandlerImpl(42, ghost);
    expect(ghost.pushFrame).not.toHaveBeenCalled();
  });

  it('malformed landmark (string in place of number) → dropped silently', () => {
    const ghost = makeGhost();
    const bogusHand = [['not', 'numbers']];
    frameHandlerImpl([bogusHand], ghost);
    expect(ghost.pushFrame).not.toHaveBeenCalled();
  });

  it('landmark with wrong tuple arity (1 number) → dropped silently', () => {
    const ghost = makeGhost();
    const bogusHand = [[0.5]];
    frameHandlerImpl([bogusHand], ghost);
    expect(ghost.pushFrame).not.toHaveBeenCalled();
  });

  it('landmark with wrong tuple arity (3 numbers) → dropped silently', () => {
    const ghost = makeGhost();
    const bogusHand = [[0.5, 0.5, 0.5]];
    frameHandlerImpl([bogusHand], ghost);
    expect(ghost.pushFrame).not.toHaveBeenCalled();
  });

  it('too many hands (>4) → dropped silently', () => {
    const ghost = makeGhost();
    const hand = Array.from({ length: 21 }, (_, i) => [i / 21, i / 42] as [number, number]);
    frameHandlerImpl([hand, hand, hand, hand, hand], ghost);
    expect(ghost.pushFrame).not.toHaveBeenCalled();
  });

  it('too many landmarks per hand (>21) → dropped silently', () => {
    const ghost = makeGhost();
    const tooManyLandmarks = Array.from({ length: 22 }, (_, i) => [i / 22, i / 44] as [number, number]);
    frameHandlerImpl([tooManyLandmarks], ghost);
    expect(ghost.pushFrame).not.toHaveBeenCalled();
  });

  it('hijacked-renderer flood — gigantic inner array → dropped silently', () => {
    const ghost = makeGhost();
    // Simulate the LOW-2 attack scenario: arbitrarily large inner buffer.
    const hugeHand = Array.from({ length: 100_000 }, () => [0, 0] as [number, number]);
    frameHandlerImpl([hugeHand], ghost);
    expect(ghost.pushFrame).not.toHaveBeenCalled();
  });

  it('hand entry is not an array → dropped silently', () => {
    const ghost = makeGhost();
    frameHandlerImpl(['not-an-array'], ghost);
    frameHandlerImpl([42], ghost);
    frameHandlerImpl([{ fake: 'object' }], ghost);
    expect(ghost.pushFrame).not.toHaveBeenCalled();
  });

});
