// HandControl — OverlayRenderer (PRD §11.5, TASK #23).
//
// Fullscreen Canvas 2D HUD layer drawn on top of the live camera preview.
// Visual language ports the HandConnect aesthetic — neon cyan/magenta hand
// skeleton with `shadowBlur` glow, pinch pre-commit ring, top-right state dot,
// top-left FSM label, bottom-center cheatsheet, top-center toast stack and
// "DICTATING…" pulse. Web Audio synth feedback for clicks and pinches.
//
// The canvas itself is `pointer-events: none` so the HUD never steals input
// from underlying windows. Owners are responsible for mounting the canvas;
// this module only draws into the supplied element.
//
// Threading: `start()` registers a single `requestAnimationFrame` loop. All
// dynamic state is mutated synchronously from public setters, which simply
// stash the latest values for the next frame to paint. No animations are
// scheduled imperatively — the rAF loop does the redraw work.
//
// Privacy: this module never reads or echoes transcript text. The transcribing
// indicator is driven by a boolean only.

import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { FsmState, IndicatorState } from '@shared/fsm';

/**
 * Minimal contract for overlay content that draws on top of the skeleton/HUD.
 * Implemented by CalibrationWizard. Lives here to avoid circular imports.
 */
export interface CanvasOverlayContent {
  isRunning(): boolean;
  render(tMs: number): void;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ToastInput {
  level: 'info' | 'warn' | 'error';
  message: string;
  durationMs?: number;
}

interface ActiveToast {
  level: 'info' | 'warn' | 'error';
  message: string;
  expiresAt: number;
}

type Handedness = ReadonlyArray<ReadonlyArray<{ categoryName: string }>>;

// ---------------------------------------------------------------------------
// Visual constants
// ---------------------------------------------------------------------------

/** MediaPipe hand skeleton edges (21 joints, 21 connections). */
const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  // Thumb
  [0, 1], [1, 2], [2, 3], [3, 4],
  // Index
  [0, 5], [5, 6], [6, 7], [7, 8],
  // Middle
  [5, 9], [9, 10], [10, 11], [11, 12],
  // Ring
  [9, 13], [13, 14], [14, 15], [15, 16],
  // Pinky
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

const COLOR_CYAN = '#00E5FF';
const COLOR_MAGENTA = '#FF2EC4';
const COLOR_AMBER = '#FFB020';
const COLOR_GRAY = '#888888';
const COLOR_RED = '#FF4444';
const COLOR_DIM = 'rgba(255,255,255,0.55)';
const COLOR_PANEL = 'rgba(8, 12, 22, 0.78)';
/** Blocco 6 indicator banner panel — slightly different alpha than the
 *  cheatsheet/calibration panel so the indicator reads as its own surface. */
const COLOR_PANEL_INDICATOR = 'rgba(10, 14, 26, 0.85)';

/** IndicatorState → color map (Blocco 6). */
const INDICATOR_COLOR: Record<IndicatorState, string> = {
  'Hand Control':  COLOR_CYAN,
  'Mouse Control': COLOR_GRAY,
  'Paused':        COLOR_AMBER,
  'Dictating':     COLOR_MAGENTA,
};

const PINCH_PRECOMMIT_THRESHOLD = 0.08;

const CHEATSHEET: ReadonlyArray<readonly [string, string]> = [
  ['Pinch thumb-index', 'Click LEFT'],
  ['Pinch thumb-middle', 'Click RIGHT'],
  ['Pinch held >400ms', 'Drag'],
  ['Left fist (held)', 'Push-to-talk dictation'],
  ['Scissors close (R)', 'Ctrl + C'],
  ['Palm flick down (R)', 'Ctrl + V'],
  ['Swipe right (L)', 'Alt + Tab'],
  ['Swipe left (L)', 'Alt + Shift + Tab'],
  ['Swipe up (L)', 'Ctrl + Tab'],
  ['Both palms 1.5s', 'Pause / Resume'],
  ['Esc', 'Panic exit'],
];

// ---------------------------------------------------------------------------
// OverlayRenderer
// ---------------------------------------------------------------------------

export class OverlayRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private rafId: number | null = null;
  private disposed = false;

  // Latest snapshots painted by the rAF loop.
  private latestLandmarks: NormalizedLandmark[][] = [];
  private latestHandedness: Handedness = [];
  private fsmState: FsmState = 'IDLE';
  private fsmReason = '';
  private transcribing = false;
  private active = true;
  private cheatsheetVisible = true;

