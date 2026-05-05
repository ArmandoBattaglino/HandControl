---
name: MediaPipe Hands vendoring for Electron
topic: mediapipe-vendoring
source: web research 2026
relevant_to: frontend-dev, architect, devops
---

# MediaPipe Hands vendoring for offline Electron (HandControl)

## Research question

How do we ship MediaPipe Hands inside a packaged, portable Electron .exe with **no CDN dependency** in 2026? Specifically, which npm package, which assets to bundle, how to wire local paths through `FilesetResolver` / `locateFile`, what CSP gotchas to plan for, and whether the new Tasks Vision API is the right call vs the legacy Hands solution.

## TL;DR (executive)

1. **Use `@mediapipe/tasks-vision` (HandLandmarker), not `@mediapipe/hands`.** The legacy `@mediapipe/hands` package has not had a new release since **Feb 2023** (still at `0.4.1675469240`) and was officially superseded when MediaPipe migrated to the Tasks API on March 1, 2023. `@mediapipe/tasks-vision` is on `0.10.35` (published 2026-04-27), pulls **~2.87M weekly downloads** vs ~19.7K for the legacy package, and is the only one Google still ships fixes for.
2. **Bundle three things locally**: (a) the `wasm/` folder from `node_modules/@mediapipe/tasks-vision/wasm` (~22 MB on disk, only the SIMD pair is needed at runtime, ~11 MB), (b) the model `hand_landmarker.task` (~7.8 MB), (c) the JS glue (already in your renderer bundle via `import { HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision'`).
3. **Don't load from `file://`** — point a `loadFile('index.html')` window at a local renderer, but resolve the wasm directory via `FilesetResolver.forVisionTasks(<absolute path inside resourcesPath>)` and the model via `modelAssetPath`. The known gotcha is that the wasm files **must keep their original filenames** (`vision_wasm_internal.wasm` / `.js` and the nosimd pair). Don't rename or hash them.
4. **`asarUnpack` the wasm + model directory.** WebAssembly streaming compile needs a real file (or a real `fetch`-able URL) — not a virtual asar entry. electron-builder's `asarUnpack` glob handles this; serve the unpacked path back to the renderer via a small `app://` custom protocol or `pathToFileURL` + `webSecurity: false` is the easy 2-day hack.
5. **CSP**: WebAssembly needs `'wasm-unsafe-eval'` in `script-src`. That's it. You do *not* need `'unsafe-eval'`. Default Electron with no explicit CSP works fine; only add a CSP if you set one and forget WASM.

## Findings

### 1. Which npm package — `@mediapipe/hands` vs `@mediapipe/tasks-vision` vs tfjs

#### Option A: `@mediapipe/tasks-vision` HandLandmarker  (RECOMMENDED)
- **Latest:** `0.10.35` published **2026-04-27** (npm registry).
- **Weekly downloads:** ~2,869,135.
- **Unpacked size:** ~34.8 MB (most of which is wasm + the bundled glue; you ship a subset).
- **API style:**
  ```ts
  import { HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
  const fileset = await FilesetResolver.forVisionTasks('./mp/wasm'); // local dir
  const landmarker = await HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: './mp/hand_landmarker.task', delegate: 'GPU' },
    runningMode: 'VIDEO',
    numHands: 2,
  });
  // per-frame:
  const result = landmarker.detectForVideo(videoEl, performance.now());
  ```
- **Pros:** actively maintained, modern Promise/TS API, GPU delegate via WebGL, single fileset call replaces the legacy Solution lifecycle ceremony.
- **Cons:** wasm bundling is a known sore spot — see issue #5961 below.

#### Option B: `@mediapipe/hands` (legacy Solutions API)
- **Latest:** `0.4.1675469240` published **2023-02-04**. **No releases in over 3 years.**
- **Weekly downloads:** ~19,774 — and shrinking.
- **Pros:** the old `Hands` constructor and `setOptions`/`onResults` API many tutorials still show.
- **Cons:** **deprecated**. The package is essentially in archival mode. Models are older. Documentation page on `mediapipe.readthedocs.io` is explicitly labeled "MediaPipe Legacy Solutions". Don't pick this for a new app in 2026.

