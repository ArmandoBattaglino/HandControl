---
name: Whisper Italian STT in Electron
topic: stt-whisper-italian
source: web research 2026
relevant_to: backend-dev, architect
---

# Research A: Whisper Italian STT

## Question
What is the current best practice in 2026 for integrating whisper.cpp into an Electron app on Windows for Italian-language push-to-talk dictation? Specifically:
1. Which npm wrapper is most maintained — `nodejs-whisper` vs `smart-whisper` vs `whisper-node`?
2. What is realistic CPU-only transcription latency on a typical i7 for a 5-second utterance with the `base` multilingual model?
3. How should mic audio be captured for the Node.js main process — sox CLI, naudiodon native addon, or renderer-side `MediaRecorder` shipped to main over IPC?
4. Is there a meaningful Italian-vs-English WER gap on `base`? Should we recommend `small` (~500 MB) instead?

## Findings (synthesized from 7 searches, May 2026)

### 1. npm wrapper landscape
Three candidate packages, ranked by maintenance signal:

- **`nodejs-whisper` (ChetanXpro)** — most active. Latest version 0.3.0 published roughly 2-3 weeks before this research (as of May 2026), 17 dependent projects on npm. Auto-converts arbitrary input to 16 kHz mono WAV (which whisper.cpp requires) and emits `.txt/.srt/.vtt/.json/.lrc`. Spawns the compiled `main` whisper.cpp binary under the hood — simple, predictable, but NOT a streaming/persistent-model API: each call reloads the model unless cached.
- **`smart-whisper` (JacobLinCool)** — native Node addon (N-API), not a CLI wrapper. Loads the model once and supports parallel inferences with automatic offload/reload and a built-in model manager. Cross-platform prebuilds for Windows/macOS/Linux. Caveat: latest 0.8.1 was published roughly a year ago — slower release cadence than `nodejs-whisper`, but the design is more appropriate for a long-lived Electron process that must not pay model-load cost on every PTT release.
- **`whisper-node` (ariym)** — last published ~2 years ago. Effectively unmaintained. Skip.

### 2. CPU latency expectations (base multilingual, ~140 MB)
The clearest published data point is from whisper.cpp's own benchmark page: an 11-second JFK clip transcribes in **~363 ms total** on a 2015 dual-core 3.1 GHz i7 with the base model — i.e. roughly **30x real-time** on aging silicon. A modern desktop i7 (8+ cores, AVX2/AVX-512) is materially faster. Realistic budget for a 5-second Italian utterance on a contemporary i7: **~150-300 ms wall time**, comfortably below the ~500 ms perceptual threshold for "instant" feedback after the user releases the fist gesture. Note this is offline batch decode of a closed utterance (PTT model), not streaming — so the inherent 30 s chunking of streaming whisper does not apply.

### 3. Mic capture path
Three options surfaced; strong recommendation for the renderer-IPC path:

- **`sox` CLI via `node-microphone` / `node-audiorecorder` / `mic`** — works, but requires shipping the SoX binary alongside the Electron app on Windows, which complicates packaging and antivirus signing. SoX is also a separate process boundary you must keep alive.
- **`naudiodon` (PortAudio binding)** — native, no external binary, but is a native addon needing per-Electron-version rebuilds (`electron-rebuild`); historically thin Windows-on-ARM support and sporadic maintenance.
- **Renderer `MediaRecorder` / `getUserMedia` → IPC `Buffer` → main** (RECOMMENDED) — Electron already grants the renderer Chromium's full WebRTC mic stack, which handles Windows WASAPI, device picking, gain, and permission UI for free. Capture PCM in the renderer, send the raw `ArrayBuffer` to main via `ipcRenderer.invoke` (structured-clone safe for typed arrays), and feed the buffer to whisper.cpp. Only constraint: don't try to send DOM objects (MediaStream itself, Blob via File handle, etc.) — convert to `ArrayBuffer`/`Buffer` first.

### 4. Italian accuracy: base vs small
Italian is in Whisper's top accuracy tier alongside English, German, and Spanish (per Speechly's WER analysis and OpenAI's own published per-language tables on FLEURS/Common Voice). Specific numeric gaps for Italian base→small were not directly retrievable in this round, but multiple sources (OpenWhispr, Voibe, Whishper docs) consistently note that for non-English the jump from base to small is more meaningful than for English: base is acceptable for English dictation but small is the practical floor for clean non-English transcription quality. Whisper's own README appendix (D.1/D.2) is the authoritative table.

