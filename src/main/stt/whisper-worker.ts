/**
 * whisper-worker — BUG-03 (Step 4 of docs/debug/BUG-03-stt-stack-overrun.md).
 *
 * Dedicated Node `worker_threads` Worker that owns the smart-whisper handle
 * and runs `whisper.transcribe` in isolation. Spawned ONCE by STTService
 * with `resourceLimits.stackSizeMb: 16` so the larger thread stack absorbs
 * the worst case of `whisper_init_state` / `whisper_full` allocations.
 *
 * If smart-whisper crashes the worker process anyway (STATUS_STACK_BUFFER_OVERRUN
 * is a hard kernel-level failure that no try/catch can recover from), the
 * Electron main process survives — `worker.on('exit')` in STTService catches
 * the death, surfaces a categorised error to the renderer ("transcribe_failed"),
 * and respawns a fresh worker for the next dictation. The user sees a toast,
 * never an app crash.
 *
 * Privacy invariants (MUST-S-04, MUST-S-05, DEC-016):
 *   - The transcript text exists ONLY inside this worker process during
 *     `transcribe()`. We post it back via `parentPort.postMessage` and then
 *     the local references are dropped.
 *   - We NEVER `console.log` / `console.warn` / `console.error` the transcript.
 *   - We NEVER log the PCM buffer contents (only its byteLength as metadata).
 *
 * Wire protocol (parent → worker):
 *   { type: 'init',       modelPath: string }
 *   { type: 'transcribe', float32: ArrayBuffer, language?: string }
 *   { type: 'shutdown' }
 *
 * Wire protocol (worker → parent):
 *   { type: 'ready' }
 *   { type: 'init-error', error: string }
 *   { type: 'result', segments: Array<{ text: string }> }
 *   { type: 'transcribe-error', error: string }
 */

import { parentPort } from 'node:worker_threads';
import { Whisper } from 'smart-whisper';

if (!parentPort) {
  // Misconfiguration — this file should ONLY be loaded as a Worker entry.
  // Throwing here makes the situation diagnosable; the loader will see the
  // worker exit with a non-zero code immediately.
  throw new Error('whisper-worker: parentPort is null — must be loaded as a Worker');
}

const port = parentPort;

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
    // Categorised error — never include modelPath verbatim (could leak username
    // via Windows %USERPROFILE%). Just the basename is fine.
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
    // Strip every segment to its `.text` field — that's the only thing the
    // parent needs and we deliberately don't ship token IDs / timings back.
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

port.on('message', (msg: ParentMessage) => {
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
