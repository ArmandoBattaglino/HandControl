// HandControl — Global cursor feedback renderer (TASK #v2.37).
//
// Tiny renderer module loaded inside the GlobalCursorFeedbackWindow's
// fullscreen, click-through, transparent BrowserWindow. The main process
// sends:
//   - onCursorAt({xPx, yPx})  — current cursor position in absolute SCREEN
//                                pixels (NOT canvas-local — we convert at draw
//                                time using devicePixelRatio + screen offset)
//   - onAction({kind, xPx, yPx}) — a click/shortcut fired; spawn ripple/flash
//   - onCursorFeedbackConfig(cfg) — full config; we apply on next frame
//
// Privacy: this renderer NEVER receives transcripts, audio, PCM, or webcam
// pixels. Only screen-pixel cursor coordinates and action-kind enums.
//
// CSP-clean: no inline scripts, no eval, no remote resources.

interface CursorFeedbackColors {
  LEFT: string;
  RIGHT: string;
  DRAG: string;
  COPY: string;
  PASTE: string;
}

interface CursorFeedbackConfig {
  enabled: boolean;
  ring: boolean;
  trail: boolean;
  aura: boolean;
  ripple: boolean;
  flash: boolean;
  sound: boolean;
  colors: CursorFeedbackColors;
}

type ActionKind = keyof CursorFeedbackColors;

interface FeedbackBridge {
  onCursorAt?: (cb: (e: { xPx: number; yPx: number }) => void) => () => void;
  onAction?: (
    cb: (e: { kind: ActionKind; xPx: number; yPx: number }) => void,
  ) => () => void;
  onCursorFeedbackConfig?: (cb: (cfg: CursorFeedbackConfig) => void) => () => void;
}

const DEFAULT_COLORS: CursorFeedbackColors = {
  LEFT: '#00E5FF',
  RIGHT: '#FF2EC4',
  DRAG: '#FFB020',
  COPY: '#3CFF8E',
  PASTE: '#B85CFF',
};

const DEFAULT_CONFIG: CursorFeedbackConfig = {
  enabled: true,
  ring: true,
  trail: false,
  aura: false,
  ripple: true,
  flash: false,
  sound: true,
  colors: DEFAULT_COLORS,
};

/** A transient effect spawned by an action. */
interface Effect {
  kind: ActionKind;
  xPx: number;
  yPx: number;
  /** Effect type — ripple expands; flash is a brief white-ish pulse. */
  fx: 'ripple' | 'flash';
  /** Frame timestamp when spawned (performance.now()). */
  spawnedAt: number;
  /** Lifetime in milliseconds. */
  lifetimeMs: number;
}

interface RendererState {
  config: CursorFeedbackConfig;
  /** Last reported cursor position in screen pixels. null until first push. */
  cursorPx: { x: number; y: number } | null;
  /** Recent cursor positions for the trail effect (newest last). */
  trail: Array<{ x: number; y: number }>;
  /** Most recent action kind — drives idle ring color. */
  lastActionKind: ActionKind;
  /** Live effects, advanced and culled per frame. */
  activeEffects: Effect[];
}

const RIPPLE_LIFETIME_MS = 200;
const FLASH_LIFETIME_MS = 100;
const TRAIL_MAX_LEN = 30;

const state: RendererState = {
  config: DEFAULT_CONFIG,
  cursorPx: null,
  trail: [],
  lastActionKind: 'LEFT',
  activeEffects: [],
};

function getBridge(): FeedbackBridge {
  // Narrow with `unknown` to avoid colliding with the main HUD's
  // HandControlAPI type augmentation (declared in src/preload/index.ts).
  const w = window as unknown as { handcontrol?: unknown };
  return (w.handcontrol as FeedbackBridge | undefined) ?? {};
}

/**
 * Spawn an effect for a fired action. Each action kind triggers a ripple
 * (always) and a flash (only if config.flash). Color comes from config.colors.
 *
 * Effect coordinates are pinned to the click point — they do NOT track the
 * cursor's subsequent movement.
 */
function spawnEffect(kind: ActionKind, xPx: number, yPx: number): void {
  state.lastActionKind = kind;
  const now = performance.now();
  if (state.config.ripple) {
    state.activeEffects.push({
      kind,
      xPx,
      yPx,
      fx: 'ripple',
      spawnedAt: now,
      lifetimeMs: RIPPLE_LIFETIME_MS,
    });
  }
  if (state.config.flash) {
    state.activeEffects.push({
      kind,
      xPx,
      yPx,
      fx: 'flash',
      spawnedAt: now,
      lifetimeMs: FLASH_LIFETIME_MS,
    });
  }
}