## Key Takeaways
- Use **`smart-whisper`** if persistent in-memory model loading matters (it does for PTT — no cold-load on every fist release). Fall back to **`nodejs-whisper`** only if `smart-whisper` fails to install on the target Windows toolchain.
- Avoid `whisper-node` (stale) and avoid bundling SoX (packaging pain).
- Capture audio in the **renderer** via `MediaRecorder` and ship raw PCM buffers to the **main** process over IPC — simpler than naudiodon, no native rebuilds, leverages Chromium's mic stack.
- For an Italian-first user, **`small` (~466 MB) is the safer default** despite the size cost; `base` (~140 MB) is the fallback if disk/RAM pressure is real. The 2-day MVP can ship `base` and expose a model picker as a follow-up.
- 5-second utterance latency on `base` on a modern i7 is ~150-300 ms — within UX budget. `small` will roughly 3-4x that to ~600 ms-1.2 s, still acceptable for PTT-release-then-paste UX but no longer "instant."

## Implications for HandControl
1. **Architecture**: Keep mic capture in the renderer, not main. The CLAUDE-MD line "Whisper runs in main process, owns the mic exclusively" should be relaxed to "Whisper runs in main; renderer captures mic and streams PCM to main over IPC; main holds exclusive transcription rights." This is materially less code and avoids native build pain on Windows.
2. **Wrapper choice**: Default to `smart-whisper` for persistent model residency (PTT means dozens of inferences per session — model load cost matters). Document fallback to `nodejs-whisper` if Windows install fails.
3. **Model choice**: Ship **two options** — `base` (default for first-run, fast download, ~140 MB) and `small` (recommended for Italian, ~466 MB). Add a one-click switch in settings. Default to `small` if disk allows; user is Italian-primary.
4. **Latency budget**: Plan for ~300 ms (base) or ~1 s (small) between fist-release and pasted text on i7. This is fine for dictation UX but worth surfacing a "transcribing..." indicator.
5. **In-memory only**: `smart-whisper`'s offload/reload is safe with the no-persist rule — model files are on disk (those are weights, not transcripts), but transcripts never need to leave memory. Confirm the wrapper does not log transcripts to any debug file.
6. **Verify before building**: Italian-specific WER numbers for base vs small were not directly confirmed in this research round — backend-dev should do a 30-second sanity test with both models on a real Italian sample before committing.

## Sources
- [nodejs-whisper - npm](https://www.npmjs.com/package/nodejs-whisper)
- [ChetanXpro/nodejs-whisper - GitHub](https://github.com/ChetanXpro/nodejs-whisper)
- [smart-whisper - npm](https://www.npmjs.com/package/smart-whisper)
- [JacobLinCool/smart-whisper - GitHub](https://github.com/JacobLinCool/smart-whisper)
- [whisper-node - npm](https://www.npmjs.com/package/whisper-node)
- [whisper.cpp Performance Benchmarks - OpenBenchmarking.org](https://openbenchmarking.org/performance/test/pts/whisper-cpp/bba40be5b54aebfa2f7be27b6d5384dadef5d6d0)
- [whisper.cpp benchmark results - GitHub Issue #89](https://github.com/ggml-org/whisper.cpp/issues/89)
- [AI Engineering: whisper.cpp benchmarking - Medium](https://medium.com/@dzianisv/new-to-ai-whisper-cpp-benchmarking-on-my-hardware-3fdf1c967516)
- [Whisper Model Sizes Explained - OpenWhispr](https://openwhispr.com/blog/whisper-model-sizes-explained)
- [Analyzing Whisper ASR Accuracy: WER Across Languages - Speechly](https://www.speechly.com/blog/analyzing-open-ais-whisper-asr-models-word-error-rates-across-languages)
- [How Accurate Is Whisper in 2026? - NovaScribe](https://novascribe.ai/how-accurate-is-whisper)
- [Best Local Whisper Model 2026 - Voibe](https://www.getvoibe.com/resources/best-local-whisper-model-superwhisper/)
- [openai/whisper README - GitHub](https://github.com/openai/whisper/blob/main/README.md)
- [Electron IPC tutorial](https://www.electronjs.org/docs/latest/tutorial/ipc)
- [Recording system audio in Electron - Strongly Typed](https://stronglytyped.uk/articles/recording-system-audio-electron-macos-approaches)
- [node-microphone - npm](https://www.npmjs.com/package/node-microphone)
- [node-audiorecorder - npm](https://www.npmjs.com/package/node-audiorecorder)
- [mic - npm](https://www.npmjs.com/package/mic)

## Caveats
- Italian-specific WER numbers (base vs small on FLEURS/Common Voice) were not directly extracted in this research; treat the "small recommended for Italian" claim as community consensus, not a measured figure. Backend-dev should A/B both on real audio before locking the default.
- `smart-whisper`'s last npm publish is ~12 months old. Stable but verify it builds against the Electron/Node version this project pins. If not, fall back to `nodejs-whisper`.
- Latency figures are extrapolated from a 2015 dual-core i7 benchmark. Modern i7s should be faster, but the user's specific CPU should be measured on day 1 of the sprint.
- `nodejs-whisper` shells out to the whisper.cpp `main` binary, which means model is reloaded each call unless the wrapper caches the process. For PTT this matters — confirm before choosing it as the path.
