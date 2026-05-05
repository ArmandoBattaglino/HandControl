/* HandControl — Vitest config.
 *
 * Separate from vite.config.mts because Vite's root is src/renderer (renderer
 * bundling), but tests live across src/renderer, src/main, and src/preload.
 * Setting Vitest's root to the repo root lets it pick up __tests__ folders
 * everywhere. The path aliases mirror tsconfig.json so `@shared/*` etc resolve
 * during test runs the same way they do during typecheck/build.
 */
import { defineConfig } from 'vitest/config';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(repoRoot, 'src/shared'),
      '@main': resolve(repoRoot, 'src/main'),
      '@renderer': resolve(repoRoot, 'src/renderer'),
      '@preload': resolve(repoRoot, 'src/preload'),
    },
  },
  test: {
    root: repoRoot,
    include: ['src/**/__tests__/**/*.test.ts', 'src/**/*.test.ts'],
    environment: 'node',
  },
});
