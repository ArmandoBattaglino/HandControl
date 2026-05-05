#!/usr/bin/env node
/* HandControl — esbuild bundler for the Electron main + preload processes.
 *
 * Bundles:
 *   src/main/index.ts     -> dist/main/index.js     (CJS, node20, platform=node)
 *   src/preload/index.ts  -> dist/preload/index.js  (CJS, node20, platform=node, sandbox-compatible)
 *
 * Externals (must NOT be bundled — native modules / Electron runtime):
 *   electron, @nut-tree-fork/nut-js, smart-whisper, koffi, electron-store
 *
 * Pass --watch to start a watcher (used by `npm run dev`).
 */
import { build, context } from 'esbuild';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');

const externals = [
  'electron',
  '@nut-tree-fork/nut-js',
  'smart-whisper',
  'koffi',
  'electron-store',
];

const aliases = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@main': resolve(__dirname, 'src/main'),
  '@preload': resolve(__dirname, 'src/preload'),
};

/** @type {import('esbuild').BuildOptions} */
const baseOpts = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'info',
  external: externals,
  alias: aliases,
};

/** @type {import('esbuild').BuildOptions} */
const mainOpts = {
  ...baseOpts,
  entryPoints: [resolve(__dirname, 'src/main/index.ts')],
  outfile: resolve(__dirname, 'dist/main/index.js'),
};

/** @type {import('esbuild').BuildOptions} */
const preloadOpts = {
  ...baseOpts,
  entryPoints: [resolve(__dirname, 'src/preload/index.ts')],
  outfile: resolve(__dirname, 'dist/preload/index.js'),
};

// BUG-03 (Step 4): whisper.transcribe runs in a dedicated Node Worker thread
// with a maximised stack so STATUS_STACK_BUFFER_OVERRUN inside whisper_full /
// whisper_init_state cannot kill the Electron main. The worker is bundled
// separately as a standalone CJS file under dist/main/whisper-worker.js and
// loaded by STTService via `new Worker(path.resolve(__dirname, 'whisper-worker.js'))`.
// BUG-03 Round 8: smart-whisper lives in an Electron UtilityProcess
// (separate OS process), so a STATUS_STACK_BUFFER_OVERRUN inside whisper.cpp
// cannot kill the main. Bundled separately to dist/main/whisper-utility.js.
/** @type {import('esbuild').BuildOptions} */
const whisperUtilityOpts = {
  ...baseOpts,
  entryPoints: [resolve(__dirname, 'src/main/stt/whisper-utility.ts')],
  outfile: resolve(__dirname, 'dist/main/whisper-utility.js'),
};

async function run() {
  if (watch) {
    const [mainCtx, preloadCtx, utilityCtx] = await Promise.all([
      context(mainOpts),
      context(preloadOpts),
      context(whisperUtilityOpts),
    ]);
    await Promise.all([mainCtx.watch(), preloadCtx.watch(), utilityCtx.watch()]);
    console.log('[esbuild] watching main + preload + whisper-utility…');
  } else {
    await Promise.all([build(mainOpts), build(preloadOpts), build(whisperUtilityOpts)]);
    console.log('[esbuild] main + preload + whisper-utility built.');
  }
}

run().catch((err) => {
  console.error('[esbuild] build failed:', err);
  process.exit(1);
});
