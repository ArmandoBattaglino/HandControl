/**
 * SettingsStore — PRD §11.15, §7.5, MUST-S-12, TASK #v2.3.
 *
 * Thin wrapper around `electron-store` (JSON-on-disk in `app.getPath('userData')`).
 * Owns:
 *   - the canonical Settings type (v2 — re-exports SettingsV2 from `@shared/settings-v2`),
 *   - schema-version migration on read (v1 → v2 via `migrateSettings`),
 *   - a `changed` callback list so other components (renderer via bridge,
 *     One-Euro filter re-instantiation) can react to writes.
 *
 * MUST-S-12: settings file is plain JSON, unencrypted. No sensitive data is
 * stored — only gesture sensitivities, model choice, filter params, paused-by-
 * default flag, and (v2) calibration data + binding profiles + ghost-overlay
 * geometry. If a future Phase adds anything sensitive (e.g. user-supplied
 * launch_app paths COULD be considered semi-sensitive), this class MUST migrate
 * to Electron's `safeStorage` (DPAPI wrapper).
 *
 * Validation: writes go through `update(patch)` which deep-merges the patch
 * into the current state and re-validates the WHOLE object via
 * `SettingsV2.parse()` before persisting. A patch that produces an
 * out-of-schema state throws and the on-disk store is unchanged.
 *
 * Migration: every `get()` runs the raw on-disk JSON through `migrateSettings`.
 * For a fresh install (empty store) this returns `defaultSettingsV2()`. For a
 * v1 install upgrading to v0.2.0, the v1 fields are preserved and v2-new
 * fields are filled with defaults (calibration null, calibrationCompleted
 * false → user goes through the wizard once).
 *
 * Backwards-compat: the public methods (`get`, `update`, `onChange`) keep
 * their v1 signatures. The exported `Settings` type is now `SettingsV2` so
 * any caller that destructures `s.model` etc. continues to compile. New v2
 * fields are accessible via the same `s.calibration`, `s.bindingProfiles`, etc.
 */

import Store from 'electron-store';
import {
  SettingsV2,
  defaultSettingsV2,
  migrateSettings,
  type FilterSettings,
} from '@shared/settings-v2';

/** Canonical Settings shape — re-exported for v1 callers. */
export type Settings = SettingsV2;
/** Re-export the FilterSettings type so `import { FilterSettings } from '...SettingsStore'` keeps working. */
export type { FilterSettings };

/** Canonical defaults — re-exports `defaultSettingsV2()` so v1 callers keep working. */
export const DEFAULT_SETTINGS: Settings = defaultSettingsV2();

/** Underlying electron-store schema-defaults shape — generic Record for type erasure. */
type StoreShape = Record<string, unknown>;

/**
 * Listener registered via `onChange`. Receives the FULL Settings object after
 * any write — listeners do not see the patch, only the resulting state.
 */
export type SettingsListener = (settings: Settings) => void;

export class SettingsStore {
  private store: Store<StoreShape>;
  private listeners: Set<SettingsListener> = new Set();

  constructor() {
    this.store = new Store<StoreShape>({
      name: 'handcontrol-settings',
      defaults: DEFAULT_SETTINGS as unknown as StoreShape,
    });
  }

  /**
   * Read the full settings object. Runs the on-disk JSON through
   * `migrateSettings` on every read so newly-added v2 fields automatically
   * pick up their defaults without the user having to reset their config,
   * and v1 → v2 migration happens transparently.
   *
   * The migration is cheap (single zod parse on a tiny object) and idempotent,
   * so paying the cost on every read is acceptable for the few-Hz read rate
   * in practice.
   */
  get(): Settings {
    // electron-store typings don't expose `.store` cleanly; cast through unknown.
    const raw = (this.store as unknown as { store: StoreShape }).store ?? {};
    return migrateSettings(raw);
  }

  /**
   * Apply a patch and persist. The patch is shallow-merged at the top level
   * with a deep-merge on `filter` (so callers can update one filter sub-field
   * without losing the others — preserves v1 behavior). The merged result is
   * validated via `SettingsV2.parse()` before any disk write; an out-of-schema
   * patch throws and the on-disk store is unchanged.
   *
   * Fires every registered `onChange` listener AFTER the write completes.
   * Listener exceptions are caught and logged so one bad listener doesn't
   * block others (preserves v1 invariant).
   */
  update(patch: Partial<Settings>): Settings {
    const current = this.get();
    const merged: Settings = {
      ...current,
      ...patch,
      filter: {
        ...current.filter,
        ...(patch.filter ?? {}),
      },
      schemaVersion: 2,
    };
    // Validate the FULL merged object — partial patches that would produce an
    // out-of-schema state throw here, BEFORE we hit disk. v1 used a structural
    // type-check at compile time; v2 is runtime-validated for IPC safety.
    const next = SettingsV2.parse(merged);

    (this.store as unknown as { set: (obj: StoreShape) => void }).set(
      next as unknown as StoreShape,
    );

    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown';
        console.error(`[SettingsStore] listener error: ${msg}`);
      }
    }
    return next;
  }

  /**
   * Subscribe to settings changes. Returns an unsubscribe function — call it
   * to remove the listener (idempotent).
   */
  onChange(cb: SettingsListener): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
}
