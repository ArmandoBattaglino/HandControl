// HandControl — IntentEmitter (PRD §11.6, TASK #25).
//
// Renderer-side advisory FSM. Consumes per-frame `ClassifiedHand[]` from
// GestureClassifier and translates time-confirmed gesture sequences into
// Intent invocations on the preload-exposed API (`window.handcontrol.*`).
//
// Authority model (DEC-014, PRD §11.6):
//   - The renderer FSM is *advisory*. Cooldown enforcement and mode invariants
//     also live in the main FSM, which is the source of truth. We mirror them
//     here to provide responsive UI feedback (no IPC round-trip needed to know
//     a click was suppressed) and defense in depth.
//   - Every Intent goes through the supplied `PreloadAPI` — never directly
//     through `ipcRenderer`. The renderer is treated as untrusted; IPC is
//     gated by the preload bridge with `contextIsolation: true`.
//
// Privacy invariants:
//   - We never log Intent payloads. Audio chunks (PCM) are pumped by the
//     dedicated MicCapture pipeline; this module only emits start/stop bracket
//     calls. `console.warn` calls in this module never include payload fields.
//
// Time model:
//   - All hold tracking uses `tMs` passed by the caller (typically
//     `performance.now()`); never frame counts (DEC-008).
//   - Cursor moves are emitted on EVERY frame (cursor-smoothness-optimization
//     AC-1). The previous 30 Hz throttle cap is removed: on a 60 fps webcam
//     pipeline the user perceives it as "underwater feel". SetCursorPos costs
//     <0.1 ms native, so flooding the IPC pipe at camera-fps is fine. Click,
//     shortcut and drag-start cooldowns remain unchanged. The OneEuro filters
//     smooth raw landmark x,y in normalized [0,1] space.

import { OneEuroFilter, DEFAULT_ONEEURO } from '../filter/OneEuroFilter';
import type { OneEuroParams } from '../filter/OneEuroFilter';
import type { ClassifiedHand, GestureLabel, Point2 } from '../tracking/GestureClassifier';
import type { FsmState } from '@shared/fsm';
import { HOLD_THRESHOLDS_MS, COOLDOWNS_MS } from '@shared/fsm';
import type { CalibrationData, CursorAccelConfig, PttSafetyConfig } from '@shared/settings-v2';
import { DoublePinchReclaimDetector } from '../gestures/DoublePinchReclaimDetector';

export type { OneEuroParams };

// cursor-smoothness-optimization Phase 3 — sigmoid pointer acceleration.
// Defaults mirror @shared/settings-v2 CursorAccelConfig defaults so a fresh
// IntentEmitter (test harness, pre-bootstrap) has reasonable behavior.
const DEFAULT_CURSOR_ACCEL: CursorAccelConfig = {
  // Default OFF — vedi commento in shared/settings-v2.ts CursorAccelConfig.
  enabled: false,
  baseGain: 1.0,
  accelGain: 1.5,
  vMin: 0.05,
  vMax: 0.5,
};

/** smoothstep — Hermite blend between edge0 and edge1. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x <= edge0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Default PTT safety config — keeps the emitter usable when AppRoot has not
// yet wired settings (test harnesses, early-boot frames). Mirrors
// `PttSafetyConfig` defaults in `@shared/settings-v2`.
const DEFAULT_PTT_SAFETY: PttSafetyConfig = {
  maxHoldMs: 30000,
  handLostGraceMs: 500,
  cursorEscapeDeltaPct: 0.1,
  cursorEscapeWindowMs: 500,
};

// ---------------------------------------------------------------------------
// Preload API surface (renderer → main bridge)
// ---------------------------------------------------------------------------

export type IntentAck = { ok: true } | { ok: false; reason?: string };

export interface PreloadAPI {
  moveCursor: (x: number, y: number) => Promise<IntentAck>;
  click: (button: 'LEFT' | 'RIGHT') => Promise<IntentAck>;
  dragStart: (x: number, y: number) => Promise<IntentAck>;
  dragEnd: (x: number, y: number) => Promise<IntentAck>;
  shortcut: (kind: 'alt+tab' | 'alt+shift+tab' | 'ctrl+tab' | 'ctrl+c' | 'ctrl+v') => Promise<IntentAck>;
  dictateStart: () => Promise<IntentAck>;
  dictateAudioChunk: (pcm: ArrayBuffer) => Promise<IntentAck>;
  dictateStop: () => Promise<IntentAck>;
  pauseToggle: () => Promise<IntentAck>;
  panicExit: () => Promise<IntentAck>;
  /** Blocco 5 — RPC to flip the main-process control source. The reclaim
   *  detector calls this with `'HAND'` when the user double-pinches both
   *  hands to escape MOUSE control. Optional so older preload bundles (and
   *  unit-test stubs) don't break. */
  setControlSource?: (source: 'HAND' | 'MOUSE') => Promise<{ ok: boolean }>;
  onFsmState: (cb: (event: { state: FsmState; previous: FsmState; reason: string }) => void) => () => void;
  onToast: (cb: (toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }) => void) => () => void;
  onDictateResult: (cb: (r: { success: boolean; error?: string }) => void) => () => void;
  /** Optional local-toast hook used by PTT safety nets (Blocco 3). When
   *  AppRoot wires this to the OverlayRenderer, the emitter can surface a
   *  user-visible reason whenever DICTATE_STOP is forced by a safety guard.
   *  When unset (e.g. in unit tests), the emitter falls back to a privacy-safe
   *  `console.info` line. */
  showToast?: (toast: { level: 'info' | 'warn' | 'error'; message: string; durationMs?: number }) => void;
}

// ---------------------------------------------------------------------------
// Internal mode (advisory; main FSM is authoritative)
// ---------------------------------------------------------------------------

export type EmitterMode =
  | 'IDLE'
  | 'CURSOR'
  | 'CLICKING'
  | 'DRAGGING'
  | 'DICTATING'
  | 'PAUSED';

type CooldownKey =
  | 'CLICK'
  | 'SHORTCUT_CTRL_C'
  | 'SHORTCUT_CTRL_V'
  | 'SHORTCUT_ALT_TAB'
  | 'SHORTCUT_ALT_SHIFT_TAB'
  | 'SHORTCUT_CTRL_TAB'
  | 'PAUSE'
  | 'DICTATE';

const SHORTCUT_COOLDOWN_KEYS: Record<
  'alt+tab' | 'alt+shift+tab' | 'ctrl+tab' | 'ctrl+c' | 'ctrl+v',
  CooldownKey
> = {
  'alt+tab': 'SHORTCUT_ALT_TAB',
  'alt+shift+tab': 'SHORTCUT_ALT_SHIFT_TAB',
  'ctrl+tab': 'SHORTCUT_CTRL_TAB',
  'ctrl+c': 'SHORTCUT_CTRL_C',
  'ctrl+v': 'SHORTCUT_CTRL_V',
};

const SWIPE_WINDOW_MS = 300;

/** Cooldown tra 2 click consecutivi del left-hand. 200ms: con il debounce
 *  80ms confermato, è impossibile avere 2 click spuri da flicker; serve
 *  solo a evitare burst da labeling instabile. Permette double-click
 *  intenzionali umani (~250-400ms tra click). */
const LEFT_CLICK_COOLDOWN_MS = 200;

// Cursor coasting (BUG-04 follow-up). Quando MediaPipe perde il tracking
// per brevi finestre (motion blur, hand parzialmente fuori frame), invece
// di congelare il cursore continuiamo a emettere `moveCursor` con
// extrapolation lineare dall'ultima velocity, decadendo a zero, fino a
// COAST_MAX_MS. Eviti la sensazione "il cursore si blocca" per gap < 200ms.
const COAST_MAX_MS = 200;
/** Decay per frame applicato alla velocity durante il coasting (multiplicativo). */
const COAST_VELOCITY_DECAY = 0.9;
const SWIPE_VELOCITY = 0.6; // normalized units / sec, dominant axis

// BUG-04 follow-up (2026-05-06): PTT model torna a press-and-hold semplice
// per richiesta utente. Più naturale: chiudi pugno → start, mantieni →
// continua, riapri → stop+transcribe. Il modello double-fist toggle era
// più resistente ai falsi positivi ma poco preciso quando volevi una
// sequenza rapida di dettature.
//
// FSM: 'idle' → fist rising → 'fist-down' (dictating active dopo MIN_HOLD)
//      → fist falling → DICTATE_STOP → 'idle'.
//
// Min hold filtra il flicker MediaPipe (un singolo frame "fist" spurio
// non innesca dettatura).
/** Minimum fist hold (ms) before DICTATE_START fires.
 *  60ms = 2 frame webcam — attivazione quasi immediata; filtra solo i
 *  fist-flicker più brevi del classifier (singolo frame spurio). */
