# Researcher session log

## 2026-05-04 — Research B: MediaPipe Hands vendoring for offline Electron

**Task:** Stage 4.5 deep dive — single topic: how to ship MediaPipe Hands in a packaged Electron .exe without CDN dependency.

**Status:** COMPLETED

**Sub-questions answered:**
1. npm package choice — `@mediapipe/tasks-vision` (HandLandmarker), not legacy `@mediapipe/hands` (last release Feb 2023, abandoned)
2. Assets to bundle — wasm/ pair (SIMD + nosimd, ~22 MB), `hand_landmarker.task` model (~7.5 MB), total ~30 MB installer impact
3. Path wiring — `FilesetResolver.forVisionTasks(<local URL>)` + `modelAssetPath`; filenames must NOT be renamed/hashed
4. asar gotcha — must `asarUnpack` the wasm + model dir; WASM streaming compile fails from inside `app.asar`
5. CSP — needs `'wasm-unsafe-eval'` in `script-src`; NOT `'unsafe-eval'`
6. Tasks Vision is unambiguously preferred (active maint, modern API, 2.87M weekly downloads vs 19.7K)

**Output:** `docs/memory/knowledge/research_b_mediapipe_vendoring.md`

**Open issues to flag for next stages:**
- MediaPipe issue #5961 (bundling story) is still open — re-check on minor version bumps
- `hand_landmarker.task` URL has version segment `/1/` — pin by committing file to repo
- Need to smoke-test packaged .exe early; dev-mode success doesn't prove asar config works
- `delegate: 'GPU'` may fail on locked-down corp Windows boxes — need CPU fallback

**Sources used (high-credibility):** npm registry API, ai.google.dev official docs, github.com/google-ai-edge/mediapipe issues, jsDelivr HEAD checks for actual file sizes, Google Cloud Storage HEAD for model size.

## 2026-05-04 — Research: cursor smoothing & motion prediction for HandControl

**Task:** 7 topics on smoothing/responsiveness for fingertip→cursor pipeline (One-Euro tuning, Kalman/LSTM alternatives, sub-pixel interpolation, nut-js/Win32 APIs, MediaPipe optimization, pointer accel, gotchas).

**Status:** COMPLETED

**Key findings:**
- Current `mincutoff=1.0, beta=0.007` is the Casiez 2012 demo default — almost certainly **too aggressive on jitter, too slow on flicks**. MediaPipe's own pose pipeline ships `mincutoff≈0.05, beta≈80` for landmark filtering (very different regime — they assume input is relatively clean and prioritize speed-following). For raw fingertip→cursor on 30 FPS webcam, sweet spot literature suggests `mincutoff≈1.5-2.0, beta≈0.05-0.15`.
- nut.js uses `SetCursorPos` under the hood (libnut-core issue #26 confirms). For desktop cursor this is fine; jitter is NOT caused by the API, but `mouse.config.mouseSpeed`/path-stepping can introduce it. Setting `autoDelayMs=0` and bypassing path interpolation (move directly) is correct.
- MediaPipe Tasks Vision GPU delegate yields 60+ FPS vs 10–15 FPS CPU. `delegate: 'GPU'` in `baseOptions` is the lever.
- Linear extrapolation gives ~0.06° prediction error; ANN/LSTM not worth the complexity for a desktop cursor.
- Sub-frame cursor interpolation at 60 Hz between 30 FPS samples is feasible but ADDS latency unless using velocity-based extrapolation (predict-ahead, not lerp-behind).

**Output:** Returned directly as final assistant message (no .md report per agent rules).