#### Option C: `@tensorflow-models/hand-pose-detection` + tfjs
- **Pros:** pure JS/wasm, very explicit asset story, you can pick MediaPipeHands or TFJS runtime.
- **Cons:** under the hood the "MediaPipe runtime" still pulls `@mediapipe/hands`, so you inherit the legacy package; the "tfjs runtime" gives you a different model with worse accuracy. More code to write. Not justified for a 2-day MVP.

**Pick Option A.** This is also what HandConnect's reference uses (CDN form) and what the only credible Electron+MediaPipe walkthrough we found (DEV.to "Gesture Control with ElectronJS, MediaPipe and Nut.js") uses — though that tutorial loads from CDN, which is exactly what we are replacing.

### 2. What to bundle (and sizes)

After `npm i @mediapipe/tasks-vision`, you only need to vendor four files for runtime, plus the model:

| File | Source | Size |
|---|---|---|
| `vision_wasm_internal.wasm` | `node_modules/@mediapipe/tasks-vision/wasm/` | **~10.6 MB** (11,153,617 B) |
| `vision_wasm_internal.js` | same | ~315 KB (322,044 B) |
| `vision_wasm_nosimd_internal.wasm` | same | ~10.0 MB (10,481,398 B) |
| `vision_wasm_nosimd_internal.js` | same | ~315 KB (321,847 B) |
| `hand_landmarker.task` (float16) | https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task | **~7.46 MB** (7,819,105 B) |

`FilesetResolver` chooses SIMD vs nosimd at runtime based on capability detection, so **both pairs must ship**. The nosimd pair is essentially never used on a modern Windows 11 box but the resolver still HEAD-checks for it; safest to include.

**Total wasm + model added to installer: ~28–30 MB.** That's the dominant cost of going offline.

The JS API itself (`vision_bundle.mjs`) is bundled into your renderer by webpack/vite/esbuild like any normal module — no separate file to ship.

### 3. Wiring local paths — `FilesetResolver` and the asar gotcha

`FilesetResolver.forVisionTasks(basePath)` does **not** use Emscripten's `locateFile` directly; it builds a `WasmFileset` whose `wasmLoaderPath` and `wasmBinaryPath` are derived from `basePath + '/' + 'vision_wasm_internal.{js,wasm}'`. The Emscripten `locateFile` callback is wired up internally to find the `.wasm` next to the loader `.js`. **The fixed filenames matter** — MediaPipe issue notes "the returned filesets require that the Wasm files are published without renaming." Don't run them through a content-hashing bundler step.

Two ways to provide a local `basePath` in a packaged Electron app:

**Approach 1 — bundler copies wasm/model into renderer dist (preferred for 2-day MVP).**
- Use a build step (Vite `viteStaticCopy`, webpack `CopyPlugin`, or a one-line `cpy` in your prepackage script) to copy `node_modules/@mediapipe/tasks-vision/wasm/*` and `hand_landmarker.task` into `dist/renderer/mp/`.
- In the renderer: `await FilesetResolver.forVisionTasks(new URL('./mp/wasm', import.meta.url).href)`. With `mainWindow.loadFile('dist/renderer/index.html')` the resolved URL is `file:///.../dist/renderer/mp/wasm` and the renderer fetches the binaries through the file protocol.
- electron-builder packs `dist/renderer/` into `app.asar` by default. **WebAssembly cannot be streamed from inside `app.asar`** in many Electron versions — `fetch('file:///.../app.asar/...')` returns the bytes but `WebAssembly.instantiateStreaming` can fail because the response is treated as `application/octet-stream` and Electron's asar shim has historically had quirks. **Solution: `asarUnpack`.** In `package.json`:
  ```json
  "build": {
    "asar": true,
    "asarUnpack": [
      "dist/renderer/mp/**"
    ]
  }
  ```
  At runtime those files live under `app.asar.unpacked/dist/renderer/mp/...` and Electron auto-rewrites file URLs from `app.asar` to `app.asar.unpacked` for unpacked entries — so your `import.meta.url`-based URL still works without code changes.

