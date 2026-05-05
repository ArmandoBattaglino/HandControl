/* Vite renderer config.
 *
 * Renderer source root is src/renderer; build output is dist/renderer (relative
 * to repo root). base='./' so the produced index.html uses relative URLs and
 * works when Electron loads it via file:// in production.
 *
 * MediaPipe vendoring (TASK #5/#7): vite-plugin-static-copy copies the wasm
 * pair (SIMD + nosimd) from node_modules/@mediapipe/tasks-vision/wasm/ and the
 * pinned hand_landmarker.task model from assets/mediapipe/ into
 * dist/renderer/mp/. CRITICAL: filenames are preserved verbatim — no hashing —
 * because FilesetResolver.forVisionTasks() resolves the wasm pair by string
 * concatenation against fixed filenames, and modelAssetPath is a literal URL.
 *
 * The plugin resolves `src` globs relative to Vite's project root (src/renderer)
 * — both source trees we copy from live above that root, so we pass absolute
 * paths derived from import.meta.url. The plugin normalizes them to forward
 * slashes internally.
 */
import { defineConfig } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { viteStaticCopy } from 'vite-plugin-static-copy';

const repoRoot = dirname(fileURLToPath(import.meta.url));
const toGlob = (p: string): string => resolve(repoRoot, p).replace(/\\/g, '/');

export default defineConfig({
  root: resolve(repoRoot, 'src/renderer'),
  base: './',
  publicDir: resolve(repoRoot, 'src/renderer/public'),
  resolve: {
    alias: {
      '@shared': resolve(repoRoot, 'src/shared'),
      '@renderer': resolve(repoRoot, 'src/renderer'),
    },
  },
  plugins: [
    viteStaticCopy({
      targets: [
        // MediaPipe wasm pair — both SIMD and nosimd variants are required;
        // FilesetResolver picks one at runtime based on browser capabilities.
        {
          src: toGlob('node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js'),
          dest: 'mp/wasm',
        },
        {
          src: toGlob('node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm'),
          dest: 'mp/wasm',
        },
        {
          src: toGlob('node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.js'),
          dest: 'mp/wasm',
        },
        {
          src: toGlob('node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm'),
          dest: 'mp/wasm',
        },
        // Pinned hand_landmarker.task model (fetched once via scripts/fetch-mediapipe.mjs).
        {
          src: toGlob('assets/mediapipe/hand_landmarker.task'),
          dest: 'mp',
        },
        // PCM AudioWorklet for MicCapture. Vite resolves
        // `new URL('./pcm-worklet.js', import.meta.url)` against the bundled
        // module's location, but we copy explicitly to keep the URL stable
        // (`./audio/pcm-worklet.js`) regardless of whether the AudioWorklet is
        // imported from the chunked or inline bundle.
        {
          src: toGlob('src/renderer/audio/pcm-worklet.js'),
          dest: 'audio',
        },
      ],
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: resolve(repoRoot, 'dist/renderer'),
    emptyOutDir: true,
    sourcemap: true,
    target: 'chrome120',
    rollupOptions: {
      // Multi-page build (TASK #v2.23/#v2.25): the main HUD lives in
      // index.html; the always-on-top ghost overlay is a SECOND BrowserWindow
      // with its own minimal renderer at src/renderer/ghost/ghost.html.
      // Vite/rollup preserve the relative input path under outDir, so
      // dist/renderer/ghost/ghost.html is produced. GhostOverlayWindow's
      // loadFile path matches that layout.
      input: {
        main: resolve(repoRoot, 'src/renderer/index.html'),
        ghost: resolve(repoRoot, 'src/renderer/ghost/ghost.html'),
        // AREA v2-5 / TASK #v2.37 — third entry for the global cursor-feedback
        // overlay window. Vite/rollup preserve the relative input path under
        // outDir, so dist/renderer/feedback/feedback.html is produced.
        feedback: resolve(repoRoot, 'src/renderer/feedback/feedback.html'),
        // Blocco 6 (cursor-control-and-state-indicator.md) — fourth entry for
        // the always-on-top state indicator mini-overlay. Produces
        // dist/renderer/indicator/indicator.html; StateIndicatorWindow's
        // loadFile path matches that layout.
        indicator: resolve(repoRoot, 'src/renderer/indicator/indicator.html'),
      },
    },
  },
});