const PTT_MIN_HOLD_MS = 60;
/** Cooldown dopo DICTATE_STOP per evitare doppio-attivazione da bordi
 *  rumorosi del classifier. 150ms permette comunque sequenze rapide di
 *  dettatura. */
const PTT_COOLDOWN_MS = 150;
/** Debounce sul falling edge del fist: prima di emettere DICTATE_STOP,
 *  aspettiamo questo intervallo di non-fist continuativo. 250ms (BUG-04
 *  follow-up: aumentato da 50) tollera flicker classifier prolungati (~200ms
 *  in alcune angolazioni della mano) durante hold lunghi senza interrompere
 *  la dettatura mid-frase. Apertura intenzionale della mano dura sempre
 *  >250ms quindi lo stop reattivo resta percepito come istantaneo. */
const PTT_RELEASE_DEBOUNCE_MS = 250;

// BUG-04 follow-up — left-hand pinch FSM (release-fire + hold-to-drag).
// Sostituisce la vecchia rising-edge logic che soffriva di doppio click su
// flicker MediaPipe. Comportamento attuale:
//   - pinch held breve (≥ MIN_TAP, < DRAG_HOLD) → click LEFT/RIGHT su release
//   - pinch held lungo (≥ DRAG_HOLD) → drag start; release → drag end
//   - durante hold, label `fist` → cancel click/drag (l'utente sta chiudendo
//     il pugno per la dettatura)
/** Filtro flicker: pinch più breve di questa durata NON viene considerato
 *  click intenzionale (gli accidental flicker MediaPipe durano ~33-66ms). */
const LEFT_PINCH_MIN_TAP_MS = 80;
/** Hold per attivare il drag con il pinch sinistro (richiesta utente:
 *  "se tengo per più di un secondo l'index pinch della mano sinistra ho
 *  la possibilità di tenere cliccato con il mouse sinistro"). */
const LEFT_PINCH_DRAG_HOLD_MS = 1000;
/** Release debounce: il rilascio del pinch è confermato solo dopo questo
 *  intervallo di idle continuativo. Filtra flicker `pinch → idle → pinch`
 *  causato dall'hysteresis stretta del classifier (banda PINCH_ENTER=0.05 /
 *  PINCH_EXIT=0.08). 80ms (BUG-04 follow-up: ridotto da 150) — sufficiente a
 *  filtrare flicker tipici (33-66ms) ma con latenza percepita minima tra
 *  rilascio fisico e click. */
const LEFT_PINCH_RELEASE_DEBOUNCE_MS = 80;

type HoldKey = GestureLabel | 'both_open' | 'left_fist';

interface SwipeSample {
  t: number;
  x: number;
  y: number;
}

// ---------------------------------------------------------------------------
// IntentEmitter
// ---------------------------------------------------------------------------

export class IntentEmitter {
  private readonly xFilter: OneEuroFilter;
  private readonly yFilter: OneEuroFilter;
  private mode: EmitterMode = 'IDLE';

  /** Hold start times keyed by gesture label or composite key. */
  private holdStart: Partial<Record<HoldKey, number>> = {};

  /** Cooldown last-fire timestamps. */
  private cooldown: Partial<Record<CooldownKey, number>> = {};

  /** Cursor throttling: last `moveCursor()` emit time. */
  private lastMoveAt = 0;
  /** BUG-01 regression debug — second-bucket of last sampled diagnostic log. */
  private lastDebugSampleSec = -1;
  /** Consecutive frames where the RIGHT hand was absent. Used to log
   *  tracking-loss/recovery events so we can diagnose "cursor freezes" reports. */
  private rightAbsentStreak = 0;
  /** Wall time at which the current right-hand absence streak started; used
   *  by the recovery log to report the duration of the gap. */
  private rightAbsentStreakStartMs = 0;

  /** Drag bookkeeping. */
  private dragActive = false;
  private dragLastX = 0.5;
  private dragLastY = 0.5;

  /** Click-pinch hold tracking — set on enter, cleared on release. */
  private pinchKindHeld: 'pinch_thumb_index' | 'pinch_thumb_middle' | null = null;
  /** Release debounce per il right-hand pinch (BUG-04 follow-up).
   *  Stesso pattern di `leftPinchReleaseAt`: il release del pinch è
   *  confermato solo dopo ≥ LEFT_PINCH_RELEASE_DEBOUNCE_MS di idle continuo,
   *  filtrando il flicker MediaPipe `pinch → idle (50-150ms) → pinch` che
   *  causava click spuri "al primo contatto". Si applica anche qui perché
   *  con webcam specchiate la mano fisica sinistra può essere etichettata
   *  come Right da MediaPipe → il pinch sinistro entra in handleRightHand. */
  private rightPinchReleaseAt: number | null = null;

  /**
   * BUG-03 Round 11: rising-edge memory for the left-hand click. The
   * left hand fires CLICK on the rising edge of pinch_thumb_index /
   * pinch_thumb_middle. Release-fire (BUG-04 follow-up):
   *   - rising edge → 'down', start hold timer
   *   - release before MIN_TAP → ignore (flicker)
   *   - release between MIN_TAP and DRAG_HOLD → click LEFT/RIGHT
   *   - hold ≥ DRAG_HOLD → 'dragging' (mouseDown LEFT)
   *   - release while dragging → mouseUp LEFT
   *   - if `fist` label appears during 'down'/'dragging' → cancel
   *     (l'utente sta chiudendo il pugno per la dettatura, non click)
   */
  private leftPinchState: 'idle' | 'down' | 'dragging' | 'cancelled' = 'idle';
  private leftPinchStartedAt: number | null = null;
  private leftPinchKind: 'pinch_thumb_index' | 'pinch_thumb_middle' | null = null;
  /** Timestamp del primo frame di idle dopo un pinch attivo. Il release è
   *  "confermato" (e click/dragEnd emesso) solo se idle continua per
   *  ≥ LEFT_PINCH_RELEASE_DEBOUNCE_MS. Un pinch rilevato durante il
   *  debounce window resetta a null (era flicker). */
  private leftPinchReleaseAt: number | null = null;
  private leftClickLastFireMs = 0;

  /** Rate-limit diagnostic log per track-coast (1 line per second max). */
  private lastCoastLogAt = 0;
  /** Counter pubblico per dogfood: quante volte il coast ha mantenuto il cursore. */
  private coastFrames = 0;

  /** Swipe sample ring for left-hand wrist (palm center) over SWIPE_WINDOW_MS. */
  private leftSwipeSamples: SwipeSample[] = [];

  /** Last emitted PauseToggle was acted on — used to avoid repeated pulses. */
  private pauseLatched = false;

  /**
   * Frame-streak debounce for the pause gesture (AC-1.2 / minimize-control-fix).
   * Records the timestamp of the FIRST frame in the current contiguous "both
   * hands open_palm" streak. Reset to `null` on ANY frame where bothOpen is
   * false — a single discordant frame inside the 1500 ms hold window must
   * cancel the pause emit so naturally-shown hands cannot accidentally pause
   * the FSM. See docs/plans/minimize-control-fix.md AC-1.
   */
  private pauseStreakStart: number | null = null;

  /** Scissors-close pulse: only fire on rising edge (label transition idle→close). */
  private scissorsLast: GestureLabel | null = null;

  /** Same for palm_flick_down. */
  private flickLast: GestureLabel | null = null;

  /** TASK #v2.19 — current calibration; null falls back to mirror-only behavior. */
  private calibration: CalibrationData | null = null;

  // cursor-smoothness-optimization Phase 3 — pointer acceleration state.
  /** Active acceleration config; AppRoot pushes updates via setCursorAccel. */
  private cursorAccel: CursorAccelConfig = { ...DEFAULT_CURSOR_ACCEL };
  /** Last filtered (pre-accel) cursor sample for velocity tracking. */
  private lastAccelSample: { x: number; y: number; tMs: number } | null = null;
  /** EMA-smoothed cursor speed magnitude (u/s). */
  private accelSpeedEma = 0;

  // BUG-04 cursor coasting — extrapolate cursor when MediaPipe momentarily
  // loses tracking (motion blur). State updated on every successful emit.
  private coast: {
    x: number;            // last emitted screen-space x (post-mirror, [0,1])
    y: number;
    vx: number;           // velocity in screen-space units/sec
    vy: number;
    tMs: number;
  } | null = null;
  /** Wall time of the most recent successful emit (cursorHand visible). */
  private lastCursorEmitTMs = 0;

