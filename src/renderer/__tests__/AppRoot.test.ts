// HandControl — AppRoot integration tests (TASK #53/#55).
//
// Vitest runs in node — no jsdom. We stub the DOM surface AppRoot needs
// (document.createElement, document.getElementById, document.body, window
// listeners), then mock every renderer module so the orchestration logic is
// exercised in isolation. Privacy checks (forbidden dictate fields) and
// reverse-channel wiring are the load-bearing assertions here.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Module mocks (declared BEFORE the import under test).
// ---------------------------------------------------------------------------

const cameraStartMock = vi.fn(async () => ({ /* HTMLVideoElement */ } as unknown as HTMLVideoElement));
const cameraStopMock = vi.fn();
vi.mock('../capture/CameraCapture', () => ({
  CameraCapture: vi.fn().mockImplementation(() => ({
    start: cameraStartMock,
    stop: cameraStopMock,
    onError: vi.fn(),
    getStream: vi.fn(() => null),
  })),
}));

const trackerInitMock = vi.fn(async () => undefined);
const trackerBindVideoMock = vi.fn();
const trackerOnFrameMock = vi.fn();
const trackerDisposeMock = vi.fn();
vi.mock('../tracking/HandTracker', () => ({
  HandTracker: vi.fn().mockImplementation(() => ({
    init: trackerInitMock,
    bindVideo: trackerBindVideoMock,
    onFrame: trackerOnFrameMock,
    dispose: trackerDisposeMock,
    getFps: vi.fn(() => 30),
    // cursor-smoothness-optimization AC-3.5: AppRoot reads the delegate after
    // init() to surface a CPU-fallback toast. Tests don't care about the
    // result; just need the method to exist and return a typed value.
    getActiveDelegate: vi.fn(() => 'GPU' as const),
  })),
}));

vi.mock('../tracking/GestureClassifier', () => ({
  classifyFrame: vi.fn(() => []),
}));

const overlayStartMock = vi.fn();
const overlayStopMock = vi.fn();
const overlayDisposeMock = vi.fn();
const overlayDrawSkeletonMock = vi.fn();
const overlaySetFsmStateMock = vi.fn();
const overlayShowToastMock = vi.fn();
const overlaySetTranscribingMock = vi.fn();
const overlaySetActiveModeMock = vi.fn();
const overlayToggleCheatsheetMock = vi.fn();
const overlayPlayClickMock = vi.fn();
const overlaySetCalibrationIncompleteMock = vi.fn();
const overlayOnCalibrationBannerClickMock = vi.fn();
const overlaySetWizardMock = vi.fn();
const overlaySetIndicatorStateMock = vi.fn();
const overlaySetIndicatorVisibleMock = vi.fn();
vi.mock('../overlay/OverlayRenderer', () => ({
  OverlayRenderer: vi.fn().mockImplementation(() => ({
    start: overlayStartMock,
    stop: overlayStopMock,
    dispose: overlayDisposeMock,
    drawSkeleton: overlayDrawSkeletonMock,
    setFsmState: overlaySetFsmStateMock,
    showToast: overlayShowToastMock,
    setTranscribing: overlaySetTranscribingMock,
    setActiveMode: overlaySetActiveModeMock,
    toggleCheatsheet: overlayToggleCheatsheetMock,
    playClick: overlayPlayClickMock,
    setCalibrationIncomplete: overlaySetCalibrationIncompleteMock,
    onCalibrationBannerClick: overlayOnCalibrationBannerClickMock,
    setWizard: overlaySetWizardMock,
    setIndicatorState: overlaySetIndicatorStateMock,
    setIndicatorVisible: overlaySetIndicatorVisibleMock,
  })),
}));

const micStartMock = vi.fn(async () => undefined);
const micStopMock = vi.fn(async () => undefined);
vi.mock('../audio/MicCapture', () => ({
  MicCapture: vi.fn().mockImplementation(() => ({
    start: micStartMock,
    stop: micStopMock,
    isRecording: vi.fn(() => false),
    setOnError: vi.fn(),
  })),
}));

