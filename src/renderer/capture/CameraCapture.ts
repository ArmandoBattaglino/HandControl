// HandControl — CameraCapture (PRD §11.1, TASK #15).
//
// Acquires the default webcam at 1280x720@30fps (idealized; the camera picks
// the closest mode it supports), exposes a hidden <video> element ready for
// `HandLandmarker.detectForVideo`, and surfaces three error kinds via typed
// errors so AppRoot can render a precise HUD message.
//
// `audio: false` is mandatory (PRD §11.1, research C pitfall #1). Even though
// dictation captures audio later via a separate MicCapture path, the camera
// stream MUST NOT carry audio — combined streams trigger a single permission
// prompt that confuses users and an unrelated mic flag in the OS recording UI.

const VIDEO_DEFAULTS: MediaTrackConstraints = {
  width:     { ideal: 1280 },
  height:    { ideal: 720 },
  frameRate: { ideal: 30 },
};

export const DEFAULT_CONSTRAINTS: MediaStreamConstraints = {
  video: VIDEO_DEFAULTS,
  audio: false, // privacy + UX invariant — see header comment
};

/** Discriminated error shapes so AppRoot can format the HUD message precisely. */
export class CameraPermissionDeniedError extends Error {
  readonly kind = 'permission_denied' as const;
  constructor(message = 'Camera access denied — grant permission in Windows Settings') {
    super(message);
    this.name = 'CameraPermissionDeniedError';
  }
}

export class NoCameraDeviceError extends Error {
  readonly kind = 'no_device' as const;
  constructor(message = 'No camera device found — connect a webcam and retry') {
    super(message);
    this.name = 'NoCameraDeviceError';
  }
}

export class CameraUnknownError extends Error {
  readonly kind = 'unknown' as const;
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'CameraUnknownError';
  }
}

export type CameraError =
  | CameraPermissionDeniedError
  | NoCameraDeviceError
  | CameraUnknownError;

export type CameraErrorKind = CameraError['kind'];

export class CameraCapture {
  private stream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private onErrorCb: ((err: CameraError) => void) | null = null;

  constructor(private readonly constraints: MediaStreamConstraints = DEFAULT_CONSTRAINTS) {}

  /** Register an error sink (typically wires to OverlayRenderer.showError). */
  onError(cb: (err: CameraError) => void): void {
    this.onErrorCb = cb;
  }

  getStream(): MediaStream | null {
    return this.stream;
  }

  /**
   * Acquire camera, mount hidden <video>, and resolve once playback has started.
   *
   * Throws (and emits via `onError`) one of three typed errors:
   *  - `CameraPermissionDeniedError` — user denied the OS prompt.
   *  - `NoCameraDeviceError` — no enumerable webcam.
   *  - `CameraUnknownError` — anything else.
   */
  async start(): Promise<HTMLVideoElement> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(this.constraints);
    } catch (err) {
      const mapped = this.mapGetUserMediaError(err);
      this.onErrorCb?.(mapped);
      throw mapped;
    }

    this.stream = stream;

    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    // Hidden but kept in the DOM so requestVideoFrameCallback fires.
    video.style.position = 'absolute';
    video.style.left = '-9999px';
    video.style.top = '-9999px';
    video.style.width = '1px';
    video.style.height = '1px';
    video.srcObject = stream;
    document.body.appendChild(video);
    this.videoEl = video;

    // Await the metadata + a successful play() before returning so the caller
    // can immediately call detectForVideo without racing readyState.
    await new Promise<void>((resolve, reject) => {
      const onLoaded = (): void => {
        video.removeEventListener('loadedmetadata', onLoaded);
        video.removeEventListener('error', onErr);
        video.play().then(() => resolve()).catch((e) => reject(e));
      };
      const onErr = (): void => {
        video.removeEventListener('loadedmetadata', onLoaded);
        video.removeEventListener('error', onErr);
        reject(new Error('video element failed to load metadata'));
      };
      video.addEventListener('loadedmetadata', onLoaded);
      video.addEventListener('error', onErr);
    }).catch((err) => {
      const mapped = new CameraUnknownError('camera initialization failed', err);
      this.onErrorCb?.(mapped);
      this.cleanup();
      throw mapped;
    });

    return video;
  }

  /** Release all camera tracks and detach the hidden <video>. */
  stop(): void {
    this.cleanup();
  }

  private cleanup(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
      if (this.videoEl.parentNode) {
        this.videoEl.parentNode.removeChild(this.videoEl);
      }
      this.videoEl = null;
    }
  }

  private mapGetUserMediaError(err: unknown): CameraError {
    // DOMException name discrimination per spec
    // https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia#exceptions
    if (err && typeof err === 'object' && 'name' in err) {
      const name = (err as { name: unknown }).name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        return new CameraPermissionDeniedError();
      }
      if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        return new NoCameraDeviceError();
      }
    }
    const msg = err instanceof Error ? err.message : 'unknown camera error';
    return new CameraUnknownError(msg, err);
  }
}
