/**
 * SettingsStore unit tests — TASK #42 sub-gate, PRD §11.15.
 *
 * Mocks `electron-store` so we don't touch real disk. Verifies:
 *   - get() returns DEFAULT_SETTINGS when the underlying store is empty
 *   - update(patch) shallow-merges + deep-merges filter, persists, fires listeners
 *   - onChange listeners receive the FULL settings object after a write
 *   - unsubscribe() removes the listener
 *   - listener exceptions don't block other listeners
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { storeBackend } = vi.hoisted(() => {
  const backend: { data: Record<string, unknown> } = { data: {} };
  return { storeBackend: backend };
});

vi.mock('electron-store', () => {
  return {
    default: class FakeStore {
      private data: Record<string, unknown>;
      constructor(opts?: { defaults?: Record<string, unknown> }) {
        this.data = { ...(opts?.defaults ?? {}), ...storeBackend.data };
        // Mirror writes back to the shared backend so multiple instances
        // see each other (matches electron-store's on-disk persistence).
        storeBackend.data = this.data;
      }
      get store(): Record<string, unknown> {
        return this.data;
      }
      set(obj: Record<string, unknown>): void {
        this.data = { ...obj };
        storeBackend.data = this.data;
      }
    },
  };
});

import { SettingsStore, DEFAULT_SETTINGS } from '../settings/SettingsStore';

beforeEach(() => {
  storeBackend.data = {};
});

describe('SettingsStore.get', () => {
  it('returns DEFAULT_SETTINGS on a fresh store', () => {
    const ss = new SettingsStore();
    const s = ss.get();
    expect(s).toEqual(DEFAULT_SETTINGS);
  });

  it('exposes the new v2 fields with their documented defaults on first read', () => {
    const ss = new SettingsStore();
    const s = ss.get();
    expect(s.schemaVersion).toBe(2);
    expect(s.calibration).toBeNull();
    expect(s.calibrationCompleted).toBe(false);
    expect(s.autoLaunchAtLogin).toBe(false);
    expect(s.bindingProfiles).toHaveLength(1);
    expect(s.bindingProfiles[0]?.id).toBe(s.activeProfileId);
    expect(s.cursorFeedback.enabled).toBe(true);
    expect(s.ghostOverlay.enabled).toBe(true);
  });

  it('merges defaults over partial persisted state (forward compat)', () => {
    storeBackend.data = { model: 'small' };
    const ss = new SettingsStore();
    const s = ss.get();
    expect(s.model).toBe('small');
    expect(s.pinchThreshold).toBe(DEFAULT_SETTINGS.pinchThreshold);
    expect(s.filter).toEqual(DEFAULT_SETTINGS.filter);
  });

  it('deep-merges filter when only some sub-fields are persisted', () => {
    storeBackend.data = { filter: { mincutoff: 2.5 } };
    const ss = new SettingsStore();
    const s = ss.get();
    expect(s.filter.mincutoff).toBe(2.5);
    expect(s.filter.beta).toBe(DEFAULT_SETTINGS.filter.beta);
    expect(s.filter.dcutoff).toBe(DEFAULT_SETTINGS.filter.dcutoff);
  });
});

describe('SettingsStore.update', () => {
  it('shallow-merges top-level fields', () => {
    const ss = new SettingsStore();
    const next = ss.update({ model: 'small', backgroundMode: true });
    expect(next.model).toBe('small');
    expect(next.backgroundMode).toBe(true);
    expect(next.clickSoundVolume).toBe(DEFAULT_SETTINGS.clickSoundVolume);
  });

  it('deep-merges filter without losing other fields', () => {
    const ss = new SettingsStore();
    const next = ss.update({ filter: { mincutoff: 0.5 } as never });
    expect(next.filter.mincutoff).toBe(0.5);
    expect(next.filter.beta).toBe(DEFAULT_SETTINGS.filter.beta);
  });

  it('persists across instances', () => {
    const ss1 = new SettingsStore();
    ss1.update({ model: 'small' });
    const ss2 = new SettingsStore();
    expect(ss2.get().model).toBe('small');
  });
});

describe('SettingsStore.onChange', () => {
  it('fires listeners with full settings object after update', () => {
    const ss = new SettingsStore();
    const cb = vi.fn();
    ss.onChange(cb);
    ss.update({ model: 'small' });
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(expect.objectContaining({ model: 'small' }));
  });

  it('unsubscribe removes the listener', () => {
    const ss = new SettingsStore();
    const cb = vi.fn();
    const off = ss.onChange(cb);
    off();
    ss.update({ model: 'small' });
    expect(cb).not.toHaveBeenCalled();
  });

  it('one listener throwing does not block others', () => {
    const ss = new SettingsStore();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cb1 = vi.fn(() => {
      throw new Error('boom');
    });
    const cb2 = vi.fn();
    ss.onChange(cb1);
    ss.onChange(cb2);
    ss.update({ model: 'small' });
    expect(cb1).toHaveBeenCalled();
    expect(cb2).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
