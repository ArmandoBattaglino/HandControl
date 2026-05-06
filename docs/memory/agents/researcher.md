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

## 2026-05-06 — Research: MediaPipe HandLandmarker tracking dropouts (HandControl)

**Task:** Identify root causes of multi-second `landmarks=[]` gaps in real-time webcam hand tracking on Windows 11 Electron.

**Status:** COMPLETED

**Top findings (high-confidence, primary sources):**
1. **Timestamp monotonicity is a HARD requirement, and violation is unrecoverable** without reconstructing the detector. GH issue #5743 (segmentForVideo, same graph engine) confirms: once a timestamp goes <= previous, the graph throws `INVALID_ARGUMENT` on every subsequent call with the SAME stale expected timestamp. The reporter shipped the workaround: `try/catch + recreate detector`. There is no `reset()` API. Implication for HandControl: a single mis-ordered or duplicated timestamp from `performance.now()` (which CAN be the same value across two `setInterval(33ms)` ticks under load) silently freezes the detector. This matches the observed "hundreds of consecutive empty frames" symptom.
2. **`detect()/detectForVideo()` are SYNCHRONOUS and BLOCK the renderer thread** (GH #4608, official docs). With `setInterval(33ms)` and inference cost spiking to >33 ms (6 fps observation), Chromium will queue a second tick on top of an in-flight inference. The second call posts a NEW timestamp before the first returns; if the first call mutates internal stream state, the second can land with a stale expected ts. Re-entrancy guard is mandatory.
3. **VIDEO mode caches the previous bounding box** to skip palm detection. When tracking fails AND the next frame timestamp is bad/the GPU pipeline is wedged, the reset path also fails — explaining why the gap is hundreds of frames, not a few.
4. **GPU delegate WebGL context loss is unrecoverable in tasks-vision** (GH #4720, #2528, #5122). Windows + integrated GPU + driver hiccups can silently lose context; the only recovery is page reload (or detector recreate). HandLandmarker provides no `oncontextlost` hook.
5. **`setInterval` is throttled by Chromium and degrades after MediaPipe loads** (GH #3123 — confirmed for Holistic, same WASM/GL stack). `requestVideoFrameCallback` is the maintainer-recommended pump.
6. **Drawing the video to a canvas every frame is unnecessary work**; passing the `<video>` element directly to `detectForVideo(video, ts)` is the documented path. Canvas is only needed for the minimized-window case, and even then `requestVideoFrameCallback` keeps firing on a playing video element regardless of window minimization.
7. **`min_hand_detection_confidence` is non-monotonic** (GH #5293) — lowering 0.5 → 0.3 can REDUCE detections, not increase them. The user's recent change may have made things worse.
8. **Memory leaks in HandLandmarker GPU delegate fixed in 0.10.31** (GH #5626, #5652). Pin to >= 0.10.31; if older, this alone could explain progressive slowdowns.
9. **Handedness assumes selfie-mirrored input.** Non-mirrored frames produce flipped/confused left/right labels. The HandControl X-flip in IntentEmitter occurs AFTER MediaPipe; if the canvas pumped to MediaPipe is also flipped, the labels will be wrong. If it's NOT flipped, then handedness is correct but the cursor X is mirrored — so the team likely double-corrects, producing the "right=absent left=idle" glitch.
10. **`numHands: 2` roughly doubles inference cost**; `numHands: 1` halves the per-frame budget and is sufficient for cursor control.

**Output:** Returned directly as final assistant message (no .md report per agent rules).
