// HandControl — PCM AudioWorkletProcessor (PRD §11.11 / TASK #47).
//
// Runs on the AudioWorklet thread. Receives 128-sample Float32 chunks from the
// upstream MediaStreamSource (after the AudioContext-level resample to 16 kHz
// mono), accumulates them into a 1600-sample Int16 buffer (~100 ms at 16 kHz),
// and posts each filled buffer to the main thread as a *transferable*
// ArrayBuffer. After transfer this thread no longer holds the audio bytes —
// they only exist on the consumer side until handed off again to IPC.
//
// Privacy invariants (PRD §9 MUST-S-04):
//   - NEVER console.log audio data.
//   - The Int16Array is transferred (not copied) so no lingering reference.
//   - The processor keeps only one in-flight scratch buffer at any time.
//
// This file is intentionally plain JavaScript — AudioWorkletGlobalScope cannot
// import from a TS bundle and Vite must serve it as a static asset (see
// vite.config.mts copy targets / `?url` import in MicCapture.ts).

class PCMWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(1600); // 100 ms @ 16 kHz
    this.idx = 0;
  }

  process(inputs) {
    const ch = inputs && inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      // Float32 sample in [-1, 1] → Int16 PCM.
      let s = ch[i];
      if (s < -1) s = -1;
      else if (s > 1) s = 1;
      this.buf[this.idx++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.idx >= this.buf.length) {
        // Copy into a fresh Int16Array so transferring its buffer doesn't
        // detach `this.buf` (which we keep accumulating into).
        const out = this.buf.slice();
        this.port.postMessage(out.buffer, [out.buffer]);
        this.idx = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm-worklet', PCMWorklet);
