/**
 * HandControl main process entry point.
 *
 * Delegates all wiring to `AppShell.bootstrap()`. Per PRD §11.17, AppShell is
 * the single component that wires the 8 AREA-5 modules into Electron's
 * lifecycle. This file is intentionally minimal so the entry surface is
 * trivial to audit.
 */
import { bootstrap } from './AppShell';

bootstrap().catch((err) => {
  console.error('[main] bootstrap failed', err);
  process.exit(1);
});