  // ---- Blocco 3 — PTT safety nets ---------------------------------------
  /** Active PTT safety config; AppRoot pushes settings updates via setPttSafety. */
  private pttSafety: PttSafetyConfig = { ...DEFAULT_PTT_SAFETY };

  /**
   * BUG-03 round 7: master switch for the PTT path. When false, the left-fist
   * gesture is ignored (no DICTATE_START emit). AppRoot pushes the value
   * from `settings.dictationEnabled` on bootstrap and on every settings:updated
   * reverse event. Default false — see settings-v2.ts for rationale.
   */
  private dictationEnabled = false;
  /** Set true after the FIRST blocked fist hold so we toast once per session. */
  private dictationDisabledToastShown = false;

  // ---- BUG-04 follow-up: press-and-hold PTT FSM ----------------------------
  /** PTT FSM phase. 'idle' = no fist; 'fist-down' = fist held, possibly DICTATING. */
  private fistPhase: 'idle' | 'fist-down' = 'idle';
  /** Wall time at which the fist rising-edge was observed. Null when phase=idle. */
  private firstFistAt: number | null = null;
  /** Was the left hand at `fist` last frame? Used to detect rising/falling edges. */
  private leftFistLastFrame = false;
  /** Cooldown until this wall time — used after a stop edge to debounce. */
  private dictateCooldownUntil = 0;
  /** True when DICTATE_START has been emitted for the current fist hold.
   *  Prevents re-firing on every frame while the fist is still down. */
  private dictateStartedForCurrentHold = false;
  /** Timestamp del primo frame non-fist dopo un fist-down attivo. Lo STOP
   *  viene emesso solo se non-fist persiste per ≥ PTT_RELEASE_DEBOUNCE_MS,
   *  filtrando flicker MediaPipe del classifier. Null quando il debounce
   *  non è in corso. */
  private fistReleaseAt: number | null = null;
  /** Wall time at which the current DICTATING session started; null when idle.
   *  Reset on every fist-release transition AND on any safety-net STOP. */
  private pttStartedAt: number | null = null;

  /** Last frame timestamp at which a left hand (any label) was visible.
   *  Used by the hand-lost grace guard; null when no left hand has been seen
   *  in the current DICTATING session. Reset on STOP. */
  private lastLeftHandSeenAt: number | null = null;

  /** Right-hand fingertip position recorded at DICTATING entry. Null if no
   *  right hand was visible at entry — the cursor-escape guard then no-ops
   *  for that session (re-armed if/when the right hand reappears). */
  private dictatingEntryRightTip: { x: number; y: number } | null = null;

  // ---- Blocco 5 — reclaim gesture (double-pinch both hands) ------------
  /** Detects the "exit MOUSE control" gesture. Runs every frame regardless
   *  of mode — it MUST work even when controlSource === MOUSE (that's the
   *  whole point: the only way to escape MOUSE mode is this gesture). */
  private readonly reclaimDetector: DoublePinchReclaimDetector;

  constructor(private readonly api: PreloadAPI, params?: OneEuroParams) {
    this.xFilter = new OneEuroFilter(params ?? DEFAULT_ONEEURO);
    this.yFilter = new OneEuroFilter(params ?? DEFAULT_ONEEURO);
    this.reclaimDetector = new DoublePinchReclaimDetector();
  }

  /** Test-only accessor for the reclaim detector. Production callers should
   *  not depend on this — the detector is wholly owned by the emitter. */
  _getReclaimDetector(): DoublePinchReclaimDetector {
    return this.reclaimDetector;
  }

  /**
   * Update the PTT safety config. AppRoot calls this on bootstrap and on
   * every `settings:updated` reverse-channel event. Values are copied
   * defensively so later mutations of the source object do not leak in.
   */
  setPttSafety(cfg: PttSafetyConfig): void {
    this.pttSafety = {
      maxHoldMs: cfg.maxHoldMs,
      handLostGraceMs: cfg.handLostGraceMs,
      cursorEscapeDeltaPct: cfg.cursorEscapeDeltaPct,
      cursorEscapeWindowMs: cfg.cursorEscapeWindowMs,
    };
  }

  getPttSafety(): PttSafetyConfig { return { ...this.pttSafety }; }

  /**
   * Master switch per il gesto pausa (entrambe le mani aperte ≥ 1500ms).
   * Default off — in dogfood scattava troppo facilmente. Configurabile via
   * Settings → Avanzate.
   */
  private pauseGestureEnabled = false;
  setPauseGestureEnabled(enabled: boolean): void {
    if (this.pauseGestureEnabled === enabled) return;
    this.pauseGestureEnabled = enabled;
    if (!enabled) {
      // Reset streak to avoid a residual tick triggering pause after disable.
      this.pauseStreakStart = null;
      delete this.holdStart.both_open;
    }
  }
  getPauseGestureEnabled(): boolean { return this.pauseGestureEnabled; }

  /**
   * BUG-03 round 7: enable/disable the PTT path entirely. AppRoot calls
   * this on boot and on every `settings:updated` event. When false, no
   * DICTATE_START is emitted regardless of the left fist gesture, and the
   * user gets a one-time toast explaining the situation.
   */
  setDictationEnabled(enabled: boolean): void {
    if (this.dictationEnabled === enabled) return;
    this.dictationEnabled = enabled;
    // Reset the toast latch so re-enable + re-disable surfaces the toast
    // again on the next blocked fist (rare, but cleaner for the user).
    this.dictationDisabledToastShown = false;
    // If we're currently DICTATING and the user just turned the feature
    // off, force-stop. Belt-and-braces.
    if (!enabled && this.mode === 'DICTATING') {
      this.forceDictateStop('Dettatura disattivata');
    }
  }

  getDictationEnabled(): boolean { return this.dictationEnabled; }

  /**
   * Update the active calibration. AppRoot calls this on bootstrap and on
   * every `settings:updated` reverse-channel event. Passing `null` reverts to
   * the v2.7 fallback (X-mirror only, no rect remapping).
   */
  setCalibration(cal: CalibrationData | null): void {
    this.calibration = cal;
  }

  getCalibration(): CalibrationData | null {
    return this.calibration;
  }

  /**
   * cursor-smoothness-optimization Phase 3 — push the user's acceleration
   * config from AppRoot. Defensive copy so later settings mutations don't
   * leak in. Set `enabled: false` for purely linear cursor mapping.
   */
  setCursorAccel(cfg: CursorAccelConfig): void {
    this.cursorAccel = {
      enabled: cfg.enabled,
      baseGain: cfg.baseGain,
      accelGain: cfg.accelGain,
      vMin: cfg.vMin,
      vMax: cfg.vMax,
    };
  }

  getCursorAccel(): CursorAccelConfig { return { ...this.cursorAccel }; }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  getMode(): EmitterMode { return this.mode; }

  setMode(mode: EmitterMode): void {
    this.mode = mode;
    if (mode !== 'CURSOR' && mode !== 'CLICKING' && mode !== 'DRAGGING') {
      this.xFilter.reset();
      this.yFilter.reset();
      // Phase 3: clear velocity tracker so a re-entry doesn't measure speed
      // across the gap (would yield a huge spurious gain).
      this.lastAccelSample = null;
      this.accelSpeedEma = 0;
      // BUG-04: clear coast so the cursor doesn't leak post-mode-change.
      this.coast = null;
    }
  }

  reset(): void {
    this.mode = 'IDLE';
    this.holdStart = {};
    this.cooldown = {};
    this.lastMoveAt = 0;
    this.dragActive = false;
    this.pinchKindHeld = null;
    this.rightPinchReleaseAt = null;
    this.leftSwipeSamples = [];
    this.pauseLatched = false;
    this.scissorsLast = null;
    this.flickLast = null;
    this.pttStartedAt = null;
    this.lastLeftHandSeenAt = null;
    this.dictatingEntryRightTip = null;
    this.pauseStreakStart = null;
    this.reclaimDetector.reset();
    this.xFilter.reset();
    this.yFilter.reset();
    this.lastAccelSample = null;
    this.accelSpeedEma = 0;
    this.coast = null;
    this.lastCursorEmitTMs = 0;
    this.coastFrames = 0;
    this.fistPhase = 'idle';
    this.firstFistAt = null;
    this.fistReleaseAt = null;
    this.leftFistLastFrame = false;
    this.dictateStartedForCurrentHold = false;
    this.dictateCooldownUntil = 0;
  }