const emitterSetCalibrationMock = vi.fn();
const emitterGetCalibrationMock = vi.fn(() => null);
vi.mock('../intents/IntentEmitter', () => ({
  IntentEmitter: vi.fn().mockImplementation(() => ({
    process: vi.fn(),
    setMode: vi.fn(),
    getMode: vi.fn(() => 'IDLE'),
    reset: vi.fn(),
    setCalibration: emitterSetCalibrationMock,
    getCalibration: emitterGetCalibrationMock,
  })),
}));

const wizardStartMock = vi.fn();
const wizardIsRunningMock = vi.fn(() => false);
const wizardRenderMock = vi.fn();
const wizardAbortMock = vi.fn();
vi.mock('../calibration/CalibrationWizard', () => ({
  CalibrationWizard: vi.fn().mockImplementation(() => ({
    start: wizardStartMock,
    isRunning: wizardIsRunningMock,
    render: wizardRenderMock,
    abort: wizardAbortMock,
    skip: vi.fn(),
    getStep: vi.fn(() => 'intro'),
  })),
}));

const settingsToggleMock = vi.fn(async () => undefined);
const settingsCloseMock = vi.fn();
vi.mock('../settings/SettingsPanel', () => ({
  toggleSettingsPanel: settingsToggleMock,
  closePanel: settingsCloseMock,
  isPanelOpen: vi.fn(() => false),
}));

// ---------------------------------------------------------------------------
// Helpers — minimal DOM + window stub
// ---------------------------------------------------------------------------

// We avoid a strict FakeApi interface — Mock typing varies between vitest
// versions and `ReturnType<typeof vi.fn>` is over-narrow on this version.
// The runtime shape is what matters; TS sees `unknown` here.
type FakeApi = Record<string, ReturnType<typeof vi.fn>>;

function makeApi(): {
  api: FakeApi;
  fire: {
    fsm: (e: { state: string; previous: string; reason?: string }) => void;
    toast: (e: { level: string; message: string; durationMs?: number }) => void;
    dictate: (e: { success: boolean; error?: string; [k: string]: unknown }) => void;
    settings: (e: { settings: unknown }) => void;
    controlSource: (e: { source: 'HAND' | 'MOUSE'; previous: 'HAND' | 'MOUSE'; reason: string }) => void;
  };
} {
  const fsmCbs: Array<(e: { state: string; previous: string; reason?: string }) => void> = [];
  const toastCbs: Array<(e: { level: string; message: string; durationMs?: number }) => void> = [];
  const dictateCbs: Array<(e: { success: boolean; error?: string }) => void> = [];
  const settingsCbs: Array<(e: { settings: unknown }) => void> = [];
  const controlSourceCbs: Array<(e: { source: 'HAND' | 'MOUSE'; previous: 'HAND' | 'MOUSE'; reason: string }) => void> = [];

  const ack = async (): Promise<{ ok: true }> => ({ ok: true as const });
  const api = {
    moveCursor: vi.fn(ack),
    click: vi.fn(ack),
    dragStart: vi.fn(ack),
    dragEnd: vi.fn(ack),
    shortcut: vi.fn(ack),
    dictateStart: vi.fn(ack),
    dictateAudioChunk: vi.fn(ack),
    dictateStop: vi.fn(ack),
    pauseToggle: vi.fn(ack),
    panicExit: vi.fn(ack),
    onFsmState: vi.fn((cb: (e: { state: string; previous: string; reason?: string }) => void) => {
      fsmCbs.push(cb);
      return () => { /* off */ };
    }),
    onToast: vi.fn((cb: (e: { level: string; message: string; durationMs?: number }) => void) => {
      toastCbs.push(cb);
      return () => { /* off */ };
    }),
    onDictateResult: vi.fn((cb: (e: { success: boolean; error?: string }) => void) => {
      dictateCbs.push(cb);
      return () => { /* off */ };
    }),
    onSettingsUpdated: vi.fn((cb: (e: { settings: unknown }) => void) => {
      settingsCbs.push(cb);
      return () => { /* off */ };
    }),
    onControlSourceChanged: vi.fn(
      (cb: (e: { source: 'HAND' | 'MOUSE'; previous: 'HAND' | 'MOUSE'; reason: string }) => void) => {
        controlSourceCbs.push(cb);
        return () => { /* off */ };
      },
    ),
    getSettings: vi.fn(async () => ({
      model: 'base',
      modelDownloadedSmall: false,
      backgroundMode: false,
      pausedByDefault: false,
      clickSoundVolume: 0.4,
      filter: { mincutoff: 1.0, beta: 0.007, dcutoff: 1.0 },
      pinchThreshold: 0.05,
      panicHotkey: 'Escape',
      schemaVersion: 2,
      calibration: null,
      calibrationCompleted: true,
    })),
    setSettings: vi.fn(async (patch) => patch),
    downloadModel: vi.fn(async () => undefined),
  } as unknown as FakeApi;

  return {
    api,
    fire: {
      fsm: (e) => fsmCbs.forEach((cb) => cb(e)),
      toast: (e) => toastCbs.forEach((cb) => cb(e as never)),
      dictate: (e) => dictateCbs.forEach((cb) => cb(e)),
      settings: (e) => settingsCbs.forEach((cb) => cb(e)),
      controlSource: (e) => controlSourceCbs.forEach((cb) => cb(e)),
    },
  };
}

