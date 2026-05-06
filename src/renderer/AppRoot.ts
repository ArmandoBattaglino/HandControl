// HandControl — Renderer AppRoot (PRD §11.18, TASK #53).
//
// This is the top-level orchestration module for the renderer process. It
// wires every renderer module together and is the only place where DOM-level
// concerns (canvas mount, video element creation, keydown listener) live.
//
// Boot sequence (single, deterministic, awaitable):
//   1. Resolve the canvas + video DOM nodes (declared in index.html).
//   2. Read persisted settings from main via the preload bridge.
//   3. Construct CameraCapture, HandTracker, OverlayRenderer, MicCapture,
//      IntentEmitter — in that order, no circular deps.
//   4. `await camera.start()` then `tracker.init()` then `tracker.bindVideo()`
//      then `overlay.start()`. Each step's failure surfaces via a toast.
//   5. Subscribe to all four reverse-channel events (fsm:state, toast:show,
//      dictate:result, settings:updated). Mic capture is started/stopped on
//      the DICTATING boundary by the FSM listener.
//   6. Register F1 (cheatsheet toggle) and F2 (settings panel toggle).
//   7. Hook beforeunload to dispose every module cleanly.
//
// IPC discipline (PRD §9 MUST-S-03): this module uses ONLY
// `window.handcontrol.*`. There is no `import { ipcRenderer } from 'electron'`
// anywhere in the renderer — the preload bridge is the single allowed
// boundary. The eslint `no-restricted-imports` rule for `electron` is enforced
// repo-wide; this file is renderer code and would be caught by that rule.
//
// Privacy invariants (PRD §9 MUST-S-04): the dictate:result handler asserts
// that no transcript-like field name (`transcript`, `text`, `pcm`,
// `samples`, `audio`) is present on the payload. If it is, the renderer
// silently drops the payload and emits a privacy-violation toast.

import { CameraCapture } from './capture/CameraCapture';
import { HandTracker } from './tracking/HandTracker';
import { classifyFrame } from './tracking/GestureClassifier';
import type { ClassifiedHand } from './tracking/GestureClassifier';
import { OverlayRenderer } from './overlay/OverlayRenderer';
import { MicCapture } from './audio/MicCapture';
import { IntentEmitter } from './intents/IntentEmitter';
import type { PreloadAPI } from './intents/IntentEmitter';
import type { FsmState, ControlSource, IndicatorState } from '@shared/fsm';
import { computeIndicatorState } from '@shared/fsm';
import { toggleSettingsPanel, closePanel as closeSettingsPanel } from './settings/SettingsPanel';
import type { RendererSettings } from './settings/SettingsPanel';
import { CalibrationWizard } from './calibration/CalibrationWizard';
import type { CalibrationData } from '@shared/settings-v2';
import type { ActionDescriptor, BindingProfile } from '@shared/bindings';
import { BindingDispatcher } from './bindings/BindingDispatcher';

interface BootHandle {
  dispose: () => void;
  /** Starts (or re-starts) the calibration wizard. Exposed for tests + the
   *  Settings panel's "Ricalibra mani" button (TASK #v2.17). */
  startCalibrationWizard: () => void;
  /** True if the wizard is currently mounted on the canvas. Test-only. */
  isCalibrationWizardActive: () => boolean;
}

/** Forbidden field names on `dictate:result` (privacy guard, MUST-S-04). */
const FORBIDDEN_DICTATE_FIELDS = [
  'transcript',
  'text',
  'pcm',
  'samples',
  'audio',
  'audioData',
  'rawText',
] as const;

/** Allow tests to inject a synthetic preload surface. Production reads `window.handcontrol`. */
function getApi(): (PreloadAPI & {
  getSettings: () => Promise<RendererSettings>;
  setSettings: (patch: Partial<RendererSettings>) => Promise<unknown>;
  downloadModel: (variant: 'base' | 'small') => Promise<unknown>;
  onSettingsUpdated: (cb: (e: { settings: RendererSettings }) => void) => () => void;
  setBackgroundMode?: (enabled: boolean) => Promise<{ ok: boolean }>;
  setAutoLaunch?: (enabled: boolean) => Promise<{ ok: boolean }>;
  setControlSource?: (source: 'HAND' | 'MOUSE') => Promise<{ ok: boolean }>;
  onControlSourceChanged?: (
    cb: (e: { source: 'HAND' | 'MOUSE'; previous: 'HAND' | 'MOUSE'; reason: string }) => void,
  ) => () => void;
  pushGhostFrame?: (landmarks: number[][][]) => void;
  executeAction?: (action: ActionDescriptor) => Promise<{ ok: boolean; error?: string }>;
  setActiveProfile?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  pickFile?: (opts?: {
    title?: string;
    filters?: { name: string; extensions: string[] }[];
  }) => Promise<{ path: string | null }>;
}) {
  const w = globalThis as unknown as { handcontrol?: unknown };
  if (!w.handcontrol) {
    throw new Error(
      'window.handcontrol is undefined — preload bridge did not load. ' +
      'Check contextIsolation + preload script wiring.',
    );
  }
  return w.handcontrol as ReturnType<typeof getApi>;
}

