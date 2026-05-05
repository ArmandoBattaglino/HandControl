/**
 * ControlStateService unit tests — `cursor-control-and-state-indicator.md`
 * Step 11 (Blocco 4).
 *
 * Covers:
 *   - getSource() returns the current source (default HAND).
 *   - setSource flips and emits a 'change' event with {source, previous, reason}.
 *   - setSource is idempotent: calling with the current source returns false
 *     and emits NOTHING (idempotency is load-bearing — the renderer's reclaim
 *     handler may fire spuriously and we don't want indicator spam).
 *   - dispose() removes listeners and prevents further changes.
 *
 * No Electron mocks needed — the service is pure (EventEmitter + a string).
 */

import { describe, it, expect, vi } from 'vitest';
import { ControlStateService } from '../control/ControlStateService';

describe('ControlStateService — getSource', () => {
  it('defaults to HAND', () => {
    const svc = new ControlStateService();
    expect(svc.getSource()).toBe('HAND');
  });

  it('reflects the most recent setSource', () => {
    const svc = new ControlStateService();
    svc.setSource('MOUSE', 'auto-detect');
    expect(svc.getSource()).toBe('MOUSE');
    svc.setSource('HAND', 'rpc');
    expect(svc.getSource()).toBe('HAND');
  });
});

describe('ControlStateService — setSource', () => {
  it('returns true on a real change', () => {
    const svc = new ControlStateService();
    expect(svc.setSource('MOUSE', 'auto-detect')).toBe(true);
  });

  it('returns false when source is unchanged (idempotent)', () => {
    const svc = new ControlStateService();
    expect(svc.setSource('HAND', 'noop')).toBe(false); // already HAND
    svc.setSource('MOUSE', 'auto-detect');
    expect(svc.setSource('MOUSE', 'redundant')).toBe(false); // already MOUSE
  });

  it('emits "change" with {source, previous, reason} on a real change', () => {
    const svc = new ControlStateService();
    const cb = vi.fn();
    svc.on('change', cb);
    svc.setSource('MOUSE', 'auto-detect');
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith({
      source: 'MOUSE',
      previous: 'HAND',
      reason: 'auto-detect',
    });
  });

  it('does NOT emit when called with the current source', () => {
    const svc = new ControlStateService();
    const cb = vi.fn();
    svc.on('change', cb);
    svc.setSource('HAND', 'noop'); // already HAND
    expect(cb).not.toHaveBeenCalled();
    svc.setSource('MOUSE', 'auto-detect');
    expect(cb).toHaveBeenCalledTimes(1);
    svc.setSource('MOUSE', 'redundant'); // already MOUSE
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('emits with the correct previous on every transition', () => {
    const svc = new ControlStateService();
    const seen: Array<{ source: string; previous: string; reason: string }> = [];
    svc.on('change', (e: { source: string; previous: string; reason: string }) => {
      seen.push(e);
    });
    svc.setSource('MOUSE', 'auto-detect');
    svc.setSource('HAND', 'rpc');
    svc.setSource('MOUSE', 'auto-detect');
    expect(seen).toEqual([
      { source: 'MOUSE', previous: 'HAND', reason: 'auto-detect' },
      { source: 'HAND', previous: 'MOUSE', reason: 'rpc' },
      { source: 'MOUSE', previous: 'HAND', reason: 'auto-detect' },
    ]);
  });
});

describe('ControlStateService — dispose', () => {
  it('removes listeners and rejects further changes', () => {
    const svc = new ControlStateService();
    const cb = vi.fn();
    svc.on('change', cb);
    svc.dispose();
    expect(svc.setSource('MOUSE', 'after-dispose')).toBe(false);
    expect(cb).not.toHaveBeenCalled();
  });

  it('is idempotent', () => {
    const svc = new ControlStateService();
    svc.dispose();
    svc.dispose();
    // No throw, source still readable.
    expect(svc.getSource()).toBe('HAND');
  });
});