// Window/document stubs
const winListeners: Record<string, Array<(e: unknown) => void>> = {};
function installDom(): void {
  const w = globalThis as unknown as Record<string, unknown>;
  w.window = {
    devicePixelRatio: 1,
    addEventListener: vi.fn((type: string, cb: (e: unknown) => void) => {
      (winListeners[type] ??= []).push(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: (e: unknown) => void) => {
      const arr = winListeners[type];
      if (!arr) return;
      const idx = arr.indexOf(cb);
      if (idx >= 0) arr.splice(idx, 1);
    }),
    AudioContext: function () { /* noop */ } as unknown as typeof AudioContext,
  };
  w.AudioContext = (w.window as { AudioContext: unknown }).AudioContext;
  w.requestAnimationFrame = vi.fn(() => 0);
  w.cancelAnimationFrame = vi.fn();
  // Fake document
  const created: HTMLElement[] = [];
  w.document = {
    readyState: 'complete',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getElementById: vi.fn((id: string) => {
      if (id === 'overlay') {
        return makeFakeCanvas();
      }
      return null;
    }),
    createElement: vi.fn((tag: string) => {
      const el = makeFakeElement(tag);
      created.push(el as unknown as HTMLElement);
      return el;
    }),
    body: {
      appendChild: vi.fn(),
      removeChild: vi.fn(),
    },
  };
  // Provide addEventListener proxy on global window object too
  (globalThis as unknown as { addEventListener: typeof window.addEventListener }).addEventListener =
    (w.window as { addEventListener: typeof window.addEventListener }).addEventListener;
  (globalThis as unknown as { removeEventListener: typeof window.removeEventListener }).removeEventListener =
    (w.window as { removeEventListener: typeof window.removeEventListener }).removeEventListener;
}

function makeFakeCanvas(): HTMLCanvasElement {
  const ctx = {
    save: vi.fn(), restore: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(),
    moveTo: vi.fn(), lineTo: vi.fn(), arc: vi.fn(), fill: vi.fn(), stroke: vi.fn(),
    fillText: vi.fn(), measureText: vi.fn(() => ({ width: 64 })), setTransform: vi.fn(),
    quadraticCurveTo: vi.fn(), closePath: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(),
    set fillStyle(_v: string) {}, set strokeStyle(_v: string) {}, set lineWidth(_v: number) {},
    set lineCap(_v: string) {}, set font(_v: string) {}, set textAlign(_v: string) {},
    set textBaseline(_v: string) {}, set shadowBlur(_v: number) {}, set shadowColor(_v: string) {},
    set globalAlpha(_v: number) {},
  };
  return {
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({ width: 1280, height: 720 })),
    width: 1280, height: 720,
    style: {},
  } as unknown as HTMLCanvasElement;
}