/**
 * Orchestrate the full renderer pipeline. Returns a handle that disposes every
 * module if the caller wants to tear down (mostly used by tests).
 *
 * Design note: every awaited initializer is wrapped in its own try/catch so a
 * failure (e.g. camera permission denied) yields a precise toast rather than
 * an unhandled rejection that crashes the renderer.
 */
export async function bootstrap(): Promise<BootHandle> {
  const api = getApi();

  // ---- 1. DOM scaffold (canvas + hidden video) --------------------------
  const canvas = ensureCanvas();
  // Note: CameraCapture creates its own hidden <video>, so the index.html
  // <video id="cam"> is reserved for future use and intentionally unused.

  // ---- 2. Settings ------------------------------------------------------
  let settings: RendererSettings;
  try {
    settings = (await api.getSettings()) as RendererSettings;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[AppRoot] getSettings failed; falling back to bridge defaults:', err);
    settings = makeFallbackSettings();
  }

  // ---- 3. Construct modules --------------------------------------------
  const overlay = new OverlayRenderer(canvas);
  const camera = new CameraCapture();
  const tracker = new HandTracker();
  const mic = new MicCapture({ dictateAudioChunk: api.dictateAudioChunk });
  // BUG-03 Round 8c: feed the mic RMS into the overlay's level meter so
  // the user can see the microphone is picking up their voice during PTT.
  // The callback fires every ~100 ms (per audio chunk). When the FSM
  // exits DICTATING, AppRoot resets the meter to 0 below.
  // The `typeof` guard tolerates mocks in tests that don't implement the
  // optional `setOnLevel` method on MicCapture.
  if (typeof mic.setOnLevel === 'function') {
    mic.setOnLevel((rms) => {
      overlay.setMicLevel(rms);
    });
  }
  // Compose a PreloadAPI that ALSO routes IntentEmitter's optional showToast()
  // calls to the local OverlayRenderer (Blocco 3 — PTT safety nets surface a
  // user-visible reason via toast). The underlying preload bridge does not
  // expose a toast forwarder, so we synthesize one here purely in renderer
  // memory. AppRoot owns `overlay`, so this is a clean dependency graph.
  const emitterApi: PreloadAPI = {
    moveCursor: api.moveCursor.bind(api),
    click: api.click.bind(api),
    dragStart: api.dragStart.bind(api),
    dragEnd: api.dragEnd.bind(api),
    shortcut: api.shortcut.bind(api),
    dictateStart: api.dictateStart.bind(api),
    dictateAudioChunk: api.dictateAudioChunk.bind(api),
    dictateStop: api.dictateStop.bind(api),
    pauseToggle: api.pauseToggle.bind(api),
    panicExit: api.panicExit.bind(api),
    onFsmState: api.onFsmState.bind(api),
    onToast: api.onToast.bind(api),
    onDictateResult: api.onDictateResult.bind(api),
    showToast: (toast) => {
      try { overlay.showToast(toast); } catch { /* noop — best-effort UX */ }
    },
    // Blocco 5 — forward the reclaim detector's escape-to-HAND request to
    // the main-process ControlStateService. Optional: older preload bundles
    // (or unit-test stubs) may not expose this RPC, in which case the
    // emitter silently no-ops.
    ...(typeof api.setControlSource === 'function'
      ? { setControlSource: api.setControlSource.bind(api) }
      : {}),
  };
  const emitter = new IntentEmitter(emitterApi, settings.filter);

  // Apply initial calibration to emitter (TASK #v2.19).
  if (settings.calibration) {
    emitter.setCalibration(settings.calibration as CalibrationData);
  }

  // Blocco 3 — push initial PTT safety config into the emitter. Falls back to
  // built-in defaults when v1 settings (no `pttSafety` field) are present.
  const initialPttSafety = (settings as unknown as { pttSafety?: unknown }).pttSafety;
  if (initialPttSafety && typeof initialPttSafety === 'object') {
    emitter.setPttSafety(initialPttSafety as Parameters<typeof emitter.setPttSafety>[0]);
  }

  // BUG-03 round 7: master dictation switch. Default is OFF in settings;
  // setting present only on v2+ so v1 docs simply leave the emitter at its
  // own internal default (also false).
  const initialDictationEnabled = (settings as unknown as { dictationEnabled?: unknown })
    .dictationEnabled;
  if (typeof initialDictationEnabled === 'boolean') {
    emitter.setDictationEnabled(initialDictationEnabled);
  }

  // cursor-smoothness-optimization Phase 3 — push initial pointer-accel cfg.
  const initialCursorAccel = (settings as unknown as { cursorAccel?: unknown }).cursorAccel;
  if (initialCursorAccel && typeof initialCursorAccel === 'object') {
    emitter.setCursorAccel(initialCursorAccel as Parameters<typeof emitter.setCursorAccel>[0]);
  }

  // BUG-04 follow-up — gesto pausa è opt-in (default off). L'utente lo
  // riattiva manualmente in Avanzate. Senza questo flag il gesto scattava
  // accidentalmente con bothOpen tenuto 1500ms naturalmente.
  const initialPauseEnabled = (settings as unknown as { pauseGestureEnabled?: unknown })
    .pauseGestureEnabled;
  if (typeof initialPauseEnabled === 'boolean') {
    emitter.setPauseGestureEnabled(initialPauseEnabled);
  }

  // ---- BindingDispatcher (TASK #v2.61, AREA v2-7) ------------------------
  // Renderer-side advisory dispatch for user-rebindable gesture → action
  // mappings. Runs ALONGSIDE IntentEmitter (not a replacement). Wired only
  // when the preload bridge exposes `executeAction` — older preload bundles
  // get no dispatcher and the v2-7 features simply don't activate.
  const dispatcher = typeof api.executeAction === 'function'
    ? new BindingDispatcher({ executeAction: api.executeAction })
    : null;
  if (dispatcher) {
    const initialProfile = pickActiveProfile(settings);
    dispatcher.setProfile(initialProfile);
  }

  // ---- 3b. Calibration wizard (TASK #v2.11) ----------------------------
  // Wizard owns the canvas while running — AppRoot's frame pump routes raw
  // landmarks into the wizard instead of the regular overlay.draw path.
  //
  // BUGFIX (v0.2.0 smoke #2 — "Ricalibra mani does nothing"): the wizard
  // reference is held in a mutable `current`-style holder so the per-frame
  // `tracker.onFrame` closure (registered ONCE at bootstrap) always observes
  // the live wizard. With a plain `let wizard`, captured-by-closure reads in
  // the frame pump kept seeing the original `null` even after a later
  // `startCalibrationWizard()` reassigned the variable — same staleness hit
  // the F2 handler. The holder pattern preserves a stable closure target
  // while letting writers swap the value through `wizardRef.current`.
  const wizardRef: { current: CalibrationWizard | null } = { current: null };
  let lastFrameLandmarks: ReadonlyArray<ReadonlyArray<import('@mediapipe/tasks-vision').NormalizedLandmark>> = [];
  let lastFrameHands: ReadonlyArray<ClassifiedHand> = [];

  const startCalibrationWizard = (): void => {
    if (wizardRef.current && wizardRef.current.isRunning()) return;
    overlay.setCalibrationIncomplete(false);
    wizardRef.current = new CalibrationWizard({
      ctx: (canvas.getContext('2d') as CanvasRenderingContext2D),
      getHands: () => lastFrameHands,
      getLandmarks: () => lastFrameLandmarks,
      onComplete: (cal) => {
        emitter.setCalibration(cal);
        void api.setSettings({
          calibration: cal,
          calibrationCompleted: true,
        } as Partial<RendererSettings>);
        overlay.setCalibrationIncomplete(false);
        overlay.setWizard(null);
        wizardRef.current = null;
      },
      onSkip: () => {
        // Keep calibrationCompleted=false so the persistent banner appears.
        void api.setSettings({ calibrationCompleted: false } as Partial<RendererSettings>);
        overlay.setCalibrationIncomplete(true);
        overlay.setWizard(null);
        wizardRef.current = null;
      },
    });
    // v0.2.0 wizard render fix (Option A): hand the wizard to OverlayRenderer
    // BEFORE start() so the renderer's RAF loop drives wizard.render() inside
    // the same draw() that owns the clearRect. Previously AppRoot's tracker
    // onFrame called wizard.render() on a separate clock and OverlayRenderer's
    // next clearRect wiped its pixels, making the wizard invisible.
    overlay.setWizard(wizardRef.current);
    wizardRef.current.start();
  };

  // Banner click → re-start wizard.
  overlay.onCalibrationBannerClick(() => {
    startCalibrationWizard();
  });

  // Auto-launch on first run (TASK #v2.11 AC).
  // BUGFIX (v0.2.0 smoke): defer the wizard launch until AFTER camera+tracker
  // are wired AND at least one frame has had a chance to paint. Launching
  // before tracker.bindVideo() meant the wizard ran with empty landmarks for
  // ~1s+ and the user saw a black panel before any skeleton appeared.
  const completed = settings.calibrationCompleted === true;
  if (!completed) {
    overlay.setCalibrationIncomplete(true);
  }

  // ---- 4. Camera → Tracker → Emitter + Overlay -------------------------
  // Per-frame classifier prior is mutable across frames so velocity-based
  // gestures (palm flick, scissors arming) work.
  let prior: ClassifiedHand[] = [];
  // Ghost-frame throttle (TASK #v2.33). The main process drops these when
  // the ghost is closed, so we always emit at ≤10 fps regardless of state.
  let lastGhostEmitMs = 0;

  try {
    overlay.start();
    const video = await camera.start();
    await tracker.init();
    // cursor-smoothness-optimization AC-3.5: surface a toast when GPU
    // delegate fell back to CPU so the user understands a possible FPS hit.
    if (tracker.getActiveDelegate() === 'CPU') {
      overlay.showToast({
        level: 'warn',
        message: 'GPU non disponibile per il tracking — fallback su CPU (FPS ridotto)',
        durationMs: 5000,
      });
    }
    tracker.bindVideo(video);

    tracker.onFrame((result, tMs) => {
      const cal = emitter.getCalibration();
      const opts: { pinchThreshold?: number; openPalmRadius?: number } | undefined = cal
        ? { pinchThreshold: cal.pinchThreshold, openPalmRadius: cal.openPalmRadius }
        : undefined;
      const hands = classifyFrame(result.landmarks, result.handedness, prior, tMs, opts);
      prior = hands;
      lastFrameLandmarks = result.landmarks;
      lastFrameHands = hands;
      // BUGFIX (v0.2.0 smoke): always draw the skeleton FIRST so the user sees
      // the live hand even during calibration. The wizard then overlays its
      // dim panel + prompts on top. IntentEmitter / BindingDispatcher are
      // suppressed while the wizard is running so gestures don't fire actions
      // mid-calibration.
      //
      // v0.2.0 wizard render fix (Option A): the wizard's render() is NO
      // LONGER called from this onFrame closure. OverlayRenderer drives it
      // inside its own RAF/draw() pass via setWizard() — same clearRect, no
      // race. We still gate emitter/dispatcher on the wizard so gestures
      // don't fire actions during calibration.
      //
      // BUGFIX (v0.2.0 lag-when-minimized): when the main window is hidden
      // (document.hidden === true) the HUD canvas can't paint anyway —
      // skipping drawSkeleton frees ~5 ms/frame of canvas-context work that
      // would otherwise compete with MediaPipe inference for the renderer's
      // single thread. emitter / dispatcher / ghost still run unconditionally
      // because they drive functionality, not visuals.
      if (typeof document === 'undefined' || !document.hidden) {
        overlay.drawSkeleton(result.landmarks, result.handedness);
      }
      const liveWizard = wizardRef.current;
      if (!(liveWizard && liveWizard.isRunning())) {
        emitter.process(hands, tMs);
        // BindingDispatcher runs AFTER IntentEmitter so any gesture/hand
        // pair handled by IntentEmitter's hardcoded path wins (the dispatcher
        // dedups click bindings on those pairs — see BindingDispatcher.ts).
        if (dispatcher) {
          dispatcher.process(hands, tMs);
        }
      }

      // ---- Ghost overlay fan-out (TASK #v2.33) ---------------------------
      // Throttle to ~6.7 fps (150 ms). Bug B (v0.2.0 dogfood): the previous
      // 100 ms cadence combined with a per-RAF redraw in ghost-renderer.ts
      // produced visible lag in the ghost overlay. The renderer-side RAF
      // guard (currentFrameId !== lastRenderedFrameId) is the primary fix;
      // bumping the throttle to 150 ms further reduces IPC + zod-validate
      // overhead. Privacy: send LANDMARK COORDINATES ONLY — never raw
      // pixels, never audio. Main drops if the ghost is closed.
      if (typeof api.pushGhostFrame === 'function' && tMs - lastGhostEmitMs >= 150) {
        lastGhostEmitMs = tMs;
        try {
          const serialized: number[][][] = result.landmarks.map((hand) =>
            hand.map((pt) => [pt.x, pt.y]),
          );
          api.pushGhostFrame(serialized);
        } catch {
          // Defensive — IPC can throw if the bridge is being torn down.
        }
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown error';
    overlay.showToast({ level: 'error', message: `Camera/tracker error: ${msg}`, durationMs: 8000 });
  }

  // BUGFIX (v0.2.0 smoke): launch wizard on next tick so the first frame has
  // already rendered the live skeleton — user sees their hand before the
  // wizard panel dims it.
  if (!completed) {
    setTimeout(() => { startCalibrationWizard(); }, 0);
  }

  // ---- Indicator wiring (Blocco 6) -------------------------------------
  // Track the latest (FsmState, ControlSource) tuple and recompute the
  // user-facing IndicatorState whenever EITHER input changes. The HUD banner
  // and the always-on-top mini overlay both consume the same value (main
  // pushes the indicator state to the mini overlay; this branch updates the
  // local OverlayRenderer banner).
  let currentFsmState: FsmState = 'IDLE';
  let currentControlSource: ControlSource = 'HAND';

  const refreshIndicator = (): void => {
    const next: IndicatorState = computeIndicatorState(currentFsmState, currentControlSource);
    overlay.setIndicatorState(next);
  };

  // Initial banner state — derived from defaults; AppShell will broadcast the
  // authoritative state on dom-ready (boot fsm:state + control:source-changed
  // are sent eagerly), so this just primes the renderer in case those events
  // arrive after the first frame paints.
  refreshIndicator();

  // Honor settings.stateIndicator.showBanner. When the toggle is off, hide
  // the banner without dropping the cached state — flipping back to true
  // re-shows the most recent indicator value.
  const initialIndicatorCfg = (settings as unknown as {
    stateIndicator?: { showBanner?: boolean };
  }).stateIndicator;
  if (initialIndicatorCfg && initialIndicatorCfg.showBanner === false) {
    overlay.setIndicatorVisible(false);
  }

  // ControlSource subscription. Optional — older preload bundles do not
  // expose this channel; the indicator simply stays in HAND mode in that case.
  let offControlSource: () => void = () => { /* no-op */ };
  if (typeof api.onControlSourceChanged === 'function') {
    offControlSource = api.onControlSourceChanged((event) => {
      if (!event || typeof event !== 'object') return;
      const source = (event as { source?: unknown }).source;
      if (source !== 'HAND' && source !== 'MOUSE') return;
      currentControlSource = source;
      refreshIndicator();
      // BUG-02 / Policy A: keep BindingDispatcher in lockstep so it skips
      // dispatch while in MOUSE mode (defense in depth — main also gates).
      if (dispatcher) {
        dispatcher.setControlSource(source);
      }
    });
  }

  // ---- 5. Reverse-channel subscribers -----------------------------------
  const offFsm = api.onFsmState((event) => {
    // Schema validation per PRD §11.18 acceptance criteria.
    if (!event || typeof event !== 'object'
        || typeof (event as { state?: unknown }).state !== 'string') {
      // eslint-disable-next-line no-console
      console.warn('[AppRoot] dropping malformed fsm:state event');
      return;
    }
    const state = event.state as FsmState;
    const previous = (event.previous as FsmState | undefined) ?? state;
    overlay.setFsmState(state, event.reason);
    overlay.setActiveMode(state !== 'PAUSED');
    // Blocco 6 — indicator surface: every authoritative FSM transition
    // updates the banner via computeIndicatorState(fsm, controlSource).
    currentFsmState = state;
    refreshIndicator();

    // BUG-03 Round 8g: keep IntentEmitter.mode in lockstep with the
    // main FSM so the toggle path can never desync. Without this, a
    // main-side exit from DICTATING (Esc panic, transcribe failure
    // forceIdle, MOUSE→HAND reclaim) leaves the emitter still believing
    // it's in DICTATING mode — and the next double-fist would be
    // interpreted as another OFF rather than a fresh ON, or vice versa.
    if (state === 'DICTATING' && emitter.getMode() !== 'DICTATING') {
      emitter.setMode('DICTATING');
    } else if (state !== 'DICTATING' && emitter.getMode() === 'DICTATING') {
      emitter.setMode('IDLE');
    }

    // DICTATING boundary → start/stop mic capture.
    if (state === 'DICTATING' && previous !== 'DICTATING') {
      overlay.setTranscribing(true);
      mic.start().catch((err: { message?: string } | Error) => {
        const m = err instanceof Error ? err.message : (err.message ?? 'mic error');
        overlay.showToast({ level: 'error', message: `Mic: ${m}`, durationMs: 6000 });
        overlay.setTranscribing(false);
      });
    }
    if (previous === 'DICTATING' && state !== 'DICTATING') {
      overlay.setTranscribing(false);
      // Reset the mic level meter so it doesn't keep showing a stale value.
      // typeof guard tolerates mocks that don't implement the new method.
      if (typeof overlay.setMicLevel === 'function') {
        overlay.setMicLevel(0);
      }
      void mic.stop();
    }

    // Audio cue: subtle click on entering CLICKING/DRAGGING.
    if (state === 'CLICKING' && previous !== 'CLICKING') {
      overlay.playClick(settings.clickSoundVolume);
    }
  });

  const offToast = api.onToast((toast) => {
    if (!toast || typeof toast !== 'object'
        || (toast.level !== 'info' && toast.level !== 'warn' && toast.level !== 'error')
        || typeof toast.message !== 'string') {
      // eslint-disable-next-line no-console
      console.warn('[AppRoot] dropping malformed toast:show event');
      return;
    }
    overlay.showToast(toast);
  });

  const offDictate = api.onDictateResult((r) => {
    overlay.setTranscribing(false);
    if (!r || typeof r !== 'object') return;

    // Privacy guard (MUST-S-04): assert no transcript fields on the payload.
    const keys = Object.keys(r as Record<string, unknown>);
    for (const k of keys) {
      if (FORBIDDEN_DICTATE_FIELDS.includes(k as typeof FORBIDDEN_DICTATE_FIELDS[number])) {
        // eslint-disable-next-line no-console
        console.warn('[AppRoot] dictate:result carried forbidden field — dropping');
        overlay.showToast({
          level: 'error',
          message: 'Privacy violation: transcript leaked across IPC; dropped',
          durationMs: 8000,
        });
        return;
      }
    }

    if (!r.success) {
      const reason = typeof r.error === 'string' ? r.error : 'unknown';
      overlay.showToast({ level: 'warn', message: `Dictation failed: ${reason}` });
    }
  });

  // BUGFIX (Bug B / debug-visibility): log when the main process notifies the
  // renderer that background mode has exited. The actual fix lives in
  // AppShell.ts — this log lets the user confirm via DevTools that the reset
  // path fired. Optional chaining: older preload bundles + unit-test stubs
  // may not expose this hook.
  const apiWithLifecycle = api as PreloadAPI & {
    onLifecycleBackgroundExited?: (cb: () => void) => () => void;
  };
  const offLifecycleExited = apiWithLifecycle.onLifecycleBackgroundExited
    ? apiWithLifecycle.onLifecycleBackgroundExited(() => {
        console.info('[AppRoot] background mode exited');
      })
    : undefined;

  const offSettings = api.onSettingsUpdated((e) => {
    if (!e || typeof e !== 'object' || !e.settings) return;
    settings = e.settings as RendererSettings;
    applySettings(settings, overlay);
    // TASK #v2.19 — push calibration changes into the emitter so the next
    // frame consumes the new mapping/thresholds without an app restart.
    emitter.setCalibration((settings.calibration ?? null) as CalibrationData | null);
    overlay.setCalibrationIncomplete(settings.calibrationCompleted !== true);
    // Blocco 3 — propagate PTT safety updates to the emitter on every
    // settings:updated event so changes from the Settings panel take effect
    // in ≤ 1 frame.
    const updatedPtt = (settings as unknown as { pttSafety?: unknown }).pttSafety;
    if (updatedPtt && typeof updatedPtt === 'object') {
      emitter.setPttSafety(updatedPtt as Parameters<typeof emitter.setPttSafety>[0]);
    }
    // BUG-03 round 7: propagate dictation master switch on settings updates.
    const updatedDict = (settings as unknown as { dictationEnabled?: unknown }).dictationEnabled;
    if (typeof updatedDict === 'boolean') {
      emitter.setDictationEnabled(updatedDict);
    }
    // cursor-smoothness-optimization Phase 3 — propagate cursorAccel.
    const updatedAccel = (settings as unknown as { cursorAccel?: unknown }).cursorAccel;
    if (updatedAccel && typeof updatedAccel === 'object') {
      emitter.setCursorAccel(updatedAccel as Parameters<typeof emitter.setCursorAccel>[0]);
    }
    // BUG-04 follow-up — propagate pauseGestureEnabled toggle.
    const updatedPause = (settings as unknown as { pauseGestureEnabled?: unknown })
      .pauseGestureEnabled;
    if (typeof updatedPause === 'boolean') {
      emitter.setPauseGestureEnabled(updatedPause);
    }
    // TASK #v2.65 — re-resolve active profile so a tray/UI profile switch
    // takes effect within ≤ 1 frame.
    if (dispatcher) {
      dispatcher.setProfile(pickActiveProfile(settings));
    }
    // Blocco 6 — honor stateIndicator.showBanner toggle at runtime so the
    // user can hide/show the HUD banner from the F2 panel without restart.
    const ind = (settings as unknown as { stateIndicator?: { showBanner?: boolean } }).stateIndicator;
    if (ind && typeof ind.showBanner === 'boolean') {
      overlay.setIndicatorVisible(ind.showBanner);
    }
  });

  // ---- 6. Keyboard shortcuts -------------------------------------------
  const keyHandler = (e: KeyboardEvent): void => {
    if (e.key === 'F1') {
      e.preventDefault();
      overlay.toggleCheatsheet();
      return;
    }
    if (e.key === 'F2') {
      e.preventDefault();
      // BUGFIX (v0.2.0 smoke): if the calibration wizard is currently running,
      // close it first so its dim canvas overlay does not visually swallow
      // the settings panel, and so the user has a deterministic escape from
      // the wizard via F2.
      if (wizardRef.current && wizardRef.current.isRunning()) {
        wizardRef.current.skip();
        overlay.setWizard(null);
        wizardRef.current = null;
      }
      void toggleSettingsPanel({
        getSettings: () => api.getSettings() as Promise<RendererSettings>,
        setSettings: (patch) => api.setSettings(patch as Record<string, unknown>),
        downloadModel: (variant) => api.downloadModel(variant),
        onSettingsUpdated: api.onSettingsUpdated,
        onStartCalibration: () => startCalibrationWizard(),
        // v2 — background-mode + auto-launch RPCs (TASK #v2.21/#v2.31).
        ...(typeof api.setBackgroundMode === 'function'
          ? { setBackgroundMode: api.setBackgroundMode }
          : {}),
        ...(typeof api.setAutoLaunch === 'function'
          ? { setAutoLaunch: api.setAutoLaunch }
          : {}),
        // v2-8 — file picker for ActionEditor's launch_app form.
        ...(typeof api.pickFile === 'function'
          ? { pickFile: api.pickFile }
          : {}),
        // v2-8 — test-mode hook lets BindingsTab narrow the dispatcher.
        ...(dispatcher
          ? {
              getDispatcher: () => dispatcher,
              showToast: (toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }) =>
                overlay.showToast(toast),
            }
          : {
              showToast: (toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }) =>
                overlay.showToast(toast),
            }),
        // cursor-smoothness-optimization AC-3.4: live FPS in Advanced tab.
        getFps: () => tracker.getFps(),
        // BUG-04 zero-gap: tracking diagnostics in Advanced tab.
        getDiagnostics: () => tracker.getDiagnostics(),
        resetDiagnostics: () => tracker.resetDiagnostics(),
      })
        // BUGFIX (v0.2.0 smoke): surface getSettings() RPC failures as a
        // toast so the user gets feedback if F2 silently fails.
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : 'unknown error';
          overlay.showToast({
            level: 'error',
            message: `Settings panel failed to open: ${msg}`,
            durationMs: 6000,
          });
        });
    }
  };
  window.addEventListener('keydown', keyHandler);

  // ---- 7. Page lifecycle ------------------------------------------------
  const beforeUnload = (): void => {
    try { offFsm(); } catch { /* noop */ }
    try { offToast(); } catch { /* noop */ }
    try { offDictate(); } catch { /* noop */ }
    try { offSettings(); } catch { /* noop */ }
    try { offControlSource(); } catch { /* noop */ }
    try { offLifecycleExited?.(); } catch { /* noop */ }
    window.removeEventListener('keydown', keyHandler);
    closeSettingsPanel();
    camera.stop();
    tracker.dispose();
    overlay.stop();
    overlay.dispose();
    void mic.stop();
  };
  window.addEventListener('beforeunload', beforeUnload);

  // Apply initial settings (click volume, advisory tuning).
  applySettings(settings, overlay);

  return {
    dispose: () => {
      window.removeEventListener('beforeunload', beforeUnload);
      beforeUnload();
    },
    startCalibrationWizard,
    isCalibrationWizardActive: () => wizardRef.current !== null && wizardRef.current.isRunning(),
  };
}