  /**
   * Process a frame of classified hands. `tMs` should be `performance.now()`.
   * This is the single entry point — all FSM transitions happen here.
   */
  process(hands: ReadonlyArray<ClassifiedHand>, tMs: number): void {
    const right = hands.find((h) => h.hand === 'Right');
    const left = hands.find((h) => h.hand === 'Left');
    // BUG-01 regression debug: sample once per second to figure out why the
    // user is in HAND but no MOVE_CURSOR is reaching the main process.
    // Possible explanations we want to discriminate:
    //  - right hand absent (no MOVE_CURSOR by design)
    //  - right hand present but classifier label != 'idle' (e.g. stuck pinch)
    //  - mode stuck in DICTATING (cursor frozen by mode invariant)
    // BUG-04 follow-up: log diagnostici resi opt-IN (default OFF — attiva
    // con `window.__HC_DEBUG__ = true` da DevTools console). Il log a 1Hz
    // attraversava renderer→IPC→main stdout sotto `concurrently`, causando
    // un mini-stall di 5-10ms ogni secondo (sintomo: blip al cursore).
    if (
      typeof window !== 'undefined' &&
      (window as unknown as { __HC_DEBUG__?: boolean }).__HC_DEBUG__ === true &&
      Math.floor(tMs / 1000) !== this.lastDebugSampleSec
    ) {
      this.lastDebugSampleSec = Math.floor(tMs / 1000);
      // eslint-disable-next-line no-console
      console.info(
        `[bug03-classifier] mode=${this.mode} ` +
        `right=${right ? right.label : 'absent'} ` +
        `left=${left ? left.label : 'absent'} ` +
        `fistPhase=${this.fistPhase}`,
      );
    }

    // Tracking-loss diagnostic: log the rising edge of "right absent" streaks
    // ≥ 5 frames (~166 ms at 30 fps) and the recovery edge with the gap length.
    // This helps the user understand when MediaPipe loses the hand vs. when
    // the cursor genuinely should be still.
    const dbg = typeof window !== 'undefined'
      && (window as unknown as { __HC_DEBUG__?: boolean }).__HC_DEBUG__ === true;
    if (!right) {
      if (this.rightAbsentStreak === 0) this.rightAbsentStreakStartMs = tMs;
      this.rightAbsentStreak++;
      if (dbg && this.rightAbsentStreak === 5) {
        // eslint-disable-next-line no-console
        console.warn('[track-loss] right hand absent ≥5 frames — cursor will freeze');
      }
    } else if (this.rightAbsentStreak > 0) {
      if (dbg && this.rightAbsentStreak >= 5) {
        // eslint-disable-next-line no-console
        console.info(
          `[track-recovery] right hand returned after ${this.rightAbsentStreak} frames `
          + `(${(tMs - this.rightAbsentStreakStartMs) | 0} ms)`,
        );
      }
      this.rightAbsentStreak = 0;
    }

    // -----------------------------------------------------------------------
    // 0. Reclaim gesture (Blocco 5) — runs FIRST and unconditionally.
    // Even in MOUSE control, PAUSED, or DICTATING, the user must always be
    // able to escape MOUSE mode by double-pinching both hands. We feed every
    // frame to the detector regardless of mode and react when it fires.
    // -----------------------------------------------------------------------
    if (this.reclaimDetector.process(hands, tMs)) {
      // BUG-03 Round 8d: the double-pinch is now ALSO an exit from
      // DICTATING. When the user is in dictation, double-pinch acts as
      // "stop dictation and resume hand control" in one gesture.
      if (this.mode === 'DICTATING') {
        this.forceDictateStop('Dettatura interrotta');
      }
      if (typeof this.api.setControlSource === 'function') {
        this.api.setControlSource('HAND').catch(noop);
      }
      if (typeof this.api.showToast === 'function') {
        try {
          this.api.showToast({
            level: 'info',
            message: 'Controllo mani attivato',
            durationMs: 2500,
          });
        } catch {
          // Toast surface failure must not affect the rest of the frame pipeline.
        }
      }
    }

    // Blocco 3 (Step 5) — record any visible left hand BEFORE the PTT path,
    // so the hand-lost grace timer below has a fresh "last seen" anchor even
    // when the user is in idle/open_palm/etc. (not just during a fist hold).
    if (left) this.lastLeftHandSeenAt = tMs;

    // -----------------------------------------------------------------------
    // 1. Pause / resume — both hands open & held
    // -----------------------------------------------------------------------
    const bothOpen = !!(right && left
      && right.label === 'open_palm'
      && left.label === 'open_palm');
    this.handlePauseHold(bothOpen, tMs);

    if (this.mode === 'PAUSED') {
      // Suppress everything except continued un-pause detection.
      return;
    }

    // -----------------------------------------------------------------------
    // 2. PTT dictation — left fist held + safety nets (Blocco 3)
    // -----------------------------------------------------------------------
    const leftFist = !!(left && left.label === 'fist');
    const wasDictatingBefore = this.mode === 'DICTATING';
    // When the left hand is ABSENT (not classified at all this frame) we do
    // NOT treat that as a fist-release: tracking dropouts must go through the
    // hand-lost grace guard below, not trip an instant DICTATE_STOP. If the
    // left hand IS present with a non-fist label, that IS a release.
    const leftHandPresent = !!left;
    if (leftHandPresent) {
      this.handlePttHold(leftFist, tMs);
    } else if (this.mode !== 'DICTATING') {
      // Outside DICTATING with no left hand visible: clear any partial fist
      // timer so a hand reappearance starts a fresh hold window. Inside
      // DICTATING we leave state intact and rely on the grace guard below.
      delete this.holdStart.left_fist;
    }

    // BUG-03 Round 10: long-hold exits REMOVED per user request.
    // Dogfood: fist-hold + open-palm-hold gestures fired accidentally
    // far too often during normal hand movement (especially in minimize
    // mode where the classifier is more flickery). Now the ONLY exits
    // from DICTATING are:
    //   - double-pinch (both hands) — see reclaimDetector at top of process()
    //   - F8 (global shortcut) — main-side
    //   - Esc (global panic) — main-side
    //   - hard timeout (pttSafety.maxHoldMs = 10s)

    // Just transitioned INTO DICTATING this frame? Snapshot the right
    // fingertip for the cursor-escape guard. If no right hand is visible at
    // entry, the snapshot stays null and the guard no-ops for this session.
    if (this.mode === 'DICTATING' && !wasDictatingBefore) {
      this.dictatingEntryRightTip = right
        ? { x: right.fingertip.x, y: right.fingertip.y }
        : null;
    }

    // Safety net: hard timeout while DICTATING (default maxHoldMs = 10 s).
    // Still applies in the toggle model — protects against a user forgetting
    // to double-fist out, or a tracking dropout that prevents the exit gesture.
    if (this.mode === 'DICTATING' && this.pttStartedAt !== null
        && tMs - this.pttStartedAt > this.pttSafety.maxHoldMs) {
      this.forceDictateStop('Dettatura terminata (timeout)');
    }

    // BUG-03 Round 8d: the legacy "hand-lost grace" and "cursor escape"
    // safety nets are NO LONGER applied. They were tuned for the old
    // PTT-hold model where any hand-absence frame likely meant a fist
    // release. With the toggle model the user is allowed to put the left
    // hand down or move the right hand freely while DICTATING — they
    // exit by deliberate double-fist OR double-pinch. The hard timeout
    // above is the only remaining auto-exit.

    if (this.mode === 'DICTATING') {
      // Suppress cursor + click + shortcut emits during dictation (PRD §4.5).
      // Update swipe samples regardless so left-hand release does not produce
      // a stale velocity burst on resume.
      if (left) this.recordSwipeSample(left.palmCenter, tMs);
      return;
    }

    // -----------------------------------------------------------------------
    // 3. Cursor / click / drag — right hand
    // -----------------------------------------------------------------------
    // Fallback "single-hand cursor": MediaPipe può etichettare come "Left"
    // la mano fisica destra quando la webcam è specchiata nativamente (alcuni
    // driver Windows OEM), oppure l'utente sta legittimamente usando la
    // sinistra. Se è visibile UNA SOLA mano con label 'idle' E il PTT FSM
    // non è in mezzo a una sequenza double-fist, la usiamo per il cursor.
    // Tutte le gesture left-specific (pinch click, double-fist PTT, swipe)
    // restano gestite dai loro path dedicati, indipendenti da questo
    // fallback.
    // Single-hand fallback: se solo la sinistra è visibile e ha una posa
    // "neutra" (idle / open_palm / thumbs_up), la usiamo per il cursor.
    // Esclusi `fist` (PTT in corso) e `pinch_thumb_*` (left-click). La
    // condizione fistPhase === 'idle' garantisce che non siamo in mezzo a
    // una sequenza double-fist anche se il label corrente non è fist.
    const leftIsCursorPose = !!(left
      && this.fistPhase === 'idle'
      && (left.label === 'idle' || left.label === 'open_palm' || left.label === 'thumbs_up'));
    const cursorHand: ClassifiedHand | undefined = right
      ?? (leftIsCursorPose ? left : undefined);
    if (cursorHand) {
      this.handleRightHand(cursorHand, tMs);
    } else if (
      this.coast !== null
      && (tMs - this.lastCursorEmitTMs) <= COAST_MAX_MS
      && (tMs - this.lastCursorEmitTMs) > 0
    ) {
      // Mode is guaranteed CURSOR/CLICKING/DRAGGING/IDLE here (DICTATING +
      // PAUSED return early earlier in process()).
      // BUG-04 cursor coasting: extrapolate from last velocity for short
      // tracking gaps (motion blur, brief out-of-frame). Decays toward 0,
      // capped at COAST_MAX_MS so the cursor doesn't drift indefinitely.
      const dt = (tMs - this.coast.tMs) / 1000;
      const decay = Math.pow(COAST_VELOCITY_DECAY, Math.max(1, dt * 60));
      this.coast.vx *= decay;
      this.coast.vy *= decay;
      this.coast.x = clamp01(this.coast.x + this.coast.vx * dt);
      this.coast.y = clamp01(this.coast.y + this.coast.vy * dt);
      this.coast.tMs = tMs;
      this.api.moveCursor(this.coast.x, this.coast.y).catch(noop);
      // NB: deliberately NOT calling recordCursorEmit here — that would feed
      // the coasted positions back into the velocity estimator and produce
      // self-amplifying drift.
      this.lastCursorEmitTMs = tMs;
      this.coastFrames++;
      if (typeof window !== 'undefined'
          && (window as unknown as { __HC_DEBUG__?: boolean }).__HC_DEBUG__ === true
          && tMs - this.lastCoastLogAt > 1000) {
        this.lastCoastLogAt = tMs;
        // eslint-disable-next-line no-console
        console.info(
          `[track-coast] active dt=${(dt * 1000) | 0}ms total=${this.coastFrames}`,
        );
      }
    } else {
      // No right hand: cancel drag if needed and clear pinch hold.
      this.cancelPinchHold();
      if (this.dragActive) {
        this.emitDragEnd(this.dragLastX, this.dragLastY).catch(noop);
        this.dragActive = false;
        this.mode = 'CURSOR';
      }
    }

    // -----------------------------------------------------------------------
    // 4. Right-hand pulse shortcuts (scissors_close, palm_flick_down)
    // -----------------------------------------------------------------------
    this.handleRightPulses(right, tMs);

    // -----------------------------------------------------------------------
    // 5. Left-hand swipe shortcuts
    // -----------------------------------------------------------------------
    if (left) {
      this.recordSwipeSample(left.palmCenter, tMs);
      this.handleLeftSwipe(tMs);
    } else {
      this.leftSwipeSamples = [];
    }

    // -----------------------------------------------------------------------
    // 6. Left-hand pinch CLICK (BUG-03 Round 11). Mirror the right-hand
    //    click ergonomics on the left so a user with the right hand busy
    //    can still click. Suppressed when:
    //    - the right hand is ALSO pinching (ambiguity with double-pinch
    //      reclaim, which already has its own dedicated detector at the
    //      top of process()),
    //    - in DICTATING/PAUSED (mode invariants — handled by the FSM main),
    //    - cooldown active (shared CLICK cooldown).
    // -----------------------------------------------------------------------
    // At this point this.mode is one of IDLE/CURSOR/CLICKING/DRAGGING —
    // the DICTATING + PAUSED branches earlier in process() already
    // returned. Ergo no extra `mode !== 'DICTATING'` guard is needed.
    if (left) {
      const rightAlsoPinching = !!(right
        && (right.label === 'pinch_thumb_index' || right.label === 'pinch_thumb_middle'));
      if (!rightAlsoPinching) {
        this.handleLeftClick(left, tMs);
      } else {
        // Right is also pinching: reset state to avoid spurious release-fire
        // when both hands return to idle.
        this.resetLeftPinchState(tMs);
      }
    } else {
      this.resetLeftPinchState(tMs);
    }
  }

