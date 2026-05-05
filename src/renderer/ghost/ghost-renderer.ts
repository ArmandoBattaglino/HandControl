// HandControl — Ghost overlay renderer (TASK #v2.25, AREA v2-4 Feature 3).
//
// Tiny renderer module loaded inside the GhostOverlayWindow's BrowserWindow.
// The window is frameless, click-through, transparent — this script just
// paints the canvas with whatever the main process forwards.
//
// Subscriptions (via window.handcontrol):
//   - onGhostFrame(landmarks)  → re-render skeleton at next rAF
//   - onGhostConfig(config)    → re-style canvas chrome
//   - onGhostState(stateLabel) → update bottom-left badge text
//
// Privacy: this renderer NEVER receives or processes raw webcam pixels. The
// "showCamera" config flag here means "tint the panel background a deeper
// neon" — the actual camera feed stays in the main renderer's process. We
// keep the flag (rather than removing it) so the persisted config layout is
// preserved; future work can plumb a downscaled-thumbnail channel if perf
// budget allows.
//
// CSP-clean: no inline scripts, no eval, no remote resources.

interface GhostConfig {
  showCamera: boolean;
  showSkeleton: boolean;
  showStateLabel: boolean;
  opacity: number;
}

// MediaPipe hand landmark connections — same 21-point model as v1
// OverlayRenderer. We duplicate the constant rather than importing because
// this bundle must stay tiny and not pull in tasks-vision.
const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],            // thumb
  [0, 5], [5, 6], [6, 7], [7, 8],            // index
  [5, 9], [9, 10], [10, 11], [11, 12],       // middle
  [9, 13], [13, 14], [14, 15], [15, 16],     // ring
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20], // pinky + palm
];

const NEON_CYAN = '#00e6ff';
const NEON_AMBER = '#ffae00';
const NEON_MAGENTA = '#ff3ad6';

interface GhostBridge {
  onGhostFrame?: (cb: (landmarks: number[][][]) => void) => () => void;
  onGhostConfig?: (cb: (config: GhostConfig) => void) => () => void;
  onGhostState?: (cb: (state: string) => void) => () => void;
}

function getBridge(): GhostBridge {
  // The preload exposes onGhostFrame/Config/State on window.handcontrol.
  // We narrow with `unknown` to avoid colliding with the main HUD's
  // HandControlAPI type augmentation (which lives in src/preload/index.ts
  // and is the canonical declaration).
  const w = window as unknown as { handcontrol?: unknown };
  return (w.handcontrol as GhostBridge | undefined) ?? {};
}

interface GhostState {
  config: GhostConfig;
  landmarks: number[][][];
  fsmState: string;
}

const state: GhostState = {
  config: {
    showCamera: true,
    showSkeleton: true,
    showStateLabel: true,
    opacity: 0.85,
  },
  landmarks: [],
  fsmState: 'IDLE',
};

// Bug B fix — frame-id guard so the RAF tick skips redraw when no input
// changed since the last paint. Frames arrive at ~6.7 Hz (150 ms throttle in
// AppRoot) but the RAF tick runs at the display's native rate (60–144 Hz);
// without this guard `draw()` paints identical pixels every frame, dominating
// renderer CPU and producing the laggy "stutter" the user observed during
// dogfood. We bump the counter on every external input mutation (frame /
// config / state / canvas resize) and only call `draw()` when the counter
// has advanced. The RAF stays scheduled so window resize / DPR changes still
// trigger a paint via the resize-handler path.
let currentFrameId = 0;
let lastRenderedFrameId = 0;

function colorForState(s: string): string {
  switch (s) {
    case 'PAUSED':
      return NEON_AMBER;
    case 'DICTATING':
      return NEON_MAGENTA;
    default:
      return NEON_CYAN;
  }
}

