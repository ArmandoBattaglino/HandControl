/**
 * whisper-utility — BUG-03 Round 8 (docs/debug/BUG-03-task-plan.md).
 *
 * Entry point for the smart-whisper UtilityProcess. Replaces the previous
 * Worker thread implementation (whisper-worker.ts) — see BUG-03 doc rounds
 * 4-7 for why a Worker thread was insufficient: a STATUS_STACK_BUFFER_OVERRUN
 * inside whisper.cpp killed the entire Electron main process, because Node
 * worker_threads share the parent process. Electron's `utilityProcess.fork`
 * spawns a SEPARATE OS process; a native crash here cannot terminate the
 * main. The main's STTService just observes `'exit' code≠0` and surfaces
 * `transcribe_failed`.
 *
 * Wire protocol (parent → utility):
 *   { type: 'init',       modelPath: string }
 *   { type: 'transcribe', float32: ArrayBuffer, language?: string }
 *   { type: 'shutdown' }
 *
 * Wire protocol (utility → parent):
 *   { type: 'ready' }
 *   { type: 'init-error', error: string }
 *   { type: 'result', segments: Array<{ text: string }> }
 *   { type: 'transcribe-error', error: string }
 *
 * Privacy invariants (MUST-S-04, MUST-S-05, DEC-016):
 *   - The transcript exists ONLY inside this UtilityProcess during transcribe.
 *     We post the per-segment `.text` back via `process.parentPort.postMessage`
 *     and drop local references immediately.
 *   - We NEVER `console.log` / `console.warn` / `console.error` the transcript.
 *   - We NEVER log the PCM buffer contents (only its byteLength as metadata).
 *
 * IMPORTANT: this file MUST be bundled to a standalone CJS file at
 * `dist/main/whisper-utility.js`. Electron's `utilityProcess.fork(modulePath)`
 * loads the file from disk; it cannot read from inside `app.asar`. The
 * `electron-builder.config.cjs` `asarUnpack` rule for this file MUST be in
 * place for packaged builds.
 */

import { Whisper } from 'smart-whisper';

// `process.parentPort` is the IPC bridge to the spawning Electron main.
// It is set ONLY when this module runs inside an Electron UtilityProcess.
// We narrow the type with a runtime check so a misuse (loading this file
// from a plain Node context) fails fast with a clear error.
interface UtilityParentPort {
  on: (event: 'message', listener: (e: { data: unknown }) => void) => void;
  postMessage: (msg: unknown) => void;
}
const candidatePort = (process as unknown as { parentPort?: UtilityParentPort }).parentPort;

if (!candidatePort) {
  // Misconfiguration — this file should only be loaded as a UtilityProcess.
  // eslint-disable-next-line no-console
  console.error('whisper-utility: process.parentPort is null — must be loaded via utilityProcess.fork');
  process.exit(2);
}

// After the early-exit above we know candidatePort is defined; alias to
// a non-optional binding so TS narrows correctly in async closures.
const port: UtilityParentPort = candidatePort;

let whisper: Whisper | null = null;

type ParentMessage =
  | { type: 'init'; modelPath: string }
  | { type: 'transcribe'; float32: ArrayBuffer; language?: string }
  | { type: 'shutdown' };

async function handleInit(modelPath: string): Promise<void> {
  try {
    whisper = new Whisper(modelPath, { gpu: false });
    await whisper.load();
    port.postMessage({ type: 'ready' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown';
    // We log the categorised error message but NOT the full modelPath, which
    // can include the user's Windows username via %USERPROFILE%.
    port.postMessage({ type: 'init-error', error: message });
    whisper = null;
  }
}

async function handleTranscribe(buf: ArrayBuffer, language?: string): Promise<void> {
  if (!whisper) {
    port.postMessage({ type: 'transcribe-error', error: 'not_initialised' });
    return;
  }
  // Reconstruct the Float32Array view from the transferred ArrayBuffer.
  const float = new Float32Array(buf);
  try {
    const task = await whisper.transcribe(float, {
      language: language as string,
      no_timestamps: true,
      print_progress: false,
      print_realtime: false,
      print_special: false,
      print_timestamps: false,
      debug_mode: false,
      suppress_blank: true,
    });
    const segments = await task.result;
    // Strip every segment to its `.text` field — that's all the parent
    // needs. We deliberately don't ship token IDs or timings back.
    const safeSegments = segments.map((seg) => ({ text: (seg as { text: string }).text }));
    port.postMessage({ type: 'result', segments: safeSegments });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown';
    port.postMessage({ type: 'transcribe-error', error: message });
  }
}

async function handleShutdown(): Promise<void> {
  if (whisper) {
    try {
      await whisper.free();
    } catch {
      // best-effort; we're about to exit anyway
    }
    whisper = null;
  }
  process.exit(0);
}

port.on('message', (e: { data: unknown }) => {
  // UtilityProcess wraps messages in { data: ... } per Electron's
  // MessageEvent shape. Worker threads got the payload directly; we need
  // to unwrap.
  const msg = e?.data as ParentMessage | undefined;
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'init':
      void handleInit(msg.modelPath);
      break;
    case 'transcribe':
      void handleTranscribe(msg.float32, msg.language);
      break;
    case 'shutdown':
      void handleShutdown();
      break;
  }
});