  // -------------------------------------------------------------------------
  // Pause / resume
  // -------------------------------------------------------------------------

  private handlePauseHold(bothOpen: boolean, tMs: number): void {
    // Master switch: gesto pausa disabilitato per default (default false in
    // settings-v2). Quando off, il gesto bothOpen non emette mai pauseToggle.
    if (!this.pauseGestureEnabled) {
      // Reset eventuale streak partita prima del disable. (No-op normale.)
      if (this.pauseStreakStart !== null) {
        this.pauseStreakStart = null;
        delete this.holdStart.both_open;
      }
      return;
    }
    if (bothOpen) {
      // Frame-streak debounce (AC-1.2): start streak on first contiguous
      // both-open frame; emit pauseToggle once the streak has accumulated
      // PAUSE_GESTURE ms WITHOUT a single discordant frame breaking it.
      if (this.pauseStreakStart === null) {
        this.pauseStreakStart = tMs;
        this.holdStart.both_open = tMs;
      }
      const held = tMs - this.pauseStreakStart;
      if (held >= HOLD_THRESHOLDS_MS.PAUSE_GESTURE && !this.pauseLatched) {
        if (this.canFire('PAUSE', tMs, COOLDOWNS_MS.PAUSE)) {
          this.cooldown.PAUSE = tMs;
          this.pauseLatched = true;
          this.mode = this.mode === 'PAUSED' ? 'IDLE' : 'PAUSED';
          // Reset streak so a one-shot emit per hold (re-arm requires a
          // discordant frame to break the streak).
          this.pauseStreakStart = null;
          delete this.holdStart.both_open;
          this.api.pauseToggle().catch(noop);
        }
      }
    } else {
      // Any single discordant frame breaks the streak IMMEDIATELY (AC-1.2).
      this.pauseStreakStart = null;
      delete this.holdStart.both_open;
      // Allow re-arm only after the gesture is released
      if (this.pauseLatched) this.pauseLatched = false;
    }
  }

  // -------------------------------------------------------------------------
  // PTT dictation
  // -------------------------------------------------------------------------

  /**
   * BUG-04 follow-up — PTT press-and-hold.
   *
   * Comportamento:
   *   - fist rising → fistPhase='fist-down', firstFistAt=tMs
   *   - mentre fist tenuto >= PTT_MIN_HOLD_MS, NOT already DICTATING, NOT in
   *     cooldown → emit DICTATE_START, mode=DICTATING
   *   - fist falling → se mode=DICTATING, emit DICTATE_STOP, mode=IDLE,
   *     cooldown PTT_COOLDOWN_MS. Reset phase=idle.
   *
   * Min hold filtra MediaPipe flicker; cooldown previene riattivazione
   * istantanea su bordi rumorosi.
   */
  private handlePttHold(leftFist: boolean, tMs: number): void {
    const debug = (typeof window !== 'undefined' && (window as unknown as { __HC_DEBUG__?: boolean }).__HC_DEBUG__ === true);

    // FIST attivo: cancella eventuale release pendente (era flicker).
    if (leftFist) {
      if (this.fistReleaseAt !== null) {
        if (debug) console.info(
          `[bug03-ptt] fist resumed during release-debounce (${(tMs - this.fistReleaseAt) | 0}ms) — flicker absorbed`,
        );
        this.fistReleaseAt = null;
      }
      // Rising edge: entra in 'fist-down'.
      if (this.fistPhase === 'idle' && !this.leftFistLastFrame && tMs >= this.dictateCooldownUntil) {
        this.fistPhase = 'fist-down';
        this.firstFistAt = tMs;
        this.dictateStartedForCurrentHold = false;
        if (debug) console.info(`[bug03-ptt] fist-down at t=${tMs | 0}`);
      }
      this.leftFistLastFrame = true;
      // Held fist: se passato MIN_HOLD e non ancora avviato, DICTATE_START.
      if (this.fistPhase === 'fist-down'
          && !this.dictateStartedForCurrentHold
          && this.firstFistAt !== null
          && tMs - this.firstFistAt >= PTT_MIN_HOLD_MS) {
        this.dictateStartedForCurrentHold = true;
        this.fireDictateStart(tMs);
      }
      return;
    }

    // NON-FIST: candidato a release (con debounce).
    this.leftFistLastFrame = false;
    if (this.fistPhase !== 'fist-down') return;
    if (this.fistReleaseAt === null) {
      // Primo frame non-fist: avvia il debounce window.
      this.fistReleaseAt = tMs;
      return;
    }
    if (tMs - this.fistReleaseAt < PTT_RELEASE_DEBOUNCE_MS) {
      // Ancora in debounce — aspetta.
      return;
    }
    // Release CONFERMATO. heldMs = pinch duration prima del primo non-fist.
    const releaseTMs = this.fistReleaseAt;
    const heldMs = this.firstFistAt !== null ? releaseTMs - this.firstFistAt : 0;
    this.fistPhase = 'idle';
    this.firstFistAt = null;
    this.fistReleaseAt = null;
    if (this.dictateStartedForCurrentHold && this.mode === 'DICTATING') {
      if (debug) console.warn(`[bug03-ptt] fist released after ${heldMs | 0}ms — DICTATE_STOP`);
      this.dictateCooldownUntil = tMs + PTT_COOLDOWN_MS;
      this.dictateStartedForCurrentHold = false;
      this.forceDictateStop(null);
    } else if (debug) {
      console.info(`[bug03-ptt] fist released too short (${heldMs | 0}ms < ${PTT_MIN_HOLD_MS}ms) — no DICTATE`);
    }
  }