function draw(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // showCamera: tint the panel a slightly deeper neon to indicate "camera
  // active". Since we don't actually receive pixels, this is the safest
  // privacy-preserving substitute.
  if (state.config.showCamera) {
    ctx.fillStyle = 'rgba(0, 80, 110, 0.25)';
    ctx.fillRect(0, 0, w, h);
  }

  // Skeleton: draw landmarks scaled to the canvas. Landmarks come in
  // normalized [0,1] camera space; we mirror horizontally so the user sees
  // the same orientation as the main HUD (DEC-021 mirror invariant).
  if (state.config.showSkeleton && state.landmarks.length > 0) {
    const stroke = colorForState(state.fsmState);
    ctx.strokeStyle = stroke;
    ctx.fillStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.shadowColor = stroke;
    ctx.shadowBlur = 4;

    for (const hand of state.landmarks) {
      if (!hand || hand.length === 0) continue;

      // Connections.
      for (const [a, b] of HAND_CONNECTIONS) {
        const pa = hand[a];
        const pb = hand[b];
        if (!pa || !pb || pa.length < 2 || pb.length < 2) continue;
        ctx.beginPath();
        // Mirror x so the user's right hand appears on the right of the panel.
        ctx.moveTo((1 - (pa[0] ?? 0)) * w, (pa[1] ?? 0) * h);
        ctx.lineTo((1 - (pb[0] ?? 0)) * w, (pb[1] ?? 0) * h);
        ctx.stroke();
      }
      // Joints.
      for (const p of hand) {
        if (!p || p.length < 2) continue;
        ctx.beginPath();
        ctx.arc((1 - (p[0] ?? 0)) * w, (p[1] ?? 0) * h, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.shadowBlur = 0;
  }

  // State label: bottom-left, color-coded.
  if (state.config.showStateLabel) {
    ctx.shadowBlur = 0;
    ctx.fillStyle = colorForState(state.fsmState);
    ctx.font = '10px ui-monospace, "JetBrains Mono", Consolas, monospace';
    ctx.textBaseline = 'bottom';
    ctx.fillText(state.fsmState, 6, h - 6);
  }
}

function fitCanvasToWindow(canvas: HTMLCanvasElement): void {
  // BrowserWindow size in CSS pixels — inner dimensions match because
  // GhostOverlayWindow uses no frame.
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

// ---- Bootstrap -----------------------------------------------------------
function bootstrap(): void {
  const canvas = document.getElementById('ghost-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    // eslint-disable-next-line no-console
    console.warn('[ghost] missing #ghost-canvas');
    return;
  }
  fitCanvasToWindow(canvas);
  window.addEventListener('resize', () => {
    fitCanvasToWindow(canvas);
    currentFrameId++;
  });

  const api = getBridge();
  if (api && typeof api.onGhostFrame === 'function') {
    api.onGhostFrame((landmarks) => {
      if (Array.isArray(landmarks)) {
        state.landmarks = landmarks;
        currentFrameId++;
      }
    });
  }
  if (api && typeof api.onGhostConfig === 'function') {
    api.onGhostConfig((config) => {
      if (config && typeof config === 'object') {
        state.config = { ...state.config, ...config };
        currentFrameId++;
      }
    });
  }
  if (api && typeof api.onGhostState === 'function') {
    api.onGhostState((s) => {
      if (typeof s === 'string') {
        state.fsmState = s;
        currentFrameId++;
      }
    });
  }

  // Render at the device's native rAF cadence — but only when something
  // changed (Bug B fix — see currentFrameId comment above). The RAF stays
  // scheduled so DPR / resize changes get picked up immediately via the
  // resize handler bumping the counter.
  const tick = (): void => {
    // BUGFIX (v0.2.0 lag-when-minimized — defensive parity with main HUD):
    // ghost windows are configured to remain VISIBLE while the main HUD is
    // minimized — that's the whole point of the ghost overlay. So this
    // branch should normally NOT trigger. But if the user temporarily
    // closes the ghost window or the OS hides it (e.g. workspace switch),
    // skip the redraw to save CPU. Symmetric with OverlayRenderer.draw().
    if (typeof document !== 'undefined' && document.hidden) {
      requestAnimationFrame(tick);
      return;
    }
    // Re-fit before draw in case the OS scaled the window between frames.
    if (
      canvas.width !== Math.round(window.innerWidth * (window.devicePixelRatio || 1))
    ) {
      fitCanvasToWindow(canvas);
      currentFrameId++;
    }
    if (currentFrameId !== lastRenderedFrameId) {
      lastRenderedFrameId = currentFrameId;
      draw(canvas);
    }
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

export { bootstrap as __ghostBootstrap, draw as __ghostDraw, state as __ghostState };