/**
 * Re-apply settings that the renderer can act on without re-instantiating
 * modules. Filter retuning at runtime requires a new IntentEmitter (filter
 * params are constructor-baked) — that's deferred to phase 2. We log a notice
 * so the change isn't silently swallowed.
 */
function applySettings(s: RendererSettings, _overlay: OverlayRenderer): void {
  // OverlayRenderer reads click volume on each `playClick(volume)` call —
  // there's no setter to update; AppRoot threads `s.clickSoundVolume` into
  // every overlay.playClick(...) call site. Currently that's only the FSM
  // listener (CLICKING entry). If a future phase adds setClickVolume(), call
  // it here.
  if (typeof s.clickSoundVolume !== 'number') return;
  // No-op for now; documented for clarity. Marking arg as used for lint.
  void _overlay;
}

/** Find or lazily create the overlay <canvas>. index.html declares it; we
 *  fall back to creating one here so AppRoot is robust to a stripped HTML. */
function ensureCanvas(): HTMLCanvasElement {
  let c = document.getElementById('overlay') as HTMLCanvasElement | null;
  if (!c) {
    c = document.createElement('canvas');
    c.id = 'overlay';
    c.style.position = 'fixed';
    c.style.inset = '0';
    c.style.width = '100vw';
    c.style.height = '100vh';
    c.style.pointerEvents = 'none';
    c.style.zIndex = '999';
    document.body.appendChild(c);
  }
  return c;
}