**Approach 2 — custom `app://` protocol.**
- In main: `protocol.registerFileProtocol('app', (req, cb) => cb({ path: path.join(process.resourcesPath, 'mp', url.parse(req.url).pathname) }))`.
- Pass `'app://mp/wasm'` to `FilesetResolver.forVisionTasks`.
- Cleaner long-term but unnecessary for a 2-day MVP.

**The known gotcha (issue #5961 — "Provide a stable method of bundling the WASM vision binary"):** Google currently has no first-class "import from package" path. The workaround the community uses is to construct URLs with `import.meta.url` like `new URL('../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm', import.meta.url).href`, but the issue itself notes this is fragile (file-name dependent, breaks on Yarn PnP). **For our case (Electron + electron-builder), the copy-to-dist pattern is more robust** because it avoids leaning on the bundler to resolve a node_modules subpath inside an asar.

### 4. CSP and WASM execution in Electron

- WebAssembly compilation is gated by CSP `script-src` directive. The relevant token since ~2022 is **`'wasm-unsafe-eval'`** (W3C CSP3, supported by Chromium since v97 → all current Electron versions).
- Without any CSP set, Electron's renderer permits WASM by default — but Electron will print the "Insecure Content-Security-Policy" warning to DevTools console.
- If you set a CSP (recommended for production), it must include `'wasm-unsafe-eval'` in `script-src`. Example (renderer `<meta>` or main-process header):
  ```
  default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self';
  ```
- Do **not** use `'unsafe-eval'` — `'wasm-unsafe-eval'` is strictly narrower (allows wasm compile/instantiate but not JS `eval`).
- One subtle point: MediaPipe's wasm glue uses `Worker`s for some task pipelines. If you set `worker-src`, include `'self' blob:` (workers are spun up from blob URLs in some code paths). For HandLandmarker specifically, current builds run in the main renderer thread, but the safer default is `worker-src 'self' blob:`.

### 5. Tasks Vision vs legacy Hands — confidence call

**Tasks Vision is the right call**, no genuine tradeoff:
- Active maintenance (last release 1 week before this research; legacy is 3 years stale).
- Cleaner Promise/TS API maps directly to our render loop.
- HandLandmarker outputs are a strict superset of the legacy Hands output (21 landmarks per hand + handedness + world landmarks), with the same coordinate convention.
- The legacy Hands package will keep working from CDN for the foreseeable future, but vendoring its `.binarypb` model and `solutions_wasm` files is a worse offline story (more files, less documented).

## Recommendation

For HandControl's 2-day Electron MVP:

1. **Dependency:** `npm i @mediapipe/tasks-vision@^0.10.35`.
2. **Vendor at build time** (prepackage script or bundler copy plugin):
   - `node_modules/@mediapipe/tasks-vision/wasm/{vision_wasm_internal,vision_wasm_nosimd_internal}.{js,wasm}` → `dist/renderer/mp/wasm/`
   - `hand_landmarker.task` (downloaded once and committed to repo, ~7.5 MB) → `dist/renderer/mp/`
3. **Renderer code:**
   ```ts
   import { HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
   const wasmDir = new URL('./mp/wasm', import.meta.url).href;
   const fileset = await FilesetResolver.forVisionTasks(wasmDir);
   const landmarker = await HandLandmarker.createFromOptions(fileset, {
     baseOptions: {
       modelAssetPath: new URL('./mp/hand_landmarker.task', import.meta.url).href,
       delegate: 'GPU',
     },
     runningMode: 'VIDEO',
     numHands: 1,           // raise to 2 only if needed; halves throughput
     minHandDetectionConfidence: 0.5,
     minTrackingConfidence: 0.5,
   });
   ```
4. **electron-builder config:** `"asarUnpack": ["dist/renderer/mp/**"]`.
5. **CSP** (`<meta>` in `index.html`):
   ```html
   <meta http-equiv="Content-Security-Policy"
         content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self';">
   ```
6. **BrowserWindow flags:** keep `contextIsolation: true`, `nodeIntegration: false`. MediaPipe runs purely in the renderer's web context — no Node access required.

Installer size impact: **~30 MB**. Acceptable for a portable .exe.

## Sources

- [@mediapipe/tasks-vision — npm](https://www.npmjs.com/package/@mediapipe/tasks-vision)
- [npm registry metadata for @mediapipe/tasks-vision](https://registry.npmjs.org/@mediapipe/tasks-vision) — latest 0.10.35, published 2026-04-27, ~2.87M weekly downloads
- [npm registry metadata for @mediapipe/hands](https://registry.npmjs.org/@mediapipe/hands) — latest 0.4.1675469240, published 2023-02-04 (legacy/abandoned)
- [Hand landmarks detection guide for Web — Google AI Edge](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker/web_js)
- [FilesetResolver class — Google AI Edge](https://ai.google.dev/edge/api/mediapipe/js/tasks-text.filesetresolver)
- [GitHub issue #5961 — Provide a stable method of bundling the WASM vision binary](https://github.com/google-ai-edge/mediapipe/issues/5961)
- [GitHub issue #5647 — tasks-vision 0.10.16 missing wasm folder on jsDelivr](https://github.com/google-ai-edge/mediapipe/issues/5647)
- [GitHub issue #4827 — tasks-vision fails to load vision_wasm with Vue3](https://github.com/google/mediapipe/issues/4827)
- [GitHub issue #5194 — MediaPipe WebApp using WASM](https://github.com/google-ai-edge/mediapipe/issues/5194)
- [DEV.to — Gesture Control with ElectronJS, MediaPipe and Nut.js](https://dev.to/anuragdeore/gesture-control-with-electronjs-mediapipe-and-nutjs-creative-coding-fun-4m9b) (uses CDN, confirms tasks-vision API shape)
- [Medium — Integrating @mediapipe/tasks-vision for Hand Landmark Detection in React](https://medium.com/@kiyo07/integrating-mediapipe-tasks-vision-for-hand-landmark-detection-in-react-a2cfb9d543c7)
- [MediaPipe Legacy Solutions — Hands docs](https://mediapipe.readthedocs.io/en/latest/solutions/hands.html) (confirms legacy status)
- [WebAssembly CSP proposal — wasm-unsafe-eval](https://github.com/WebAssembly/content-security-policy/blob/main/proposals/CSP.md)
- [Electron CSP — content-security-policy.com](https://content-security-policy.com/examples/electron/)
- [MDN — CSP script-src](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src)
- Google Cloud Storage HEAD on `hand_landmarker.task` float16/1: `Content-Length: 7,819,105` bytes
- jsDelivr HEAD checks on `tasks-vision@0.10.35/wasm/*`: SIMD pair = 11,153,617 + 322,044 B; nosimd pair = 10,481,398 + 321,847 B

## Caveats

- **`asarUnpack` is non-negotiable for the wasm files in production.** If you forget it, dev mode (`npm run dev` with no asar) will work fine and the packaged build will fail at `WebAssembly.instantiate`. Smoke-test the packaged .exe before shipping.
- **`hand_landmarker.task` URL is stable but not versioned in a friendly way.** The `float16/1/` segment implies future versions will live at `/2/` etc. Pin the file by committing the `.task` blob to your repo (or a `git lfs` pointer) rather than fetching at install time.
- **`delegate: 'GPU'`** uses WebGL2 and is ~2–3× faster than CPU on integrated graphics, but on locked-down corporate Windows boxes WebGL can be blocklisted. Have a fallback to `delegate: 'CPU'` if `createFromOptions` rejects.
- **MediaPipe issue #5961 remains open as of this research.** If Google ships a `import { wasmFileset } from '@mediapipe/tasks-vision/fileset'` API in a future release, prefer that — it removes the manual copy step. Re-check on each minor version bump.
- **Don't ship from `file://` with `webSecurity: false`** as a permanent fix. It works in 5 minutes but disables every other web-security guarantee. Use `asarUnpack` + the file URL approach above, or step up to a custom `app://` protocol.
- **Renaming or content-hashing the wasm files breaks the resolver silently.** If you use Vite, exclude the `mp/` directory from asset hashing (`build.assetsInclude` or just `publicDir`-style copy).
- We did not find a definitive Electron-specific official guide from Google; the recipe above is synthesized from the Web HandLandmarker docs + the open bundling issue + general electron-builder asar behavior. Treat the first packaged build as a checkpoint, not a foregone conclusion.
