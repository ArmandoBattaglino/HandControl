// HandControl — CameraCapture unit tests (TASK #16 sub-gate).
//
// Since vitest runs in node by default (no jsdom installed), we stub the
// minimum DOM surface (`document`, `navigator.mediaDevices`, `HTMLVideoElement`)
// directly on `globalThis`. This is enough for CameraCapture's two paths:
//   - getUserMedia → constraint shape + audio:false
//   - error mapping (NotAllowedError / NotFoundError → typed errors)

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  CameraCapture,
  CameraPermissionDeniedError,
  NoCameraDeviceError,
  CameraUnknownError,
  DEFAULT_CONSTRAINTS,
} from '../capture/CameraCapture';

// --- DOM/global stubs ------------------------------------------------------

interface FakeTrack {
  readyState: 'live' | 'ended';
  stop(): void;
}
interface FakeStream {
  getTracks(): FakeTrack[];
}

class FakeVideoElement {
  autoplay = false;
  playsInline = false;
  muted = false;
  style: Record<string, string> = {};
  srcObject: FakeStream | null = null;
  parentNode: { removeChild(c: FakeVideoElement): void } | null = null;
  videoWidth = 1280;
  videoHeight = 720;
  private listeners = new Map<string, Array<() => void>>();

  addEventListener(name: string, cb: () => void): void {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name)!.push(cb);
  }
  removeEventListener(name: string, cb: () => void): void {
    const arr = this.listeners.get(name);
    if (!arr) return;
    const i = arr.indexOf(cb);
    if (i >= 0) arr.splice(i, 1);
  }
  dispatch(name: string): void {
    for (const cb of this.listeners.get(name) ?? []) cb();
  }
  play(): Promise<void> { return Promise.resolve(); }
}

let lastVideo: FakeVideoElement | null = null;

function installDom(): void {
  lastVideo = null;
  const fakeBody = {
    children: [] as FakeVideoElement[],
    appendChild(v: FakeVideoElement): void {
      v.parentNode = {
        removeChild: (c) => {
          const i = fakeBody.children.indexOf(c);
          if (i >= 0) fakeBody.children.splice(i, 1);
        },
      };
      fakeBody.children.push(v);
      // Fire loadedmetadata on next microtask so start() sees the event.
      queueMicrotask(() => v.dispatch('loadedmetadata'));
    },
  };
  (globalThis as any).document = {
    createElement: (tag: string): FakeVideoElement => {
      if (tag !== 'video') throw new Error(`unexpected createElement(${tag})`);
      const v = new FakeVideoElement();
      lastVideo = v;
      return v;
    },
    body: fakeBody,
  };
}

function setNavigator(value: unknown): void {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value,
  });
}

function uninstallDom(): void {
  delete (globalThis as any).document;
  setNavigator(undefined);
  lastVideo = null;
}

// --- Tests -----------------------------------------------------------------

describe('DEFAULT_CONSTRAINTS', () => {
  it('explicitly sets audio:false (privacy + UX invariant)', () => {
    expect(DEFAULT_CONSTRAINTS.audio).toBe(false);
  });

  it('targets 1280x720@30 ideal video (60 fps is attempted in start() tier-1 then falls back)', () => {
    const v = DEFAULT_CONSTRAINTS.video as MediaTrackConstraints;
    expect((v.width as { ideal: number }).ideal).toBe(1280);
    expect((v.height as { ideal: number }).ideal).toBe(720);
    // DEFAULT_CONSTRAINTS specifica 30 fps come safe baseline. La logica
    // in start() prova prima 60 fps (HIGH_FPS_CONSTRAINTS) e ricade su 30
    // fps se la webcam non lo supporta — vedi commento in CameraCapture.ts.
    expect((v.frameRate as { ideal: number }).ideal).toBe(30);
  });
});

describe('CameraCapture.start()', () => {
  beforeEach(installDom);
  afterEach(uninstallDom);

  it('passes audio:false to getUserMedia', async () => {
    const tracks: FakeTrack[] = [{ readyState: 'live', stop() { this.readyState = 'ended'; } }];
    const stream: FakeStream = { getTracks: () => tracks };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    setNavigator({ mediaDevices: { getUserMedia } });

    const cap = new CameraCapture();
    await cap.start();

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    const args = getUserMedia.mock.calls[0]![0];
    expect(args.audio).toBe(false);
    expect(args.video).toBeTruthy();
  });

  it('returns a video element with the stream attached', async () => {
    const tracks: FakeTrack[] = [{ readyState: 'live', stop() { this.readyState = 'ended'; } }];
    const stream: FakeStream = { getTracks: () => tracks };
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) } });
    const cap = new CameraCapture();
    const video = await cap.start();
    expect(video).toBe(lastVideo);
    expect(video.srcObject).toBe(stream);
    expect(cap.getStream()).toBe(stream);
  });

  it('maps NotAllowedError → CameraPermissionDeniedError', async () => {
    const err = new Error('denied');
    err.name = 'NotAllowedError';
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(err) } });
    const cap = new CameraCapture();
    let captured: unknown = null;
    cap.onError((e) => (captured = e));
    await expect(cap.start()).rejects.toBeInstanceOf(CameraPermissionDeniedError);
    expect(captured).toBeInstanceOf(CameraPermissionDeniedError);
    expect((captured as CameraPermissionDeniedError).kind).toBe('permission_denied');
  });

  it('maps NotFoundError → NoCameraDeviceError', async () => {
    const err = new Error('not found');
    err.name = 'NotFoundError';
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(err) } });
    const cap = new CameraCapture();
    await expect(cap.start()).rejects.toBeInstanceOf(NoCameraDeviceError);
  });

  it('maps unrecognized errors → CameraUnknownError', async () => {
    const err = new Error('weird');
    err.name = 'WeirdNetworkError';
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(err) } });
    const cap = new CameraCapture();
    await expect(cap.start()).rejects.toBeInstanceOf(CameraUnknownError);
  });
});

describe('CameraCapture.stop()', () => {
  beforeEach(installDom);
  afterEach(uninstallDom);

  it('ends every track on stop()', async () => {
    const t1: FakeTrack = { readyState: 'live', stop() { this.readyState = 'ended'; } };
    const t2: FakeTrack = { readyState: 'live', stop() { this.readyState = 'ended'; } };
    const stream: FakeStream = { getTracks: () => [t1, t2] };
    setNavigator({ mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) } });
    const cap = new CameraCapture();
    await cap.start();
    cap.stop();
    expect(t1.readyState).toBe('ended');
    expect(t2.readyState).toBe('ended');
    expect(cap.getStream()).toBeNull();
  });
});
