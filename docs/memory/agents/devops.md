# devops — Project Memory
_Initialized by memory-keeper on 2026-05-04._

## Sessions

### 2026-05-04 — TASK #3: Electron + TypeScript scaffold — COMPLETED
**Goal:** Stand up the toolchain (Electron 30, TS 5.4, Vite 5, esbuild 0.21, electron-builder 24) plus all configs (tsconfig path aliases, eslint architectural firewalls, electron-builder asarUnpack, CSP'd renderer skeleton) and verify `npm install` succeeds on Windows.

**Files written:**
- `package.json` — handcontrol@0.1.0, private/UNLICENSED, CommonJS top-level (documented why: smart-whisper + nut-js are native CJS and main bundle is CJS; renderer bundles ESM separately via Vite). Scripts: dev (concurrently vite + esbuild watch + electron via wait-on), build, build:main, build:renderer, start, package, typecheck, lint, test. Pinned `@nut-tree-fork/nut-js@4.2.6` per PRD §6.
- `tsconfig.json` (base, strict + noUncheckedIndexedAccess + exactOptionalPropertyTypes, path aliases `@shared @main @renderer @preload`).
- `tsconfig.main.json` (CommonJS module resolution, Node lib only — for esbuild/main).
- `tsconfig.renderer.json` (ESNext + DOM lib, types: []).
- `.eslintrc.cjs` — full no-restricted-imports rule for `@nut-tree-fork/nut-js` and `smart-whisper` with overrides for OSController.ts and STTService.ts; no-restricted-syntax preventing console.log of identifiers `transcript|pcm|audio` (MUST-S-05).
- `.gitignore` — node_modules, dist, release, logs, .env*, whisper-models/*.bin.
- `vite.config.ts` — root src/renderer, outDir dist/renderer, base ./, alias @shared/@renderer, port 5173.
- `esbuild.main.mjs` — bundles main + preload (cjs/node20), externals electron + nut-js + smart-whisper + koffi + electron-store; --watch flag for dev.
- `electron-builder.config.cjs` — portable Win-x64, asarUnpack covers nut-tree-fork, smart-whisper, dist/renderer/mp, whisper-models.
- `src/main/index.ts` — minimal BrowserWindow with hardened webPreferences (contextIsolation:true, sandbox:true, nodeIntegration:false, webSecurity:true). Picks dev URL via HANDCONTROL_DEV_URL or loads renderer file.
- `src/preload/index.ts` — placeholder (TASK #27).
- `src/renderer/index.html` — CSP meta with `'wasm-unsafe-eval'`, `worker-src 'self' blob:`, `connect-src 'none'`, `style-src 'self' 'unsafe-inline'`.
- `src/renderer/main.ts` — placeholder console.log.

**Verification:**
- `npm install` → 626 packages added in 50s. Zero ERESOLVE. Zero node-gyp errors. Only deprecation warnings (inflight, eslint 8.57, etc.) — non-blocking.
- `smart-whisper@0.8.1` native binding compiled successfully via MSVC: `node_modules/smart-whisper/build/Release/smart-whisper.node` exists. **Fallback to nodejs-whisper NOT required** (R-01 risk mitigated for this machine).
- `npx tsc --noEmit -p .` exit 0.
- `npx eslint src --ext .ts,.tsx --quiet` exit 0.
- Installed versions match PRD §6: electron@30.5.1, @mediapipe/tasks-vision@0.10.35, @nut-tree-fork/nut-js@4.2.6, smart-whisper@0.8.1, electron-store@10.1.0, koffi@2.16.1, zod@3.25.76.

**Notes for QA gate (TASK #4):**
- Live runtime smoke (npm run dev → BrowserWindow opens with hardened webPreferences) was NOT executed in this devops pass — that's the explicit job of the TASK #4 gate per plan. The webPreferences in src/main/index.ts already meet the gate's DevTools-checkable invariants (`window.require === undefined`, `window.process === undefined`).
- `src/renderer/public/` directory referenced in vite.config.ts publicDir does not yet exist; Vite will tolerate this in TASK #5 once viteStaticCopy is wired for MediaPipe assets.

**Time:** ~15 min wall-clock (most spent in npm install / native compile).

## Pinned for next session
- Target: electron-builder portable Win-x64 .exe (DEC-018). NO code signing in MVP.
- asarUnpack globs: `node_modules/@nut-tree-fork/**`, `node_modules/smart-whisper/**`, `dist/renderer/mp/**`, `whisper-models/**`.
- WASM streaming compile fails from inside asar — verify by smoke-testing the packaged .exe early, not just dev mode.
- CSP: `'wasm-unsafe-eval'` in `script-src`. Do NOT add `'unsafe-eval'`. Already wired in src/renderer/index.html.
- No outbound network in production build — verifiable with netstat during dogfood. (renderer CSP `connect-src 'none'` already enforces.)
- TASK #5 (next devops touch): wire viteStaticCopy for MediaPipe wasm + hand_landmarker.task → dist/renderer/mp/, with NO content-hashing.
- smart-whisper compiled cleanly on this machine; if a teammate hits build failure, the documented fallback is nodejs-whisper (TASK #48).

---

### 2026-05-04 — AREA 1 batch — TASKs #4..#13 — COMPLETED / DEFERRED
**Goal:** Close out remaining AREA 1 devops scope in one pass: vendor MediaPipe wasm + model into dist/renderer/mp/, write the model-fetch script with pinned SHA-256, lock down CSP from the main process, and verify the boundary lint rules + prepackage audit hook.

**Files written / changed:**
- `vite.config.ts` → renamed to `vite.config.mts` (vite-plugin-static-copy is ESM-only; project package.json stays CJS for native interop). Added `viteStaticCopy` plugin with absolute-path globs (`import.meta.url` → repoRoot) for the four wasm files in `node_modules/@mediapipe/tasks-vision/wasm/` and the pinned `assets/mediapipe/hand_landmarker.task`. Dest preserves filenames into `dist/renderer/mp/{wasm,}`.
- `package.json` — `vite.config.ts` references replaced with `vite.config.mts`. Added scripts: `fetch-mediapipe`, `postinstall` (calls fetch-mediapipe.mjs so a fresh clone bootstraps the model), `prepackage` (`npm audit --omit=dev --audit-level=high`). `package` script now chains `prepackage → build → electron-builder --win portable --x64`. Added devDep `vite-plugin-static-copy@^1.0.6`.
- `scripts/fetch-mediapipe.mjs` — new. Downloads from `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`, verifies SHA-256 against pinned constant `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`, idempotent (skip if hash matches), aborts loudly on mismatch. Bake-in flow: ran once with `__PENDING__` placeholder to compute the hash, then baked the value in for subsequent runs.
- `assets/mediapipe/hand_landmarker.task` — new (7,819,105 bytes, sha256 above). Will be committed to repo per task plan (size is fine for plain git, no LFS needed).
- `src/main/index.ts` — added `installCspHeaders()` invoked from `app.whenReady()` that registers `session.defaultSession.webRequest.onHeadersReceived` to strip upstream CSP variants and inject the canonical policy. Constants documented as paired with the renderer `<meta>` tag.
- `src/renderer/index.html` — CSP meta upgraded to the full canonical policy that matches the main-process header (added `connect-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`).

**Verification:**
- `npm install --save-dev vite-plugin-static-copy@^1.0.0` → added 10 packages, 0 ERESOLVE.
- `node scripts/fetch-mediapipe.mjs` (first run) → wrote 7,819,105 bytes, hash printed.
- `node scripts/fetch-mediapipe.mjs` (second run with baked hash) → "OK: ... matches pinned value." (idempotent path verified).
- `npm run lint` → 0 errors (1 pre-existing warning on unused `Coord` in shared/intents.ts, unrelated).
- `npm run typecheck` → exit 0.
- `npm run build:renderer` → "Copied 5 items." `dist/renderer/mp/wasm/` contains all four wasm files; `dist/renderer/mp/hand_landmarker.task` present. All filenames original (no hashing).
- `npm run build:main` → produces `dist/main/index.js` + `dist/preload/index.js`.
- `npx electron-builder --help` → parses (config validity check; full `npm run package` deliberately deferred to AREA 8 per task plan instructions).

**Deferred to user smoke-test:**
- Interactive `npm start` window (TASK #4 acceptance criterion live verification).
- DevTools CSP-violation behavior tests (TASK #12 — `fetch('https://example.com')` blocked; WebAssembly.compile permitted).
- Full `npm run package` + portable .exe boot (TASK #10 — explicitly deferred to AREA 8 packaging gate; electron-builder downloads ~150MB Electron runtime + audit may legitimately surface findings).

**Notes / risks:**
- vite-plugin-static-copy v1.x requires ESM. Renaming the config to `.mts` is the cleanest fix that keeps the rest of the project on CJS (smart-whisper / nut-js native bindings depend on it). All script references updated.
- `npm audit` on the current tree reports 22 vulnerabilities (4 low, 12 moderate, 6 high) when including devDeps. The `--omit=dev` filter on the `prepackage` script will scope the gate to runtime deps only — high/critical findings there are real ship-blockers; dev-only findings are deferred per standard practice.
- Pre-existing `Coord` unused-warning in `src/shared/intents.ts` is unrelated to this batch — left as-is for the owning agent of AREA 2 to address when adding consumers.

**Time:** ~25 min wall-clock.

## Pinned for next session
- AREA 1 CHECKPOINT (TASK #14) is the next devops touch — full pipeline integration smoke. Should run after qa-tester signs off on the deferred user smoke-tests above.
- The vite config is now `vite.config.mts` (NOT `.ts`). Anything that references it must use the new name.
- Pinned SHA-256 of hand_landmarker.task: `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`. If MediaPipe ships a newer asset, update both the constant and the dist/renderer/mp/ copy in lock-step.
- CSP is paired across `<meta>` (renderer) and `webRequest.onHeadersReceived` (main). Edit them together — they must stay identical.
- electron-builder asarUnpack globs already cover wasm + nut-js + smart-whisper + whisper-models. `whisper-models/` directory does not yet exist in the repo (created by AREA 6 when STT lands).