  private readonly toasts: ActiveToast[] = [];

  // Wizard rendering (v0.2.0 wizard render fix — Option A).
  // OverlayRenderer drives the wizard's render() inside its own RAF loop so
  // the wizard's drawings live in the SAME draw() pass that issues the
  // clearRect — eliminating the cross-loop race that previously wiped
  // wizard pixels between frames.
  private overlayContent: CanvasOverlayContent | null = null;

  // Indicator banner (Blocco 6 — triple-surface indicator).
  // null = no banner; visible flag is consulted in addition to null check so
  // setIndicatorVisible(false) hides without clearing the cached state.
  private indicatorState: IndicatorState | null = null;
  private indicatorVisible = true;
  /** BUG-03 Round 8c: current mic RMS [0,1] for the level meter under the Dictating banner. */
  private micLevel = 0;

  // Calibration banner (Feature 2, TASK #v2.15)
  private calibrationBannerVisible = false;
  private calibrationBannerHandler: (() => void) | null = null;
  private calibrationBannerRect: { x: number; y: number; w: number; h: number } | null = null;
  private canvasMouseDownListener: ((e: MouseEvent) => void) | null = null;

  // Web Audio (lazy)
  private audioCtx: AudioContext | null = null;
  private audioBlocked = false;

  // DPR + resize handling
  private dpr = 1;
  private cssWidth = 0;
  private cssHeight = 0;
  private readonly resizeListener: () => void;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('OverlayRenderer: failed to acquire 2D context');
    this.ctx = ctx;
    this.resizeListener = (): void => this.handleResize();
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.resizeListener);
    }
    // Banner click handling — register a mousedown listener on the canvas. The
    // canvas itself is `pointer-events: none` for the HUD so this listener only
    // activates when callers (AppRoot) explicitly enable it via
    // `setCalibrationIncomplete(true)`, which flips pointer-events to 'auto'
    // on the banner rect (via hit-testing in code). For test-friendliness we
    // attach the listener once at construction.
    const handler = (ev: MouseEvent): void => this.handleCanvasMouseDown(ev);
    this.canvasMouseDownListener = handler;
    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('mousedown', handler as EventListener);
    }
    this.handleResize();
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  start(): void {
    if (this.disposed || this.rafId !== null) return;
    const tick = (): void => {
      if (this.disposed) return;
      this.draw();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  dispose(): void {
    this.stop();
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.resizeListener);
    }
    if (this.canvasMouseDownListener && typeof this.canvas.removeEventListener === 'function') {
      this.canvas.removeEventListener('mousedown', this.canvasMouseDownListener as EventListener);
    }
    this.canvasMouseDownListener = null;
    if (this.audioCtx && typeof this.audioCtx.close === 'function') {
      try { void this.audioCtx.close(); } catch { /* noop */ }
    }
    this.audioCtx = null;
  }

  // -------------------------------------------------------------------------
  // Public state setters
  // -------------------------------------------------------------------------

  drawSkeleton(landmarks: NormalizedLandmark[][], handedness: Handedness): void {
    this.latestLandmarks = landmarks;
    this.latestHandedness = handedness;
  }

  setFsmState(state: FsmState, reason?: string): void {
    this.fsmState = state;
    this.fsmReason = reason ?? '';
  }

  showToast(toast: ToastInput): void {
    const duration = toast.durationMs ?? 4000;
    this.toasts.push({
      level: toast.level,
      message: toast.message,
      expiresAt: performance.now() + duration,
    });
  }

  setTranscribing(on: boolean): void {
    this.transcribing = on;
  }

  toggleCheatsheet(): void {
    this.cheatsheetVisible = !this.cheatsheetVisible;
  }

  setActiveMode(active: boolean): void {
    this.active = active;
  }

  /**
   * Set the indicator state shown in the top-center banner. Pass `null` to
   * hide the banner. Per Blocco 6 — color/text mapping:
   *   - 'Hand Control'   → cyan
   *   - 'Mouse Control'  → gray
   *   - 'Paused'         → amber
   *   - 'Dictating'      → magenta
   */
  setIndicatorState(state: IndicatorState | null): void {
    this.indicatorState = state;
  }

  /**
   * Toggle banner rendering without dropping the cached state. When
   * `settings.stateIndicator.showBanner === false`, AppRoot calls
   * `setIndicatorVisible(false)` so flipping the toggle back on does not
   * require re-deriving state from FSM + ControlSource.
   */
  setIndicatorVisible(visible: boolean): void {
    this.indicatorVisible = visible;
  }

  /**
   * BUG-03 Round 8c: live mic level meter shown under the Dictating
   * banner so the user has visual feedback that the microphone is
   * actually picking up their voice. Value is RMS in [0, 1]. Set to 0
   * to hide the meter. AppRoot pushes a non-zero value during DICTATING
   * and resets to 0 on transition out.
   */
  setMicLevel(rms: number): void {
    this.micLevel = Math.max(0, Math.min(1, rms));
  }

  /**
   * Register (or clear) an overlay content layer (e.g. CalibrationWizard) that
   * will be rendered on top of the skeleton + HUD on every draw() pass. Pass
   * `null` to detach. The renderer only invokes `render()` when
   * `isRunning()` returns true, so callers may leave a paused wizard attached.
   */
  setWizard(content: CanvasOverlayContent | null): void {
    this.overlayContent = content;
  }

  // -------------------------------------------------------------------------
  // Calibration banner (Feature 2, TASK #v2.15)
  // -------------------------------------------------------------------------

  /**
   * Toggle the persistent "calibration incomplete" banner top-center. When
   * visible the banner is a clickable region — the registered callback (via
   * `onCalibrationBannerClick`) fires on `mousedown` inside the banner rect.
   */
  setCalibrationIncomplete(visible: boolean): void {
    this.calibrationBannerVisible = visible;
    if (!visible) {
      this.calibrationBannerRect = null;
    }
  }

  /** Register the click handler invoked when the banner is clicked. */
  onCalibrationBannerClick(handler: () => void): void {
    this.calibrationBannerHandler = handler;
  }

  /** @internal — exposed for tests. */
  _isCalibrationBannerVisible(): boolean {
    return this.calibrationBannerVisible;
  }

  /** @internal — exposed for tests; null if banner is hidden or never drawn. */
  _getCalibrationBannerRect(): { x: number; y: number; w: number; h: number } | null {
    return this.calibrationBannerRect;
  }

  // -------------------------------------------------------------------------
  // Web Audio
  // -------------------------------------------------------------------------

  playClick(volume = 0.3): void {
    const ctx = this.ensureAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(800, now);
    osc.frequency.exponentialRampToValueAtTime(200, now + 0.06);
    gain.gain.setValueAtTime(Math.max(0.0001, Math.min(1, volume)), now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  playPinchSound(): void {
    const ctx = this.ensureAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const tones = [400, 600, 800];
    const step = 0.03;
    tones.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * step);
      gain.gain.setValueAtTime(0.18, now + i * step);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + (i + 1) * step);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + i * step);
      osc.stop(now + (i + 1) * step + 0.01);
    });
  }

  private ensureAudioCtx(): AudioContext | null {
    if (this.audioCtx) return this.audioCtx;
    if (this.audioBlocked) return null;
    try {
      const Ctor = (typeof window !== 'undefined' && (window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext))
        || (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
      if (!Ctor) {
        this.audioBlocked = true;
        return null;
      }
      this.audioCtx = new Ctor();
      return this.audioCtx;
    } catch {
      this.audioBlocked = true;
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Resize / DPR
  // -------------------------------------------------------------------------

  private handleResize(): void {
    const dpr = (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
    const rect = (typeof this.canvas.getBoundingClientRect === 'function')
      ? this.canvas.getBoundingClientRect()
      : { width: this.canvas.width || 1280, height: this.canvas.height || 720 };
    const cssW = Math.max(1, Math.round(rect.width));
    const cssH = Math.max(1, Math.round(rect.height));
    this.dpr = dpr;
    this.cssWidth = cssW;
    this.cssHeight = cssH;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    // Always paint in CSS pixels — multiply by DPR for the backing store.
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------

  private draw(): void {
    // BUGFIX (v0.2.0 lag-when-minimized): when the host window is hidden the
    // canvas isn't visible to the user — skipping the entire draw() pass
    // (clearRect + skeleton + HUD chrome + indicator + wizard) frees ~5 ms of
    // CPU per frame for MediaPipe inference. The RAF stays scheduled by the
    // outer `start()` loop so the very next visible frame paints without any
    // re-arming. Note: rAF itself is throttled when hidden, so this branch
    // mostly matters during the brief window when rAF still fires (~1 Hz)
    // before the browser's full visibility-throttle kicks in.
    if (typeof document !== 'undefined' && document.hidden) {
      return;
    }
    const { ctx } = this;
    const w = this.cssWidth;
    const h = this.cssHeight;
    ctx.clearRect(0, 0, w, h);

    // MIRROR (DEC-021, Feature 1): apply a horizontal flip ONLY to the
    // camera-bound layers (skeleton + pinch ring) so they align with the
    // mirrored webcam preview the user sees. We use ctx.save / scale(-1,1) +
    // translate(-w,0) so the underlying normalized landmark.x values are NOT
    // mutated — downstream code (IntentEmitter, classifier prior) keeps the
    // raw landmark math intact. HUD chrome (FSM label, dots, toasts,
    // cheatsheet) draws AFTER restore() and stays unmirrored / readable.
    ctx.save();
    ctx.scale(-1, 1);
    ctx.translate(-w, 0);
    this.drawSkeletonLayer(w, h);
    this.drawPinchPrecommitRings(w, h);
    ctx.restore();

    this.drawFsmLabel();
    this.drawStateDot(w);
    if (this.transcribing) this.drawTranscribingPulse(w);
    if (this.cheatsheetVisible) this.drawCheatsheet(w, h);
    this.drawToasts(w);
    if (this.calibrationBannerVisible) this.drawCalibrationBanner(w);
    if (this.indicatorState !== null && this.indicatorVisible) {
      this.drawIndicatorBanner(w, this.indicatorState);
    }

    // Wizard layer is painted LAST so its dim panel + prompts sit on top of
    // skeleton + HUD chrome. It runs inside the same draw() pass to share the
    // same clearRect — avoiding the prior cross-loop wipe race.
    if (this.overlayContent && this.overlayContent.isRunning()) {
      this.overlayContent.render(performance.now());
    }
  }

  private drawCalibrationBanner(w: number): void {
    const { ctx } = this;
    const message = 'Calibrazione incompleta — clicca per ricalibrare';
    const padding = 14;
    const height = 38;
    ctx.save();
    ctx.font = 'bold 13px ui-monospace, Consolas, monospace';
    const metrics = ctx.measureText(message);
    const textW = (metrics && typeof metrics.width === 'number') ? metrics.width : message.length * 7;
    const boxW = Math.ceil(textW) + padding * 2;
    const x = Math.round((w - boxW) / 2);
    const y = 14;
    this.calibrationBannerRect = { x, y, w: boxW, h: height };

    ctx.fillStyle = COLOR_PANEL;
    ctx.strokeStyle = COLOR_MAGENTA;
    ctx.lineWidth = 1.5;
    ctx.shadowBlur = 18;
    ctx.shadowColor = COLOR_MAGENTA;
    this.roundRect(x, y, boxW, height, 8);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = COLOR_MAGENTA;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(message, x + boxW / 2, y + height / 2);
    ctx.restore();
  }

  /**
   * Draw the Blocco 6 indicator banner top-center. Colored dot + monospace
   * label inside a 140×30 panel. Painted in unmirrored coords so the text
   * reads correctly.
   */
  private drawIndicatorBanner(w: number, state: IndicatorState): void {
    const { ctx } = this;
    const color = INDICATOR_COLOR[state];
    const panelW = 140;
    const panelH = 30;
    const x = Math.round((w - panelW) / 2);
    const y = 6;
    const dotR = 6;

    ctx.save();
    ctx.fillStyle = COLOR_PANEL_INDICATOR;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.shadowBlur = 12;
    ctx.shadowColor = color;
    this.roundRect(x, y, panelW, panelH, 6);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Colored dot on the left.
    ctx.fillStyle = color;
    ctx.shadowBlur = 10;
    ctx.shadowColor = color;
    ctx.beginPath();
    ctx.arc(x + 14, y + panelH / 2, dotR, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;

    // Label.
    ctx.font = 'bold 12px ui-monospace, "JetBrains Mono", Consolas, monospace';
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(state, x + 14 + dotR + 8, y + panelH / 2);
    ctx.restore();

    // BUG-03 Round 8c: mic-level meter below the banner during DICTATING.
    // The user gets continuous visual feedback that the microphone is
    // picking up their voice — silence stays flat, normal speech fills
    // most of the bar. The dB-style log mapping makes quiet voice
    // visible without saturating on loud peaks.
    if (state === 'Dictating') {
      const meterX = x;
      const meterY = y + panelH + 4;
      const meterW = panelW;
      const meterH = 6;
      // Log-ish mapping: rms 0.001 → ~20%, rms 0.05 → ~80%, rms 0.5+ → 100%.
      // Pure RMS is too small for typical speech (peaks ~0.1) so a sqrt
      // gives a more readable bar.
      const filled = Math.max(0, Math.min(1, Math.sqrt(this.micLevel * 6)));
      ctx.save();
      // Background rail.
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      this.roundRect(meterX, meterY, meterW, meterH, 3);
      ctx.fill();
      // Active fill.
      if (filled > 0) {
        ctx.fillStyle = color;
        ctx.shadowBlur = 8;
        ctx.shadowColor = color;
        this.roundRect(meterX, meterY, Math.max(2, meterW * filled), meterH, 3);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private handleCanvasMouseDown(ev: MouseEvent): void {
    if (!this.calibrationBannerVisible || !this.calibrationBannerHandler) return;
    const rect = this.calibrationBannerRect;
    if (!rect) return;
    const target = ev.target as { getBoundingClientRect?: () => DOMRect } | null;
    let cx = ev.clientX;
    let cy = ev.clientY;
    if (target && typeof target.getBoundingClientRect === 'function') {
      const tr = target.getBoundingClientRect();
      if (tr) {
        cx -= tr.left;
        cy -= tr.top;
      }
    }
    if (cx >= rect.x && cx <= rect.x + rect.w
        && cy >= rect.y && cy <= rect.y + rect.h) {
      try { this.calibrationBannerHandler(); } catch { /* swallow */ }
    }
  }

  private drawSkeletonLayer(w: number, h: number): void {
    const { ctx } = this;
    for (let i = 0; i < this.latestLandmarks.length; i++) {
      const lms = this.latestLandmarks[i];
      if (!lms || lms.length < 21) continue;
      const handCats = this.latestHandedness[i];
      const handLabel = handCats && handCats[0]?.categoryName === 'Left' ? 'Left' : 'Right';
      const color = handLabel === 'Right' ? COLOR_CYAN : COLOR_MAGENTA;

      ctx.save();
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      ctx.shadowBlur = 18;
      ctx.shadowColor = color;

      // Edges
      ctx.beginPath();
      for (const [a, b] of HAND_CONNECTIONS) {
        const pa = lms[a];
        const pb = lms[b];
        if (!pa || !pb) continue;
        ctx.moveTo(pa.x * w, pa.y * h);
        ctx.lineTo(pb.x * w, pb.y * h);
      }
      ctx.stroke();

      // Joints
      for (const lm of lms) {
        ctx.beginPath();
        ctx.arc(lm.x * w, lm.y * h, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private drawPinchPrecommitRings(w: number, h: number): void {
    const { ctx } = this;
    for (let i = 0; i < this.latestLandmarks.length; i++) {
      const lms = this.latestLandmarks[i];
      if (!lms || lms.length < 21) continue;
      const thumb = lms[4];
      const index = lms[8];
      if (!thumb || !index) continue;
      // Use raw normalized distance (no bbox normalization needed for visual cue)
      const dx = thumb.x - index.x;
      const dy = thumb.y - index.y;
      const d = Math.hypot(dx, dy);
      if (d > PINCH_PRECOMMIT_THRESHOLD) continue;
      const alpha = 1 - d / PINCH_PRECOMMIT_THRESHOLD;
      const mx = ((thumb.x + index.x) / 2) * w;
      const my = ((thumb.y + index.y) / 2) * h;
      const radius = 14 + (1 - alpha) * 16;
      ctx.save();
      ctx.strokeStyle = COLOR_MAGENTA;
      ctx.globalAlpha = Math.max(0.2, alpha);
      ctx.lineWidth = 2;
      ctx.shadowBlur = 14;
      ctx.shadowColor = COLOR_MAGENTA;
      ctx.beginPath();
      ctx.arc(mx, my, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawFsmLabel(): void {
    const { ctx } = this;
    const text = this.fsmReason
      ? `${this.fsmState} · ${this.fsmReason}`
      : this.fsmState;
    ctx.save();
    ctx.font = '13px ui-monospace, "JetBrains Mono", Consolas, monospace';
    ctx.textBaseline = 'top';
    ctx.fillStyle = COLOR_DIM;
    ctx.fillText(text, 16, 14);
    ctx.restore();
  }

  private drawStateDot(w: number): void {
    const { ctx } = this;
    const color = this.active ? COLOR_CYAN : COLOR_AMBER;
    const cx = w - 22;
    const cy = 22;
    ctx.save();
    ctx.fillStyle = color;
    ctx.shadowBlur = 14;
    ctx.shadowColor = color;
    ctx.beginPath();
    ctx.arc(cx, cy, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawTranscribingPulse(w: number): void {
    const { ctx } = this;
    const t = performance.now() / 1000;
    const pulse = 0.6 + 0.4 * Math.sin(t * 4);
    const cx = w / 2;
    const cy = 36;
    ctx.save();
    ctx.strokeStyle = COLOR_MAGENTA;
    ctx.shadowBlur = 18;
    ctx.shadowColor = COLOR_MAGENTA;
    ctx.lineWidth = 2;
    ctx.globalAlpha = pulse;
    ctx.beginPath();
    ctx.arc(cx, cy, 18, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.font = 'bold 12px ui-monospace, Consolas, monospace';
    ctx.fillStyle = COLOR_MAGENTA;
    ctx.textAlign = 'center';
    ctx.fillText('DICTATING…', cx, cy + 28);
    ctx.restore();
  }

  private drawCheatsheet(w: number, h: number): void {
    const { ctx } = this;
    const lineH = 18;
    const padding = 14;
    const panelW = 360;
    const panelH = padding * 2 + 22 + CHEATSHEET.length * lineH;
    const x = Math.round((w - panelW) / 2);
    const y = h - panelH - 18;

    ctx.save();
    ctx.fillStyle = COLOR_PANEL;
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.45)';
    ctx.lineWidth = 1;
    ctx.shadowBlur = 18;
    ctx.shadowColor = 'rgba(0, 229, 255, 0.35)';
    this.roundRect(x, y, panelW, panelH, 10);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;

    ctx.font = 'bold 12px ui-monospace, Consolas, monospace';
    ctx.fillStyle = COLOR_CYAN;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText('GESTURE CHEATSHEET  ·  F1 to toggle', x + padding, y + padding);

    ctx.font = '12px ui-monospace, Consolas, monospace';
    let row = y + padding + 22;
    for (const [gesture, action] of CHEATSHEET) {
      ctx.fillStyle = COLOR_DIM;
      ctx.fillText(gesture, x + padding, row);
      ctx.fillStyle = COLOR_MAGENTA;
      ctx.textAlign = 'right';
      ctx.fillText(action, x + panelW - padding, row);
      ctx.textAlign = 'left';
      row += lineH;
    }
    ctx.restore();
  }

  private drawToasts(w: number): void {
    const now = performance.now();
    // Drop expired toasts
    for (let i = this.toasts.length - 1; i >= 0; i--) {
      const t = this.toasts[i];
      if (t && t.expiresAt <= now) this.toasts.splice(i, 1);
    }
    if (this.toasts.length === 0) return;

    const { ctx } = this;
    const padding = 10;
    const lineH = 26;
    let row = 80;
    ctx.save();
    ctx.font = '13px ui-monospace, Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (const toast of this.toasts) {
      const color = toast.level === 'error' ? COLOR_RED
        : toast.level === 'warn' ? COLOR_AMBER
        : COLOR_CYAN;
      ctx.textAlign = 'left';
      const metrics = ctx.measureText(toast.message);
      const textW = (metrics && typeof metrics.width === 'number') ? metrics.width : toast.message.length * 7;
      const boxW = Math.ceil(textW) + padding * 2;
      const x = Math.round((w - boxW) / 2);
      ctx.fillStyle = COLOR_PANEL;
      ctx.strokeStyle = color;
      ctx.shadowBlur = 14;
      ctx.shadowColor = color;
      this.roundRect(x, row, boxW, lineH, 6);
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = color;
      ctx.fillText(toast.message, x + padding, row + lineH / 2);
      row += lineH + 6;
    }
    ctx.restore();
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const { ctx } = this;
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  // ---------------------------------------------------------------------------
  // Test-only accessors (not part of public contract)
  // ---------------------------------------------------------------------------

  /** @internal — exposed for unit tests. */
  _isCheatsheetVisible(): boolean { return this.cheatsheetVisible; }
  /** @internal — exposed for unit tests. */
  _activeToastCount(): number { return this.toasts.length; }
  /** @internal — exposed for unit tests. */
  _getDpr(): number { return this.dpr; }
  /** @internal — force a paint pass (used by tests that don't run rAF). */
  _drawOnce(): void { this.draw(); }
  /** @internal — exposed for unit tests. */
  _getIndicatorState(): IndicatorState | null { return this.indicatorState; }
  /** @internal — exposed for unit tests. */
  _isIndicatorVisible(): boolean { return this.indicatorVisible; }
}