function makeFakeElement(tag: string): HTMLElement {
  const el = {
    tagName: tag.toUpperCase(),
    style: {},
    appendChild: vi.fn(),
    removeChild: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setAttribute: vi.fn(),
    classList: { add: vi.fn(), remove: vi.fn() },
    innerHTML: '',
    children: [],
    parentNode: null,
  } as unknown as HTMLElement;
  return el;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AppRoot — bootstrap', () => {
  let api: FakeApi;
  let fire: ReturnType<typeof makeApi>['fire'];

  beforeEach(() => {
    cameraStartMock.mockClear();
    cameraStopMock.mockClear();
    trackerInitMock.mockClear();
    trackerBindVideoMock.mockClear();
    trackerOnFrameMock.mockClear();
    trackerDisposeMock.mockClear();
    overlayStartMock.mockClear();
    overlayStopMock.mockClear();
    overlayDisposeMock.mockClear();
    overlayShowToastMock.mockClear();
    overlaySetFsmStateMock.mockClear();
    overlaySetTranscribingMock.mockClear();
    overlaySetActiveModeMock.mockClear();
    overlayToggleCheatsheetMock.mockClear();
    overlayPlayClickMock.mockClear();
    micStartMock.mockClear();
    micStopMock.mockClear();
    settingsToggleMock.mockClear();
    settingsCloseMock.mockClear();
    overlaySetCalibrationIncompleteMock.mockClear();
    overlayOnCalibrationBannerClickMock.mockClear();
    overlaySetWizardMock.mockClear();
    overlaySetIndicatorStateMock.mockClear();
    overlaySetIndicatorVisibleMock.mockClear();
    emitterSetCalibrationMock.mockClear();
    emitterGetCalibrationMock.mockClear();
    wizardStartMock.mockClear();
    wizardIsRunningMock.mockClear();
    wizardIsRunningMock.mockImplementation(() => false);
    wizardRenderMock.mockClear();
    wizardAbortMock.mockClear();
    for (const k of Object.keys(winListeners)) delete winListeners[k];

    installDom();
    const made = makeApi();
    api = made.api;
    fire = made.fire;
    (globalThis as unknown as { handcontrol: FakeApi }).handcontrol = api;
    (globalThis as unknown as { __HC_TEST__: boolean }).__HC_TEST__ = true;
  });

  afterEach(() => {
    delete (globalThis as { handcontrol?: unknown }).handcontrol;
    delete (globalThis as { __HC_TEST__?: unknown }).__HC_TEST__;
  });

  it('initializes modules in order: overlay.start → camera.start → tracker.init → tracker.bindVideo', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    expect(api.getSettings).toHaveBeenCalledTimes(1);
    expect(overlayStartMock).toHaveBeenCalledTimes(1);
    expect(cameraStartMock).toHaveBeenCalledTimes(1);
    expect(trackerInitMock).toHaveBeenCalledTimes(1);
    expect(trackerBindVideoMock).toHaveBeenCalledTimes(1);
    expect(trackerOnFrameMock).toHaveBeenCalledTimes(1);
  });

  it('subscribes to all four reverse-channel events', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    expect(api.onFsmState).toHaveBeenCalledTimes(1);
    expect(api.onToast).toHaveBeenCalledTimes(1);
    expect(api.onDictateResult).toHaveBeenCalledTimes(1);
    expect(api.onSettingsUpdated).toHaveBeenCalledTimes(1);
  });

  it('on FSM transition INTO DICTATING: starts mic and sets transcribing on overlay', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.fsm({ state: 'DICTATING', previous: 'IDLE', reason: 'left fist held' });
    expect(overlaySetTranscribingMock).toHaveBeenCalledWith(true);
    expect(micStartMock).toHaveBeenCalledTimes(1);
    expect(overlaySetFsmStateMock).toHaveBeenCalledWith('DICTATING', 'left fist held');
  });

  it('on FSM transition OUT OF DICTATING: stops mic and clears transcribing', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.fsm({ state: 'DICTATING', previous: 'IDLE', reason: 'enter' });
    micStartMock.mockClear();
    overlaySetTranscribingMock.mockClear();
    fire.fsm({ state: 'IDLE', previous: 'DICTATING', reason: 'release' });
    expect(overlaySetTranscribingMock).toHaveBeenCalledWith(false);
    expect(micStopMock).toHaveBeenCalled();
  });

  it('on FSM PAUSED: setActiveMode(false)', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.fsm({ state: 'PAUSED', previous: 'CURSOR', reason: 'both palms' });
    expect(overlaySetActiveModeMock).toHaveBeenCalledWith(false);
  });

  it('forwards toast events with valid level enums to overlay.showToast', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.toast({ level: 'warn', message: 'mic permission denied', durationMs: 6000 });
    expect(overlayShowToastMock).toHaveBeenCalledWith({
      level: 'warn',
      message: 'mic permission denied',
      durationMs: 6000,
    });
  });

  it('drops malformed toast (invalid level) without throwing', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.toast({ level: 'critical', message: 'oops' } as unknown as { level: string; message: string });
    expect(overlayShowToastMock).not.toHaveBeenCalled();
  });

  it('dictate:result with privacy-violating field is dropped + toast emitted', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.dictate({ success: true, transcript: 'hello world' } as unknown as { success: boolean });
    // The error toast about leaked transcript fires
    const toastCalls = overlayShowToastMock.mock.calls.map((c) => c[0]);
    expect(toastCalls.some((t) => t.level === 'error' && /Privacy/i.test(t.message))).toBe(true);
  });

  it('dictate:result with success:false emits warn toast with reason', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.dictate({ success: false, error: 'whisper failed' });
    const calls = overlayShowToastMock.mock.calls.map((c) => c[0]);
    expect(calls.some((t) => t.level === 'warn' && /whisper failed/.test(t.message))).toBe(true);
    expect(overlaySetTranscribingMock).toHaveBeenCalledWith(false);
  });

  it('F1 keydown calls overlay.toggleCheatsheet', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    const handlers = winListeners['keydown'] ?? [];
    expect(handlers.length).toBeGreaterThan(0);
    const ev = { key: 'F1', preventDefault: vi.fn() } as unknown as KeyboardEvent;
    for (const h of handlers) h(ev);
    expect(overlayToggleCheatsheetMock).toHaveBeenCalledTimes(1);
  });

  it('F2 keydown invokes toggleSettingsPanel', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    const handlers = winListeners['keydown'] ?? [];
    const ev = { key: 'F2', preventDefault: vi.fn() } as unknown as KeyboardEvent;
    for (const h of handlers) h(ev);
    expect(settingsToggleMock).toHaveBeenCalledTimes(1);
  });

  it('settings:updated event refreshes the cached settings (no throw)', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.settings({ settings: { clickSoundVolume: 0.9, filter: { mincutoff: 1, beta: 0.007, dcutoff: 1 } } });
    // No assertion on overlay — applySettings is currently a no-op accessor;
    // the value exists for future audio-volume routing. Just assert no throw.
    expect(true).toBe(true);
  });

  it('camera failure emits an error toast but does not crash bootstrap', async () => {
    cameraStartMock.mockRejectedValueOnce(new Error('NotAllowedError: denied'));
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    const calls = overlayShowToastMock.mock.calls.map((c) => c[0]);
    expect(calls.some((t) => t.level === 'error' && /denied|Camera/i.test(t.message))).toBe(true);
  });

  it('drops malformed fsm:state event (missing state field) without throwing', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.fsm({ previous: 'IDLE', reason: 'oops' } as unknown as { state: string; previous: string });
    // setFsmState should NOT be called for the malformed event.
    expect(overlaySetFsmStateMock).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Calibration wizard wiring (TASKs #v2.11 / #v2.12)
  // -------------------------------------------------------------------------

  it('first launch (calibrationCompleted=false) auto-starts wizard + shows banner', async () => {
    api.getSettings!.mockImplementationOnce(async () => ({
      model: 'base',
      modelDownloadedSmall: false,
      backgroundMode: false,
      pausedByDefault: false,
      clickSoundVolume: 0.4,
      filter: { mincutoff: 1.0, beta: 0.007, dcutoff: 1.0 },
      pinchThreshold: 0.05,
      panicHotkey: 'Escape',
      schemaVersion: 2,
      calibration: null,
      calibrationCompleted: false,
    }));
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    // BUGFIX (v0.2.0 smoke): wizard auto-launch is now deferred to a
    // setTimeout(0) so the first frame has rendered the live skeleton before
    // the wizard takes the canvas. Flush the macrotask queue here.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(wizardStartMock).toHaveBeenCalledTimes(1);
    expect(overlaySetCalibrationIncompleteMock).toHaveBeenCalledWith(true);
  });

  it('second launch (calibrationCompleted=true) does NOT start wizard', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    expect(wizardStartMock).not.toHaveBeenCalled();
  });

  it('passes existing calibration to IntentEmitter on bootstrap', async () => {
    const cal = {
      activeRect: { x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.9 },
      pinchThreshold: 0.05,
      openPalmRadius: 0.45,
      dominantHand: 'R' as const,
      referenceHandSize: 0.4,
      completedAt: '1970-01-01T00:00:00.000Z',
    };
    api.getSettings!.mockImplementationOnce(async () => ({
      model: 'base',
      modelDownloadedSmall: false,
      backgroundMode: false,
      pausedByDefault: false,
      clickSoundVolume: 0.4,
      filter: { mincutoff: 1.0, beta: 0.007, dcutoff: 1.0 },
      pinchThreshold: 0.05,
      panicHotkey: 'Escape',
      schemaVersion: 2,
      calibration: cal,
      calibrationCompleted: true,
    }));
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    expect(emitterSetCalibrationMock).toHaveBeenCalledWith(cal);
  });

  it('settings:updated pushes new calibration into emitter + toggles banner', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    emitterSetCalibrationMock.mockClear();
    overlaySetCalibrationIncompleteMock.mockClear();

    fire.settings({
      settings: {
        calibration: null,
        calibrationCompleted: false,
        clickSoundVolume: 0.5,
        filter: { mincutoff: 1, beta: 0.007, dcutoff: 1 },
      } as unknown as Record<string, unknown>,
    });
    expect(emitterSetCalibrationMock).toHaveBeenCalledWith(null);
    expect(overlaySetCalibrationIncompleteMock).toHaveBeenCalledWith(true);
  });

  it('calls onCalibrationBannerClick once during bootstrap (banner click reopens wizard)', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    expect(overlayOnCalibrationBannerClickMock).toHaveBeenCalledTimes(1);
    // Simulate the banner click → wizard starts.
    const cb = overlayOnCalibrationBannerClickMock.mock.calls[0]![0] as () => void;
    wizardStartMock.mockClear();
    cb();
    expect(wizardStartMock).toHaveBeenCalledTimes(1);
  });

  it('exposes startCalibrationWizard on the boot handle (TASK #v2.17 plumbing)', async () => {
    const { bootstrap } = await import('../AppRoot');
    const handle = await bootstrap();
    wizardStartMock.mockClear();
    handle.startCalibrationWizard();
    expect(wizardStartMock).toHaveBeenCalledTimes(1);
  });

  // -------------------------------------------------------------------------
  // Wizard render fix — Option A (v0.2.0)
  //
  // Wizard rendering moved INTO OverlayRenderer's RAF/draw() pass via
  // overlay.setWizard(). AppRoot must (a) hand the wizard to the overlay on
  // start, (b) clear it on completion/skip, and (c) NO LONGER call
  // wizard.render() from tracker.onFrame.
  // -------------------------------------------------------------------------

  it('startCalibrationWizard wires the wizard into OverlayRenderer via setWizard()', async () => {
    const { bootstrap } = await import('../AppRoot');
    const handle = await bootstrap();
    overlaySetWizardMock.mockClear();
    handle.startCalibrationWizard();
    // setWizard called with the wizard instance (truthy non-null object).
    expect(overlaySetWizardMock).toHaveBeenCalledTimes(1);
    const arg = overlaySetWizardMock.mock.calls[0]![0];
    expect(arg).toBeTruthy();
    expect(typeof (arg as { isRunning: () => boolean }).isRunning).toBe('function');
    expect(typeof (arg as { render: (n: number) => void }).render).toBe('function');
  });

  it('completing the wizard clears it from the overlay (setWizard(null))', async () => {
    const { CalibrationWizard } = await import('../calibration/CalibrationWizard');
    const { bootstrap } = await import('../AppRoot');
    const handle = await bootstrap();
    overlaySetWizardMock.mockClear();
    handle.startCalibrationWizard();
    // The mocked CalibrationWizard ctor was called with our opts. Pull
    // onComplete out and invoke it with a synthetic CalibrationData.
    const ctorCalls = (CalibrationWizard as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const opts = ctorCalls[ctorCalls.length - 1]![0] as {
      onComplete: (cal: unknown) => void;
    };
    overlaySetWizardMock.mockClear();
    opts.onComplete({
      activeRect: { x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.9 },
      pinchThreshold: 0.05,
      openPalmRadius: 0.45,
      dominantHand: 'R',
      referenceHandSize: 0.4,
      completedAt: '1970-01-01T00:00:00.000Z',
    });
    expect(overlaySetWizardMock).toHaveBeenCalledWith(null);
  });

  it('skipping the wizard clears it from the overlay (setWizard(null))', async () => {
    const { CalibrationWizard } = await import('../calibration/CalibrationWizard');
    const { bootstrap } = await import('../AppRoot');
    const handle = await bootstrap();
    handle.startCalibrationWizard();
    const ctorCalls = (CalibrationWizard as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const opts = ctorCalls[ctorCalls.length - 1]![0] as { onSkip: () => void };
    overlaySetWizardMock.mockClear();
    opts.onSkip();
    expect(overlaySetWizardMock).toHaveBeenCalledWith(null);
  });

  // -------------------------------------------------------------------------
  // Indicator banner wiring (Blocco 6 — cursor-control-and-state-indicator.md)
  // -------------------------------------------------------------------------

  it('primes the overlay banner to "Hand Control" on bootstrap (FSM=IDLE, Source=HAND defaults)', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    // refreshIndicator runs once at the end of bootstrap setup.
    const states = overlaySetIndicatorStateMock.mock.calls.map((c) => c[0]);
    expect(states).toContain('Hand Control');
  });

  it('updates indicator banner on fsm:state DICTATING → "Dictating"', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    overlaySetIndicatorStateMock.mockClear();
    fire.fsm({ state: 'DICTATING', previous: 'IDLE', reason: 'PTT' });
    expect(overlaySetIndicatorStateMock).toHaveBeenCalledWith('Dictating');
  });

  it('updates indicator banner on fsm:state PAUSED → "Paused"', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    overlaySetIndicatorStateMock.mockClear();
    fire.fsm({ state: 'PAUSED', previous: 'CURSOR', reason: 'both palms' });
    expect(overlaySetIndicatorStateMock).toHaveBeenCalledWith('Paused');
  });

  it('updates indicator banner on control:source-changed MOUSE → "Mouse Control"', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    overlaySetIndicatorStateMock.mockClear();
    fire.controlSource({ source: 'MOUSE', previous: 'HAND', reason: 'auto-detect' });
    expect(overlaySetIndicatorStateMock).toHaveBeenCalledWith('Mouse Control');
  });

  it('flipping back to HAND while FSM in CURSOR shows "Hand Control"', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.controlSource({ source: 'MOUSE', previous: 'HAND', reason: 'auto-detect' });
    fire.fsm({ state: 'CURSOR', previous: 'IDLE', reason: 'right hand' });
    overlaySetIndicatorStateMock.mockClear();
    fire.controlSource({ source: 'HAND', previous: 'MOUSE', reason: 'rpc' });
    expect(overlaySetIndicatorStateMock).toHaveBeenCalledWith('Hand Control');
  });

  it('PAUSED dominates over MOUSE: enter MOUSE then PAUSED → "Paused"', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    fire.controlSource({ source: 'MOUSE', previous: 'HAND', reason: 'auto-detect' });
    overlaySetIndicatorStateMock.mockClear();
    fire.fsm({ state: 'PAUSED', previous: 'CURSOR', reason: 'both palms' });
    expect(overlaySetIndicatorStateMock).toHaveBeenCalledWith('Paused');
  });

  it('honors settings.stateIndicator.showBanner=false on bootstrap (calls setIndicatorVisible(false))', async () => {
    api.getSettings!.mockImplementationOnce(async () => ({
      model: 'base',
      modelDownloadedSmall: false,
      backgroundMode: false,
      pausedByDefault: false,
      clickSoundVolume: 0.4,
      filter: { mincutoff: 1.0, beta: 0.007, dcutoff: 1.0 },
      pinchThreshold: 0.05,
      panicHotkey: 'Escape',
      schemaVersion: 2,
      calibration: null,
      calibrationCompleted: true,
      stateIndicator: {
        showBanner: false,
        showMiniOverlay: true,
        miniOverlayX: -1,
        miniOverlayY: -1,
      },
    }));
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    expect(overlaySetIndicatorVisibleMock).toHaveBeenCalledWith(false);
  });

  it('settings:updated with stateIndicator.showBanner=true re-shows the banner', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    overlaySetIndicatorVisibleMock.mockClear();
    fire.settings({
      settings: {
        clickSoundVolume: 0.4,
        filter: { mincutoff: 1, beta: 0.007, dcutoff: 1 },
        stateIndicator: {
          showBanner: true,
          showMiniOverlay: true,
          miniOverlayX: -1,
          miniOverlayY: -1,
        },
      } as unknown as Record<string, unknown>,
    });
    expect(overlaySetIndicatorVisibleMock).toHaveBeenCalledWith(true);
  });

  // -------------------------------------------------------------------------
  // Lag-when-minimized fix (v0.2.0)
  //
  // When document.hidden=true the renderer is invisible. AppRoot's per-frame
  // closure must skip overlay.drawSkeleton (it can't paint anyway) but
  // continue to drive emitter.process / dispatcher.process so functionality
  // (cursor, gestures) keeps working in the background.
  // -------------------------------------------------------------------------

  it('skips overlay.drawSkeleton when document.hidden=true (functionality keeps running)', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    const onFrame = trackerOnFrameMock.mock.calls[0]![0] as
      (r: { landmarks: unknown[]; handedness: unknown[] }, t: number) => void;
    overlayDrawSkeletonMock.mockClear();
    // Force document.hidden=true.
    Object.defineProperty(globalThis.document, 'hidden', { configurable: true, get: () => true });
    onFrame({ landmarks: [], handedness: [] }, 5000);
    expect(overlayDrawSkeletonMock).not.toHaveBeenCalled();
    // Restore for the next test.
    Object.defineProperty(globalThis.document, 'hidden', { configurable: true, get: () => false });
  });

  it('still calls overlay.drawSkeleton when document.hidden=false', async () => {
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    const onFrame = trackerOnFrameMock.mock.calls[0]![0] as
      (r: { landmarks: unknown[]; handedness: unknown[] }, t: number) => void;
    overlayDrawSkeletonMock.mockClear();
    Object.defineProperty(globalThis.document, 'hidden', { configurable: true, get: () => false });
    onFrame({ landmarks: [], handedness: [] }, 5000);
    expect(overlayDrawSkeletonMock).toHaveBeenCalledTimes(1);
  });

  it('tracker.onFrame does NOT call wizard.render() — render is now driven by OverlayRenderer', async () => {
    // Setup: first launch path (calibrationCompleted=false) so a wizard exists.
    api.getSettings!.mockImplementationOnce(async () => ({
      model: 'base',
      modelDownloadedSmall: false,
      backgroundMode: false,
      pausedByDefault: false,
      clickSoundVolume: 0.4,
      filter: { mincutoff: 1.0, beta: 0.007, dcutoff: 1.0 },
      pinchThreshold: 0.05,
      panicHotkey: 'Escape',
      schemaVersion: 2,
      calibration: null,
      calibrationCompleted: false,
    }));
    wizardIsRunningMock.mockImplementation(() => true);
    const { bootstrap } = await import('../AppRoot');
    await bootstrap();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    // Grab the onFrame callback registered by AppRoot.
    expect(trackerOnFrameMock).toHaveBeenCalledTimes(1);
    const onFrame = trackerOnFrameMock.mock.calls[0]![0] as
      (r: { landmarks: unknown[]; handedness: unknown[] }, t: number) => void;
    wizardRenderMock.mockClear();
    onFrame({ landmarks: [], handedness: [] }, 1234);
    // The renderer no longer drives the wizard from this hook.
    expect(wizardRenderMock).not.toHaveBeenCalled();
  });
});