/** Fit canvas to viewport with DPR awareness. Called on resize and at startup. */
function fitCanvas(canvas: HTMLCanvasElement): void {
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/**
 * Convert an absolute screen-pixel coordinate to canvas-local CSS pixels.
 * The window covers the primary display, but Electron's `window.screenX/Y`
 * tells us where the BrowserWindow sits in screen-space — subtract that to
 * align effects under the OS cursor.
 *
 * In practice the feedback window is positioned at primary-display origin so
 * screenX/screenY ≈ 0. We still subtract defensively in case the OS DPI
 * offsets us.
 */
function toCanvasPx(xPx: number, yPx: number): { x: number; y: number } {
  const ox = typeof window.screenX === 'number' ? window.screenX : 0;
  const oy = typeof window.screenY === 'number' ? window.screenY : 0;
  return { x: xPx - ox, y: yPx - oy };
}

function colorForKind(kind: ActionKind): string {
  return state.config.colors[kind] ?? DEFAULT_COLORS[kind];
}

function draw(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = window.innerWidth;
  const h = window.innerHeight;

  // Always clear — everything is redrawn each frame.
  ctx.clearRect(0, 0, w, h);

  if (!state.config.enabled) return;

  const cur = state.cursorPx;

  // ---- Aura (large pulsing circle, ~2 Hz, drawn behind everything) -------
  if (state.config.aura && cur) {
    const { x, y } = toCanvasPx(cur.x, cur.y);
    const t = (performance.now() % 500) / 500; // 2 Hz pulse
    const pulse = 0.6 + 0.4 * Math.sin(t * Math.PI * 2);
    const radius = 80;
    const color = colorForKind(state.lastActionKind);
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 16 * pulse;
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.25 + 0.25 * pulse;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, radius * (0.85 + 0.15 * pulse), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // ---- Trail (fading polyline through recent positions) ------------------
  if (state.config.trail && state.trail.length > 1) {
    const color = colorForKind(state.lastActionKind);
    const n = state.trail.length;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 6;
    ctx.lineWidth = 2.5;
    for (let i = 1; i < n; i++) {
      const a = state.trail[i - 1]!;
      const b = state.trail[i]!;
      const ca = toCanvasPx(a.x, a.y);
      const cb = toCanvasPx(b.x, b.y);
      // Alpha fades from 0 (oldest) to 1 (newest)
      ctx.globalAlpha = i / n;
      ctx.beginPath();
      ctx.moveTo(ca.x, ca.y);
      ctx.lineTo(cb.x, cb.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---- Ring (small neon ring at the current cursor) ----------------------
  if (state.config.ring && cur) {
    const { x, y } = toCanvasPx(cur.x, cur.y);
    const color = colorForKind(state.lastActionKind);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 12;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 12, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // ---- Active effects (ripples + flashes) --------------------------------
  if (state.activeEffects.length > 0) {
    const now = performance.now();
    const survivors: Effect[] = [];
    for (const e of state.activeEffects) {
      const age = now - e.spawnedAt;
      if (age >= e.lifetimeMs) continue; // expired
      survivors.push(e);
      const t = age / e.lifetimeMs; // 0..1
      const { x, y } = toCanvasPx(e.xPx, e.yPx);
      if (e.fx === 'ripple') {
        const radius = t * 80;
        const alpha = (1 - t) * 0.8;
        const color = colorForKind(e.kind);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.shadowColor = color;
        ctx.shadowBlur = 10;
        ctx.lineWidth = 3;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else {
        // flash — white-ish 60px circle, alpha 0.6 → 0
        const alpha = (1 - t) * 0.6;
        ctx.save();
        ctx.fillStyle = '#FFFFFF';
        ctx.shadowColor = colorForKind(e.kind);
        ctx.shadowBlur = 14;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(x, y, 30, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    state.activeEffects = survivors;
  }
}

// ---- Bootstrap -----------------------------------------------------------
function bootstrap(): void {
  const canvas = document.getElementById('fb-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    // eslint-disable-next-line no-console
    console.warn('[feedback] missing #fb-canvas');
    return;
  }
  fitCanvas(canvas);
  window.addEventListener('resize', () => fitCanvas(canvas));

  const api = getBridge();
  if (api && typeof api.onCursorFeedbackConfig === 'function') {
    api.onCursorFeedbackConfig((cfg) => {
      if (cfg && typeof cfg === 'object') {
        state.config = {
          ...DEFAULT_CONFIG,
          ...cfg,
          colors: { ...DEFAULT_COLORS, ...(cfg.colors ?? {}) },
        };
      }
    });
  }
  if (api && typeof api.onCursorAt === 'function') {
    api.onCursorAt(({ xPx, yPx }) => {
      if (typeof xPx !== 'number' || typeof yPx !== 'number') return;
      state.cursorPx = { x: xPx, y: yPx };
      // Append to trail (ring buffer of TRAIL_MAX_LEN positions).
      state.trail.push({ x: xPx, y: yPx });
      if (state.trail.length > TRAIL_MAX_LEN) {
        state.trail.splice(0, state.trail.length - TRAIL_MAX_LEN);
      }
    });
  }
  if (api && typeof api.onAction === 'function') {
    api.onAction(({ kind, xPx, yPx }) => {
      if (typeof xPx !== 'number' || typeof yPx !== 'number') return;
      if (kind !== 'LEFT' && kind !== 'RIGHT' && kind !== 'DRAG' && kind !== 'COPY' && kind !== 'PASTE') return;
      spawnEffect(kind, xPx, yPx);
    });
  }

  const tick = (): void => {
    if (
      canvas.width !== Math.round(window.innerWidth * (window.devicePixelRatio || 1))
    ) {
      fitCanvas(canvas);
    }
    draw(canvas);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
}

export {
  bootstrap as __feedbackBootstrap,
  draw as __feedbackDraw,
  spawnEffect as __feedbackSpawnEffect,
  state as __feedbackState,
  DEFAULT_CONFIG as __feedbackDefaultConfig,
  RIPPLE_LIFETIME_MS as __RIPPLE_LIFETIME_MS,
  FLASH_LIFETIME_MS as __FLASH_LIFETIME_MS,
  TRAIL_MAX_LEN as __TRAIL_MAX_LEN,
};
