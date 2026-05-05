// HandControl — State indicator mini-overlay renderer (Blocco 6).
//
// Tiny renderer module loaded inside the StateIndicatorWindow's BrowserWindow.
// The window is frameless, click-through, transparent — this script just
// updates the dot color and label text whenever main pushes a new state.
//
// Subscriptions (via window.handcontrol):
//   - onIndicatorState(state) → recolor the dot + label, set the Italian text
//
// Privacy: this renderer NEVER receives transcripts, audio, or any sensitive
// content — only the short `IndicatorState` enum string.
//
// CSP-clean: no inline scripts, no eval, no remote resources.

type IndicatorState = 'Hand Control' | 'Mouse Control' | 'Paused' | 'Dictating';

/** IndicatorState → dot/border color (matches OverlayRenderer banner). */
const COLOR_MAP: Record<IndicatorState, string> = {
  'Hand Control':  '#00E5FF', // cyan
  'Mouse Control': '#888888', // gray
  'Paused':        '#FFB020', // amber
  'Dictating':     '#FF2EC4', // magenta
};

/** Italian user-facing labels for consistency with the rest of the v2 UI. */
const LABEL_MAP: Record<IndicatorState, string> = {
  'Hand Control':  'Mani',
  'Mouse Control': 'Mouse',
  // Step 4 / minimize-control-fix.md — explicit, actionable label so the user
  // knows how to recover when the larger paused indicator flashes.
  'Paused':        '⏸ PAUSA — doppio pinch per riprendere',
  'Dictating':     'Dettatura',
};

interface IndicatorBridge {
  onIndicatorState?: (cb: (state: IndicatorState) => void) => () => void;
}

function getBridge(): IndicatorBridge {
  // The preload exposes onIndicatorState on window.handcontrol. Narrow with
  // `unknown` to avoid colliding with the main HUD's HandControlAPI type
  // augmentation.
  const w = window as unknown as { handcontrol?: unknown };
  return (w.handcontrol as IndicatorBridge | undefined) ?? {};
}

function isIndicatorState(value: unknown): value is IndicatorState {
  return (
    value === 'Hand Control' ||
    value === 'Mouse Control' ||
    value === 'Paused' ||
    value === 'Dictating'
  );
}

function applyState(state: IndicatorState): void {
  const dot = document.getElementById('dot');
  const text = document.getElementById('text');
  const panel = document.getElementById('indicator');
  const color = COLOR_MAP[state];
  const label = LABEL_MAP[state];
  if (dot) {
    dot.style.background = color;
    dot.style.color = color;
  }
  if (text) {
    text.textContent = label;
    text.style.color = color;
  }
  if (panel) {
    panel.style.borderColor = color;
    // Approximate the cyan glow proportional to the active color.
    panel.style.boxShadow = `0 0 10px ${color}73`;
  }
  // Step 4 / minimize-control-fix.md — toggle the .paused class so the CSS
  // pulse animation + larger font kicks in only while paused.
  if (document.body) {
    if (state === 'Paused') {
      document.body.classList.add('paused');
    } else {
      document.body.classList.remove('paused');
    }
  }
}

// Default state on load — the panel HTML already shows "Mani" so this is just
// belt-and-braces if the markup is ever simplified.
applyState('Hand Control');

const bridge = getBridge();
if (typeof bridge.onIndicatorState === 'function') {
  bridge.onIndicatorState((raw: unknown) => {
    if (!isIndicatorState(raw)) return;
    applyState(raw);
  });
}