  /**
   * Fire DICTATE_START on a press-and-hold rising-edge confirmation. Gates:
   *   - dictation master switch (settings)
   *   - DICTATE cooldown (FSM hard floor)
   *   - we're not already DICTATING
   */
  private fireDictateStart(tMs: number): void {
    if (this.mode === 'DICTATING') return; // already active
    if (!this.dictationEnabled) {
      if (!this.dictationDisabledToastShown) {
        this.dictationDisabledToastShown = true;
        if (typeof this.api.showToast === 'function') {
          try {
            this.api.showToast({
              level: 'info',
              message: 'Dettatura disattivata — attivala da Impostazioni (F2 → Vocale)',
              durationMs: 4000,
            });
          } catch { /* noop */ }
        }
      }
      return;
    }
    if (!this.canFire('DICTATE', tMs, COOLDOWNS_MS.DICTATE)) {
      if (typeof window !== 'undefined'
          && (window as unknown as { __HC_DEBUG__?: boolean }).__HC_DEBUG__ === true) {
        // eslint-disable-next-line no-console
        console.warn(`[bug03-toggle] dictateStart skipped — DICTATE cooldown`);
      }
      return;
    }
    this.cooldown.DICTATE = tMs;
    this.mode = 'DICTATING';
    this.pttStartedAt = tMs;
    this.dictatingEntryRightTip = null;
    if (typeof window !== 'undefined'
        && (window as unknown as { __HC_DEBUG__?: boolean }).__HC_DEBUG__ === true) {
      // eslint-disable-next-line no-console
      console.warn(`[bug03-toggle] →dictateStart emitted (press-hold), mode=DICTATING`);
    }
    this.api.dictateStart().catch(noop);
    if (typeof this.api.showToast === 'function') {
      try {
        this.api.showToast({
          level: 'info',
          message: 'Dettatura attiva — riapri il pugno per fermare',
          durationMs: 2500,
        });
      } catch { /* noop */ }
    }
  }