/**
 * Pick the active binding profile from a RendererSettings snapshot. Returns
 * null if no profile list is present or empty (older v1 settings). Falls
 * back to the first profile when `activeProfileId` references a missing id —
 * this mirrors the resilience strategy SettingsStore already uses for
 * malformed settings (don't crash on a hand-edited file).
 */
function pickActiveProfile(s: RendererSettings): BindingProfile | null {
  const settingsLike = s as RendererSettings & {
    bindingProfiles?: BindingProfile[];
    activeProfileId?: string;
  };
  const list = settingsLike.bindingProfiles;
  if (!Array.isArray(list) || list.length === 0) return null;
  const id = settingsLike.activeProfileId;
  const found = id ? list.find((p) => p.id === id) : undefined;
  return found ?? list[0] ?? null;
}

/** Defensive default if getSettings rejects. Mirrors SettingsStore.DEFAULT_SETTINGS. */
function makeFallbackSettings(): RendererSettings {
  return {
    model: 'base',
    modelDownloadedSmall: false,
    backgroundMode: false,
    pausedByDefault: false,
    clickSoundVolume: 0.3,
    filter: { mincutoff: 1.5, beta: 0.1, dcutoff: 1.0 },
    pinchThreshold: 0.05,
    panicHotkey: 'Escape',
    schemaVersion: 1,
    calibration: null,
    calibrationCompleted: false,
  };
}

// ---- Auto-bootstrap on DOMContentLoaded ----------------------------------
// This runs only when the file is loaded as a module by the browser. Vitest
// imports `bootstrap` directly without triggering this branch (there is no
// document.readyState transition during the test).

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const isTest = (globalThis as { __HC_TEST__?: boolean }).__HC_TEST__ === true;
  if (!isTest) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        void bootstrap().catch((err) => {
          // eslint-disable-next-line no-console
          console.error('[AppRoot] bootstrap failed:', err);
        });
      });
    } else {
      void bootstrap().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[AppRoot] bootstrap failed:', err);
      });
    }
  }
}