  /**
   * Force DICTATE_STOP from any safety net (timeout / hand-lost / cursor
   * escape) OR from the natural fist-release path. `reason` is the toast text
   * to surface to the user; pass `null` for the natural release (no toast).
   *
   * Centralizing the teardown here ensures the latch state stays consistent:
   * `pttStartedAt` lingers until the fist is released (so a single hold can't
   * re-trigger DICTATING after a forced stop), `lastLeftHandSeenAt` is reset
   * so the next session starts with a clean grace window, and the cursor
   * escape baseline is cleared.
   */
  private forceDictateStop(reason: string | null): void {
    if (typeof window !== 'undefined'
        && (window as unknown as { __HC_DEBUG__?: boolean }).__HC_DEBUG__ === true) {
      // eslint-disable-next-line no-console
      console.warn(
        `[bug03-toggle] forceDictateStop reason=${reason ?? 'natural'} prevMode=${this.mode}`,
      );
    }
    this.mode = 'IDLE';
    this.dictatingEntryRightTip = null;
    this.lastLeftHandSeenAt = null;
    if (reason === null) {
      // Natural release — clear the latch so the next fist hold can start a
      // new session immediately.
      this.pttStartedAt = null;
    }
    // For safety-net stops we deliberately KEEP `pttStartedAt !== null` until
    // the user releases the fist; `handlePttHold` reads this latch to refuse
    // re-entering DICTATING on the same hold.
    this.api.dictateStop().catch(noop);
    if (reason !== null) {
      if (typeof this.api.showToast === 'function') {
        try {
          this.api.showToast({ level: 'info', message: reason, durationMs: 3000 });
        } catch {
          // Toast surface failure must not affect the FSM.
        }
      } else {
        // No toast surface wired — log a privacy-safe single-line notice.
        // eslint-disable-next-line no-console
        console.info(`[IntentEmitter] PTT safety stop: ${reason}`);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Right-hand cursor / click / drag
  // -------------------------------------------------------------------------

  private handleRightHand(right: ClassifiedHand, tMs: number): void {
    // Filtered cursor coords from fingertip (INDEX_FINGER_TIP).
    const fx = this.xFilter.filter(right.fingertip.x, tMs);
    const fy = this.yFilter.filter(right.fingertip.y, tMs);
    const x = clamp01(fx);
    const y = clamp01(fy);

    // Pinch handling on RIGHT hand — click on release con debounce 150ms.
    // BUG-04 follow-up: drag rimosso (spostato sulla mano sinistra).
    if (right.label === 'pinch_thumb_index' || right.label === 'pinch_thumb_middle') {
      const kind = right.label;
      // Pinch attivo: cancella eventuale release pendente (era flicker
      // dell'hysteresis band PINCH_ENTER/EXIT).
      if (this.rightPinchReleaseAt !== null) {
        this.rightPinchReleaseAt = null;
      }
      if (this.pinchKindHeld === null) {
        this.pinchKindHeld = kind;
        this.holdStart[kind] = tMs;
      } else if (this.pinchKindHeld !== kind) {
        this.cancelPinchHold();
        this.pinchKindHeld = kind;
        this.holdStart[kind] = tMs;
      }
      // Pre-click pinch: stay in CLICKING; cursor continues to track.
      this.mode = 'CLICKING';
      this.lastMoveAt = tMs;
      const a = this.applyAccel(x, y, tMs);
      const m = this.mapToScreen(a.x, a.y);
      this.api.moveCursor(m.x, m.y).catch(noop);
      this.recordCursorEmit(m.x, m.y, tMs);
    } else {
      // RILASCIO candidato (label idle/open_palm/etc., non pinch).
      // Applichiamo il debounce LEFT_PINCH_RELEASE_DEBOUNCE_MS prima di
      // confermare il release: filtra flicker brevi causati dall'hysteresis
      // band del classifier (PINCH_ENTER 0.05 / PINCH_EXIT 0.08), che
      // precedentemente faceva scattare click "al primo contatto".
      if (this.pinchKindHeld !== null) {
        const kind = this.pinchKindHeld;
        const start = this.holdStart[kind] ?? tMs;
        // Avvia il debounce window al primo frame idle.
        if (this.rightPinchReleaseAt === null) {
          this.rightPinchReleaseAt = tMs;
          // NON cancellare pinchKindHeld ancora — aspettiamo il debounce.
          // Mode resta CLICKING (cursor non ricomincia a fare cursor-pure).
        } else if (tMs - this.rightPinchReleaseAt >= LEFT_PINCH_RELEASE_DEBOUNCE_MS) {
          // Release CONFERMATO. heldMs = pinch duration prima del primo idle.
          const heldMs = this.rightPinchReleaseAt - start;
          this.cancelPinchHold();
          this.rightPinchReleaseAt = null;
          if (heldMs >= HOLD_THRESHOLDS_MS.CLICK_PINCH) {
            if (this.canFire('CLICK', tMs, COOLDOWNS_MS.CLICK)) {
              this.cooldown.CLICK = tMs;
              const button = kind === 'pinch_thumb_index' ? 'LEFT' : 'RIGHT';
              this.api.click(button).catch(noop);
            }
          }
          this.mode = 'CURSOR';
        }
        // else: in debounce, suspend evaluation. Cursor non emesso.
      } else {
        // Pure cursor tracking — only when label is 'idle' (not open_palm,
        // scissors_close, etc., which are reserved for shortcuts/pulses).
        // Cursor tracking si attiva su tutte le pose "neutre" della mano:
        // idle (default), open_palm (mano aperta), thumbs_up (pollice su).
        // Esclusi: pinch_thumb_* (gestiti dal ramo pinch sopra), fist
        // (left-hand PTT), scissors_close + palm_flick_down (pulse actions).
        // Senza questa lista il cursore congelava ogni volta che MediaPipe
        // classificava la mano come open_palm/thumbs_up — pose che il
        // classifier rileva facilmente quando l'utente tiene la mano
        // distesa per muovere il cursore.
        if (
          right.label === 'idle'
          || right.label === 'open_palm'
          || right.label === 'thumbs_up'
        ) {
          if (this.mode !== 'DRAGGING') this.mode = 'CURSOR';
          this.lastMoveAt = tMs;
          const a = this.applyAccel(x, y, tMs);
          const m = this.mapToScreen(a.x, a.y);
          this.api.moveCursor(m.x, m.y).catch(noop);
          this.recordCursorEmit(m.x, m.y, tMs);
        }
      }
    }
  }

  private cancelPinchHold(): void {
    if (this.pinchKindHeld) {
      delete this.holdStart[this.pinchKindHeld];
      this.pinchKindHeld = null;
    }
    this.rightPinchReleaseAt = null;
  }

  // -------------------------------------------------------------------------
  // Right-hand pulse shortcuts (rising-edge only)
  // -------------------------------------------------------------------------

  private handleRightPulses(right: ClassifiedHand | undefined, tMs: number): void {
    if (!right) {
      this.scissorsLast = null;
      this.flickLast = null;
      return;
    }
    // Scissors close → ctrl+c
    if (right.label === 'scissors_close' && this.scissorsLast !== 'scissors_close') {
      this.fireShortcut('ctrl+c', tMs);
    }
    this.scissorsLast = right.label;

    // Palm flick down → ctrl+v
    if (right.label === 'palm_flick_down' && this.flickLast !== 'palm_flick_down') {
      this.fireShortcut('ctrl+v', tMs);
    }
    this.flickLast = right.label;
  }

  // -------------------------------------------------------------------------
  // Left-hand pinch CLICK (BUG-03 Round 11)
  // -------------------------------------------------------------------------
  //
  // Left-hand pinch FSM (BUG-04 follow-up — release-fire + hold-to-drag).
  //
  // Sostituisce la rising-edge logic: il click avviene SUL RILASCIO del
  // pinch (più affidabile contro il flicker MediaPipe). Hold prolungato
  // (≥ LEFT_PINCH_DRAG_HOLD_MS = 1000ms) attiva il drag (mouseDown LEFT)
  // che termina al rilascio (mouseUp LEFT). Se durante il hold appare la
  // label `fist`, il click/drag viene CANCELLATO — l'utente sta chiudendo
  // il pugno per la dettatura, non vuole click ambiguo.
  //
  // Il caller già gata questo metodo su:
  //   - right hand NOT pinching (avoids double-pinch reclaim collision)
  //   - mode != DICTATING/PAUSED
  private handleLeftClick(left: ClassifiedHand, tMs: number): void {
    const debug = (typeof window !== 'undefined' && (window as unknown as { __HC_DEBUG__?: boolean }).__HC_DEBUG__ === true);
    const label = left.label;
    const cur: 'pinch_thumb_index' | 'pinch_thumb_middle' | null =
      label === 'pinch_thumb_index'
        ? 'pinch_thumb_index'
        : label === 'pinch_thumb_middle'
        ? 'pinch_thumb_middle'
        : null;

    // FIST → cancella qualunque pinch pending. L'utente sta chiudendo il
    // pugno per la dettatura: durante la transizione open_palm → fist le
    // dita possono passare per un brief pinch_thumb_index spurio.
    if (label === 'fist') {
      if (this.leftPinchState === 'dragging') {
        const c = this.lastEmittedCursorNorm();
        this.api.dragEnd(c.x, c.y).catch(noop);
        if (debug) console.warn(`[bug03-left-click] drag cancelled by fist`);
      } else if (this.leftPinchState === 'down' && debug) {
        console.warn(`[bug03-left-click] pending click cancelled by fist`);
      }
      this.leftPinchState = 'cancelled';
      this.leftPinchStartedAt = null;
      this.leftPinchKind = null;
      this.leftPinchReleaseAt = null;
      return;
    }

    // PINCH attivo: cancella qualunque release pendente (era un flicker:
    // l'idle che avevamo visto era nell'hysteresis band del classifier).
    if (cur !== null) {
      if (this.leftPinchReleaseAt !== null) {
        if (debug) console.info(
          `[bug03-left-click] pinch resumed during debounce (${(tMs - this.leftPinchReleaseAt) | 0}ms idle) — flicker absorbed`,
        );
        this.leftPinchReleaseAt = null;
      }
      if (this.leftPinchState === 'idle' || this.leftPinchState === 'cancelled') {
        this.leftPinchState = 'down';
        this.leftPinchStartedAt = tMs;
        this.leftPinchKind = cur;
        if (debug) console.info(`[bug03-left-click] pinch-down kind=${cur}`);
      } else if (this.leftPinchState === 'down'
                 && this.leftPinchKind === 'pinch_thumb_index'
                 && this.leftPinchStartedAt !== null
                 && tMs - this.leftPinchStartedAt >= LEFT_PINCH_DRAG_HOLD_MS) {
        // Promote to drag: hold prolungato di pinch_thumb_index → mouseDown LEFT.
        this.leftPinchState = 'dragging';
        const c = this.lastEmittedCursorNorm();
        this.api.dragStart(c.x, c.y).catch(noop);
        if (debug) console.warn(`[bug03-left-click] DRAG START at (${c.x.toFixed(2)},${c.y.toFixed(2)})`);
      }
      return;
    }

    // IDLE / non-pinch / non-fist: candidato a release (in attesa di debounce).
    if (this.leftPinchState === 'down' && this.leftPinchStartedAt !== null) {
      // Marca il primo frame idle come inizio del debounce window.
      if (this.leftPinchReleaseAt === null) {
        this.leftPinchReleaseAt = tMs;
        return; // aspetta debounce
      }
      // Già in debounce: vediamo se il window è scaduto.
      if (tMs - this.leftPinchReleaseAt < LEFT_PINCH_RELEASE_DEBOUNCE_MS) {
        return; // ancora in debounce, NON fire
      }
      // Release CONFERMATO. heldMs = pinch duration prima del primo idle.
      const heldMs = this.leftPinchReleaseAt - this.leftPinchStartedAt;
      const kind = this.leftPinchKind;
      this.leftPinchState = 'idle';
      this.leftPinchStartedAt = null;
      this.leftPinchKind = null;
      this.leftPinchReleaseAt = null;
      if (heldMs < LEFT_PINCH_MIN_TAP_MS) {
        if (debug) console.info(`[bug03-left-click] release confirmed but too short (${heldMs | 0}ms) — no click`);
        return;
      }
      if (tMs - this.leftClickLastFireMs < LEFT_CLICK_COOLDOWN_MS) {
        if (debug) console.info(`[bug03-left-click] click suppressed by cooldown`);
        return;
      }
      this.leftClickLastFireMs = tMs;
      const button = kind === 'pinch_thumb_index' ? 'LEFT' : 'RIGHT';
      if (debug) console.warn(`[bug03-left-click] CLICK ${button} (held ${heldMs | 0}ms)`);
      this.api.click(button).catch(noop);
      return;
    }

    if (this.leftPinchState === 'dragging') {
      // Stesso pattern debounce per il dragEnd.
      if (this.leftPinchReleaseAt === null) {
        this.leftPinchReleaseAt = tMs;
        return;
      }
      if (tMs - this.leftPinchReleaseAt < LEFT_PINCH_RELEASE_DEBOUNCE_MS) {
        return;
      }
      const c = this.lastEmittedCursorNorm();
      this.api.dragEnd(c.x, c.y).catch(noop);
      if (debug) console.warn(`[bug03-left-click] DRAG END`);
      this.leftPinchState = 'idle';
      this.leftPinchStartedAt = null;
      this.leftPinchKind = null;
      this.leftPinchReleaseAt = null;
      return;
    }

    if (this.leftPinchState === 'cancelled') {
      // Aspetta che pinch sia davvero rilasciato (gestito dal label fist sopra).
      this.leftPinchState = 'idle';
      this.leftPinchReleaseAt = null;
    }
  }

  /** Helper: ritorna l'ultima posizione cursore normalizzata [0,1] usata
   *  per dragStart/dragEnd quando il drag origina dalla mano sinistra
   *  (la posizione del cursore è gestita dalla destra; left fa solo
   *  toggle del mouse button). Se non c'è ancora stato un emit cursor,
   *  fallback al centro schermo. */
  private lastEmittedCursorNorm(): { x: number; y: number } {
    if (this.coast !== null) {
      return { x: this.coast.x, y: this.coast.y };
    }
    return { x: 0.5, y: 0.5 };
  }

  /** Reset complete dello stato left-pinch. Chiamato da `process()` quando
   *  la mano sinistra non è visibile o quando il right hand sta pinching
   *  (collision con reclaim gesture). Se siamo in 'dragging' prima di
   *  resettare, emette dragEnd per non lasciare il mouse button stuck. */
  private resetLeftPinchState(tMs: number): void {
    void tMs;
    if (this.leftPinchState === 'dragging') {
      const c = this.lastEmittedCursorNorm();
      this.api.dragEnd(c.x, c.y).catch(noop);
    }
    this.leftPinchState = 'idle';
    this.leftPinchStartedAt = null;
    this.leftPinchKind = null;
    this.leftPinchReleaseAt = null;
  }

  // -------------------------------------------------------------------------
  // Left-hand swipe shortcuts
  // -------------------------------------------------------------------------

  private recordSwipeSample(p: Point2, tMs: number): void {
    this.leftSwipeSamples.push({ t: tMs, x: p.x, y: p.y });
    const cutoff = tMs - SWIPE_WINDOW_MS;
    while (this.leftSwipeSamples.length > 0 && this.leftSwipeSamples[0]!.t < cutoff) {
      this.leftSwipeSamples.shift();
    }
  }

  private handleLeftSwipe(tMs: number): void {
    if (this.leftSwipeSamples.length < 2) return;
    const first = this.leftSwipeSamples[0]!;
    const last = this.leftSwipeSamples[this.leftSwipeSamples.length - 1]!;
    const dt = (last.t - first.t) / 1000;
    if (dt < 0.05) return; // need a measurable window
    const vx = (last.x - first.x) / dt;
    const vy = (last.y - first.y) / dt;
    const absVx = Math.abs(vx);
    const absVy = Math.abs(vy);
    if (absVx < SWIPE_VELOCITY && absVy < SWIPE_VELOCITY) return;
    let kind: 'alt+tab' | 'alt+shift+tab' | 'ctrl+tab' | null = null;
    if (absVx >= absVy) {
      // Horizontal dominant
      if (vx > SWIPE_VELOCITY) kind = 'alt+tab';            // swipe right
      else if (vx < -SWIPE_VELOCITY) kind = 'alt+shift+tab'; // swipe left
    } else {
      if (vy < -SWIPE_VELOCITY) kind = 'ctrl+tab';           // swipe up
    }
    if (!kind) return;
    if (this.fireShortcut(kind, tMs)) {
      // Drain samples so we don't fire again on next frame from the same motion.
      this.leftSwipeSamples = [];
    }
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private fireShortcut(
    kind: 'alt+tab' | 'alt+shift+tab' | 'ctrl+tab' | 'ctrl+c' | 'ctrl+v',
    tMs: number,
  ): boolean {
    const cdKey = SHORTCUT_COOLDOWN_KEYS[kind];
    if (!this.canFire(cdKey, tMs, COOLDOWNS_MS.SHORTCUT)) return false;
    this.cooldown[cdKey] = tMs;
    this.api.shortcut(kind).catch(noop);
    return true;
  }

  private emitDragEnd(x: number, y: number): Promise<IntentAck> {
    return this.api.dragEnd(x, y);
  }

  private canFire(key: CooldownKey, tMs: number, cooldownMs: number): boolean {
    const last = this.cooldown[key];
    if (last === undefined) return true;
    return tMs - last >= cooldownMs;
  }

  /**
   * BUG-04 — registra l'ultima posizione cursor emessa con velocity per
   * permettere il coasting quando il tracking si interrompe brevemente.
   * Va chiamato ogni volta che si chiama `api.moveCursor(x, y)`.
   */
  private recordCursorEmit(x: number, y: number, tMs: number): void {
    if (this.coast !== null) {
      const dt = Math.max(0.001, (tMs - this.coast.tMs) / 1000);
      const vx = (x - this.coast.x) / dt;
      const vy = (y - this.coast.y) / dt;
      // EMA velocity to suppress jitter spikes — emphasis on recent samples.
      this.coast.vx = 0.6 * vx + 0.4 * this.coast.vx;
      this.coast.vy = 0.6 * vy + 0.4 * this.coast.vy;
      this.coast.x = x;
      this.coast.y = y;
      this.coast.tMs = tMs;
    } else {
      this.coast = { x, y, vx: 0, vy: 0, tMs };
    }
    this.lastCursorEmitTMs = tMs;
  }

  /**
   * cursor-smoothness-optimization Phase 3 — apply velocity-dependent gain.
   *
   * Computes instantaneous speed from filtered (x,y) samples, smooths it with
   * a fast EMA, then `gain = baseGain + accelGain * smoothstep(vMin, vMax, |v|)`.
   * The gain is applied as an expansion around the screen center (0.5, 0.5)
   * — i.e. small motions near the rest position stay near rest, big motions
   * reach the edges faster. Output is clamped to [0,1].
   *
   * This must run AFTER OneEuroFilter (so jitter doesn't drive spurious accel)
   * and BEFORE the X-mirror + activeRect remap (so the mapping math doesn't
   * change). When `cursorAccel.enabled === false`, returns (x, y) unchanged
   * — pure linear behavior.
   */
  private applyAccel(x: number, y: number, tMs: number): { x: number; y: number } {
    const cfg = this.cursorAccel;
    if (!cfg.enabled) {
      this.lastAccelSample = null;
      this.accelSpeedEma = 0;
      return { x, y };
    }
    let speed = 0;
    if (this.lastAccelSample !== null) {
      const dt = Math.max(1e-3, (tMs - this.lastAccelSample.tMs) / 1000);
      const dx = x - this.lastAccelSample.x;
      const dy = y - this.lastAccelSample.y;
      speed = Math.sqrt(dx * dx + dy * dy) / dt;
    }
    this.lastAccelSample = { x, y, tMs };
    // Fast EMA so a single noisy frame doesn't trigger overshoot, but the
    // user feels responsive (alpha=0.5 → ~50 ms time constant at 60 fps).
    this.accelSpeedEma = 0.5 * speed + 0.5 * this.accelSpeedEma;
    const gain = cfg.baseGain + cfg.accelGain * smoothstep(cfg.vMin, cfg.vMax, this.accelSpeedEma);
    const ax = clamp01(0.5 + (x - 0.5) * gain);
    const ay = clamp01(0.5 + (y - 0.5) * gain);
    return { x: ax, y: ay };
  }

  /**
   * Map a normalized webcam fingertip [0,1] inside the user's calibrated
   * activeRect onto the full screen [0,1], with X mirroring (DEC-021).
   *
   * Without calibration: behaves identically to v2.7 — pure (1-x, y) mirror.
   *
   * With calibration: linearly remap (x, y) from [rect.x1, rect.x2] ×
   * [rect.y1, rect.y2] to [0, 1] × [0, 1], clamp, then invert X to match the
   * mirrored webcam display. Hand outside the rect → cursor pinned to the
   * corresponding screen edge (clamp). The threshold gracefully handles
   * degenerate calibrations (rect width or height < 0.01) by falling back to
   * the mirror-only path so a bad save can't soft-lock the cursor.
   */
  private mapToScreen(x: number, y: number): { x: number; y: number } {
    const cal = this.calibration;
    if (!cal) {
      return { x: 1 - x, y };
    }
    const { x1, y1, x2, y2 } = cal.activeRect;
    const xw = x2 - x1;
    const yw = y2 - y1;
    if (xw < 0.01 || yw < 0.01) {
      return { x: 1 - x, y };
    }
    const cx = clamp01((x - x1) / xw);
    const cy = clamp01((y - y1) / yw);
    return { x: 1 - cx, y: cy };
  }
}

// ---------------------------------------------------------------------------
// Module-private utilities
// ---------------------------------------------------------------------------

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function noop(err: unknown): void {
  // Advisory FSM: dropped Intents are informational only (the main FSM is
  // authoritative). We log at warn level WITHOUT including any payload field
  // (privacy invariant — see module header).
  if (err && typeof err === 'object' && 'message' in (err as Record<string, unknown>)) {
    console.warn('IntentEmitter: api call failed');
  } else {
    console.warn('IntentEmitter: api call failed');
  }
}
