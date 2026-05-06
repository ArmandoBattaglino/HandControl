/**
 * OSController — PRD §11.10, Architecture §7 MUST-S-08, Research C.
 *
 * The ONE module in the codebase allowed to import `@nut-tree-fork/nut-js`
 * (lint-enforced via `.eslintrc.cjs` no-restricted-imports rule). All OS
 * input synthesis (mouse / keyboard / clipboard) flows through this class.
 *
 * Load-bearing safety responsibilities:
 *   1. `panicReleaseAll()` — releases the 8 standard modifier keys (Left/Right
 *      Alt, Ctrl, Shift, Super) plus any held mouse button. Best-effort, never
 *      throws. This is the single most important method in the file: every
 *      panic codepath (uncaughtException, SIGINT, before-quit, watchdog,
 *      ShortcutGuard) calls it.
 *   2. ATOMIC chords — every multi-key shortcut goes through `keyboard.type(...)`
 *      which presses+releases as a single unit. Per Research C, this eliminates
 *      ~80% of stuck-key risk: nut-js queues the matching KEYUP in the same
 *      call so a process death between press and release becomes impossible.
 *   3. Held-state tracking — drags track the held mouse button so the watchdog
 *      and panicReleaseAll can clean it up. We do NOT track modifiers as held
 *      for shortcuts (they use `type()` which auto-releases) — the held set
 *      is reserved for genuinely held states (currently: drag mouse button
 *      only).
 *   4. Clipboard-preserving paste — read clipboard → write transcript → Ctrl+V →
 *      restore. Used by STTService (AREA 6) for dictation injection.
 *
 * Coordinate normalization: `moveCursor(xNorm, yNorm)` accepts inputs in [0,1]
 * normalized landmark space and maps to absolute screen pixels via cached
 * `screen.width()` / `screen.height()`. The screen dimensions are resolved
 * lazily on first call (via async getter cache) — they cannot be read in the
 * constructor because the class is constructed before `app.whenReady()` in
 * AppShell, and `screen.*` requires an Electron-ready process. After first
 * resolution they are cached for the process lifetime.
 *
 * Privacy: this file MUST NOT log transcript text. The eslint
 * `no-restricted-syntax` rule enforces this for identifiers named `transcript`,
 * `pcm`, `audio` (see `.eslintrc.cjs`).
 */

import {
  mouse,
  keyboard,
  Key,
  Button,
  Point,
  screen,
  clipboard,
} from '@nut-tree-fork/nut-js';

/**
 * The 8 modifier keys released by `panicReleaseAll()`. Listed by matching
 * Left/Right pair so a partial release (e.g. only Left) still cleans both
 * sides — a real keyboard's stuck-modifier state can be either side, and
 * sending KEYUP for an unpressed key is a documented no-op.
 */
const PANIC_MODIFIERS: readonly Key[] = [
  Key.LeftAlt,
  Key.RightAlt,
  Key.LeftControl,
  Key.RightControl,
  Key.LeftShift,
  Key.RightShift,
  Key.LeftSuper,
  Key.RightSuper,
];

/** Type of the `kind` field in a SHORTCUT Intent (PRD §7.3). */
export type ShortcutKind =
  | 'alt+tab'
  | 'alt+shift+tab'
  | 'ctrl+tab'
  | 'ctrl+c'
  | 'ctrl+v';

/**
 * SystemKey commands — TASK #v2.51. Wraps OS-level media / volume keys.
 * Brightness is NOT supported in v0.2.0 (nut-js does not expose brightness
 * keys; OEM mappings are non-portable). Callers receive
 * `{ ok: false, error: 'unsupported' }` from sendSystemKey via ActionExecutor.
 */
export type SystemKeyCmd =
  | 'vol_up'
  | 'vol_down'
  | 'mute'
  | 'media_play_pause'
  | 'brightness_up'
  | 'brightness_down';

/**
 * Map of user-friendly chord tokens → nut-js Key. Used by
 * `typeArbitraryShortcut` (TASK #v2.51) and exhaustive enough to cover the
 * gestures bound by the default profile (Ctrl, Shift, Alt, Win, letters,
 * digits, F1..F12, arrows, special keys). Keys are matched
 * case-insensitively.
 *
 * IMPORTANT: this is the AUTHORITATIVE allow-list for arbitrary chords. Any
 * token not present here causes `typeArbitraryShortcut` to throw with a
 * field-level `unknown_key` error — we NEVER silently no-op a token because a
 * partial chord (e.g. Shift held without the trailing key) could leave a
 * modifier stuck on the host OS.
 */
const KEY_TOKEN_MAP: Readonly<Record<string, Key>> = (() => {
  const map: Record<string, Key> = {
    // Modifiers
    ctrl: Key.LeftControl,
    control: Key.LeftControl,
    shift: Key.LeftShift,
    alt: Key.LeftAlt,
    win: Key.LeftSuper,
    super: Key.LeftSuper,
    meta: Key.LeftSuper,
    cmd: Key.LeftSuper,
    // Whitespace / control
    enter: Key.Enter,
    return: Key.Enter,
    tab: Key.Tab,
    esc: Key.Escape,
    escape: Key.Escape,
    space: Key.Space,
    spacebar: Key.Space,
    backspace: Key.Backspace,
    delete: Key.Delete,
    del: Key.Delete,
    insert: Key.Insert,
    home: Key.Home,
    end: Key.End,
    pageup: Key.PageUp,
    pagedown: Key.PageDown,
    // Arrows
    up: Key.Up,
    down: Key.Down,
    left: Key.Left,
    right: Key.Right,
    // Punctuation commonly used in chords
    minus: Key.Minus,
    equal: Key.Equal,
    plus: Key.Equal, // common alias on US layout
    comma: Key.Comma,
    period: Key.Period,
    dot: Key.Period,
    slash: Key.Slash,
    backslash: Key.Backslash,
    semicolon: Key.Semicolon,
    quote: Key.Quote,
    grave: Key.Grave,
  };
  // Letters a-z
  const letterKeys: ReadonlyArray<[string, Key]> = [
    ['a', Key.A], ['b', Key.B], ['c', Key.C], ['d', Key.D], ['e', Key.E],
    ['f', Key.F], ['g', Key.G], ['h', Key.H], ['i', Key.I], ['j', Key.J],
    ['k', Key.K], ['l', Key.L], ['m', Key.M], ['n', Key.N], ['o', Key.O],
    ['p', Key.P], ['q', Key.Q], ['r', Key.R], ['s', Key.S], ['t', Key.T],
    ['u', Key.U], ['v', Key.V], ['w', Key.W], ['x', Key.X], ['y', Key.Y],
    ['z', Key.Z],
  ];
  for (const [tok, k] of letterKeys) map[tok] = k;
  // Digits 0-9 (use Num0..Num9 — top row)
  const digitKeys: ReadonlyArray<[string, Key]> = [
    ['0', Key.Num0], ['1', Key.Num1], ['2', Key.Num2], ['3', Key.Num3],
    ['4', Key.Num4], ['5', Key.Num5], ['6', Key.Num6], ['7', Key.Num7],
    ['8', Key.Num8], ['9', Key.Num9],
  ];
  for (const [tok, k] of digitKeys) map[tok] = k;
  // Function keys F1..F24 (nut-js exposes through F24)
  const fnKeys: ReadonlyArray<[string, Key]> = [
    ['f1', Key.F1], ['f2', Key.F2], ['f3', Key.F3], ['f4', Key.F4],
    ['f5', Key.F5], ['f6', Key.F6], ['f7', Key.F7], ['f8', Key.F8],
    ['f9', Key.F9], ['f10', Key.F10], ['f11', Key.F11], ['f12', Key.F12],
    ['f13', Key.F13], ['f14', Key.F14], ['f15', Key.F15], ['f16', Key.F16],
    ['f17', Key.F17], ['f18', Key.F18], ['f19', Key.F19], ['f20', Key.F20],
    ['f21', Key.F21], ['f22', Key.F22], ['f23', Key.F23], ['f24', Key.F24],
  ];
  for (const [tok, k] of fnKeys) map[tok] = k;
  return map;
})();

/** Tokens that the user may NOT bind. Reserved for the panic / safety system. */
const RESERVED_KEY_TOKENS: ReadonlySet<string> = new Set(['esc', 'escape']);

/** Internal: map a single user-friendly token to its Key. Throws on unknown. */
function tokenToKey(token: string): Key {
  const norm = token.toLowerCase();
  const k = KEY_TOKEN_MAP[norm];
  if (k === undefined) {
    throw new Error(`OSController.typeArbitraryShortcut: unknown key token '${token}'`);
  }
  return k;
}

/**
 * Discriminated event emitted by OSController for the global cursor-feedback
 * overlay (AREA v2-5 / TASK #v2.41). The `cursor-moved` variant fires after
 * each successful moveCursor; `action` fires after click/dragStart and the
 * `ctrl+c`/`ctrl+v` shortcut paths. Other shortcuts (alt+tab etc.) do NOT
 * emit — only the COPY/PASTE chords surface as feedback events.
 *
 * Privacy invariant (DEC-016 / MUST-S-04): events carry ONLY pixel
 * coordinates and action-kind enums. NEVER transcripts, NEVER PCM, NEVER any
 * payload from DICTATE_AUDIO_CHUNK Intents.
 */
export type OSEvent =
  | { kind: 'cursor-moved'; xPx: number; yPx: number }
  | {
      kind: 'action';
      action: 'LEFT' | 'RIGHT' | 'DRAG' | 'COPY' | 'PASTE';
      xPx: number;
      yPx: number;
    };

/**
 * Cursor-event throttle: maximum 30 emissions per second to keep IPC light.
 * 1000 / 30 ≈ 33 ms. Throttling is applied at the source (here) so listeners
 * never see more than 30 cursor-moved events/sec regardless of how fast
 * MOVE_CURSOR Intents arrive.
 */
const CURSOR_EMIT_MIN_INTERVAL_MS = 1000 / 30;

/** Internal mapping from ShortcutKind → atomic key chord. */
function keysForShortcut(kind: ShortcutKind): readonly Key[] {
  switch (kind) {
    case 'alt+tab':
      return [Key.LeftAlt, Key.Tab];
    case 'alt+shift+tab':
      return [Key.LeftAlt, Key.LeftShift, Key.Tab];
    case 'ctrl+tab':
      return [Key.LeftControl, Key.Tab];
    case 'ctrl+c':
      return [Key.LeftControl, Key.C];
    case 'ctrl+v':
      return [Key.LeftControl, Key.V];
  }
}

export class OSController {
  /** Held modifier set — reserved for genuinely held modifiers; chords use `type()`. */
  private readonly heldModifiers: Set<Key> = new Set();

  /** Tracks which mouse button (if any) is currently pressed via `dragStart`. */
  private heldMouseButton: 'LEFT' | 'RIGHT' | null = null;

  /** Cached screen dimensions; resolved lazily on first cursor move. */
  private screenWidth: number | null = null;
  private screenHeight: number | null = null;

  /** Set to true once `dispose()` has run; further calls are no-ops. */
  private disposed = false;

  /**
   * OSEvent listeners (AREA v2-5). Subscribed by the GlobalCursorFeedbackWindow
   * via AppShell. Empty by default — the feedback feature is opt-in.
   */
  private listeners: Array<(e: OSEvent) => void> = [];

  /** Last cursor pixel position; updated by moveCursor and read by click/drag/shortcut emit hooks. */
  private lastCursorPx: { x: number; y: number } | null = null;

  /** Throttle anchor for cursor-moved emissions (performance.now()). */
  private lastCursorEmitMs = 0;

  constructor() {
    // Configure nut-js for snappy actuation. Both are class-level config —
    // they must be set on the singletons exported by the package, not on
    // per-call options (the public API does not expose per-call delay).
    mouse.config.mouseSpeed = 1000; // px/sec for animated moves; setPosition is instant
    keyboard.config.autoDelayMs = 0; // no inter-key delay for chords
  }

  // ---- Mouse -----------------------------------------------------------

  /**
   * Move cursor to a normalized [0,1] landmark coordinate, mapped to screen
   * pixels. y is interpreted as 0=top, 1=bottom (matches MediaPipe convention
   * AND screen pixel convention, no flip needed).
   */
  async moveCursor(xNorm: number, yNorm: number): Promise<void> {
    if (this.disposed) return;
    const { w, h } = await this.getScreenSize();
    const px = clamp(xNorm, 0, 1) * (w - 1);
    const py = clamp(yNorm, 0, 1) * (h - 1);
    const xPx = Math.round(px);
    const yPx = Math.round(py);
    await mouse.setPosition(new Point(xPx, yPx));
    // Track the resolved pixel position so click / dragStart / shortcut emit
    // hooks know where the cursor actually ended up (we don't query nut-js's
    // mouse.getPosition — slow on Windows and not always available).
    this.lastCursorPx = { x: xPx, y: yPx };
    // Throttled emit (max ~30/s) to keep IPC light. Throttling is applied at
    // the SOURCE per the AREA v2-5 spec.
    const now = performance.now();
    if (now - this.lastCursorEmitMs >= CURSOR_EMIT_MIN_INTERVAL_MS) {
      this.lastCursorEmitMs = now;
      this.emit({ kind: 'cursor-moved', xPx, yPx });
    }
  }

  /** Atomic click. No held state. */
  async click(button: 'LEFT' | 'RIGHT'): Promise<void> {
    if (this.disposed) return;
    const btn = button === 'LEFT' ? Button.LEFT : Button.RIGHT;
    await mouse.click(btn);
    // Emit feedback event AFTER the click lands. Position comes from our last
    // tracked moveCursor call — if the user clicks before any cursor move,
    // we fall back to (0,0) which the renderer clamps off-screen visually.
    const pos = this.lastCursorPx ?? { x: 0, y: 0 };
    this.emit({ kind: 'action', action: button, xPx: pos.x, yPx: pos.y });
  }

  /** Begin a drag at the given normalized coord. Tracks held state for watchdog/panic. */
  async dragStart(xNorm: number, yNorm: number): Promise<void> {
    if (this.disposed) return;
    await this.moveCursor(xNorm, yNorm);
    await mouse.pressButton(Button.LEFT);
    this.heldMouseButton = 'LEFT';
    const pos = this.lastCursorPx ?? { x: 0, y: 0 };
    this.emit({ kind: 'action', action: 'DRAG', xPx: pos.x, yPx: pos.y });
  }

  /** Continue a drag — move while button is held. */
  async dragMove(xNorm: number, yNorm: number): Promise<void> {
    if (this.disposed) return;
    await this.moveCursor(xNorm, yNorm);
  }

  /** End a drag. Releases the LEFT mouse button and clears held state. */
  async dragEnd(xNorm: number, yNorm: number): Promise<void> {
    if (this.disposed) return;
    try {
      await this.moveCursor(xNorm, yNorm);
    } finally {
      try {
        await mouse.releaseButton(Button.LEFT);
      } finally {
        this.heldMouseButton = null;
      }
    }
  }

  // ---- Keyboard chords (atomic, self-cleaning) -------------------------

  /**
   * Send a multi-key chord via `keyboard.type(...)`. ATOMIC: nut-js queues the
   * matching KEYUP in the same call, so a process death mid-call cannot leave
   * a modifier stuck on the host OS. Use this for ALL one-shot shortcuts.
   *
   * Per Research C insight #1, never use `pressKey`/`releaseKey` for one-shot
   * chords — held-state risk without compensating safety.
   */
  async sendShortcut(kind: ShortcutKind): Promise<void> {
    if (this.disposed) return;
    const keys = keysForShortcut(kind);
    await keyboard.type(...keys);
    // Surface ctrl+c → COPY and ctrl+v → PASTE as feedback events. Other
    // shortcuts (alt+tab etc.) intentionally do NOT emit — they are window-
    // switching chords with no obvious cursor-anchored visual feedback.
    if (kind === 'ctrl+c' || kind === 'ctrl+v') {
      const pos = this.lastCursorPx ?? { x: 0, y: 0 };
      const action = kind === 'ctrl+c' ? 'COPY' : 'PASTE';
      this.emit({ kind: 'action', action, xPx: pos.x, yPx: pos.y });
    }
  }

  /**
   * Type freeform text via nut-js (used by STTService as a fallback when
   * the clipboard-preserving paste path is unavailable). Atomic per-character.
   * NOTE: Not currently called by the FSMReducer; preserved for AREA 6 wiring.
   */
  async typeText(text: string): Promise<void> {
    if (this.disposed) return;
    await keyboard.type(text);
  }

  // ---- AREA v2-6 extensions (TASK #v2.51) ------------------------------

  /**
   * Atomic middle-click. Mirrors `click()` but uses Button.MIDDLE — added for
   * the AREA v2-6 ActionDescriptor.click({button:'MIDDLE'}) dispatch path.
   * Emits no OSEvent ('action' kind only models LEFT/RIGHT/DRAG/COPY/PASTE
   * cursor-feedback events; middle-click bypasses the feedback overlay).
   */
  async clickMiddle(): Promise<void> {
    if (this.disposed) return;
    await mouse.click(Button.MIDDLE);
  }

  /**
   * Generalized atomic chord — accepts user-friendly key tokens (e.g.
   * `['Ctrl','Shift','P']`). Maps each token via `KEY_TOKEN_MAP` (case-
   * insensitive) and delegates to `keyboard.type(...mappedKeys)` so the chord
   * presses+releases as a single ATOMIC unit (Research C insight #1 — same
   * stuck-key safety as `sendShortcut`).
   *
   * Reserved tokens (currently: 'Esc'/'Escape') are rejected at this layer so
   * a user-defined binding can never overwrite the global panic accelerator.
   * Unknown tokens throw a clear error — we NEVER silently no-op a token
   * because a partial chord could leave a modifier stuck on the host OS.
   *
   * @throws Error('OSController.typeArbitraryShortcut: empty key list')
   * @throws Error('OSController.typeArbitraryShortcut: reserved key token ...')
   * @throws Error('OSController.typeArbitraryShortcut: unknown key token ...')
   */
  async typeArbitraryShortcut(keys: readonly string[]): Promise<void> {
    if (this.disposed) return;
    if (keys.length === 0) {
      throw new Error('OSController.typeArbitraryShortcut: empty key list');
    }
    const mapped: Key[] = [];
    for (const tok of keys) {
      const norm = tok.toLowerCase();
      if (RESERVED_KEY_TOKENS.has(norm)) {
        throw new Error(
          `OSController.typeArbitraryShortcut: reserved key token '${tok}'`,
        );
      }
      mapped.push(tokenToKey(tok));
    }
    await keyboard.type(...mapped);
  }

  /**
   * Send a media / volume / brightness system key. Mapped to the
   * `Key.Audio*` constants exposed by the nut-js fork (which compile to
   * Win32 VK_VOLUME_* / VK_MEDIA_* virtual keys via `SendInput`).
   *
   * Brightness is NOT supported in v0.2.0: the nut-js fork does not expose
   * brightness virtual keys, and OEM Fn-key chords are non-portable. Callers
   * receive an `Error('unsupported')` which ActionExecutor translates into
   * `{ ok: false, error: 'unsupported' }` and a toast.
   *
   * `media_play_pause` maps to `Key.AudioPlay` — Windows treats VK_MEDIA_PLAY_PAUSE
   * as a single toggle key, which is what AudioPlay corresponds to in nut-js.
   *
   * @throws Error('unsupported') for brightness commands.
   */
  async sendSystemKey(cmd: SystemKeyCmd): Promise<void> {
    if (this.disposed) return;
    let k: Key;
    switch (cmd) {
      case 'vol_up':
        k = Key.AudioVolUp;
        break;
      case 'vol_down':
        k = Key.AudioVolDown;
        break;
      case 'mute':
        k = Key.AudioMute;
        break;
      case 'media_play_pause':
        k = Key.AudioPlay;
        break;
      case 'brightness_up':
      case 'brightness_down':
        // Surface as `unsupported` — ActionExecutor translates this to a
        // user-visible toast and a {ok:false} ack. We deliberately do NOT
        // attempt an OEM Fn-key fallback (DEC: TASK #v2.51 spec).
        throw new Error('unsupported');
    }
    await keyboard.type(k);
  }

  // ---- Clipboard-preserving paste --------------------------------------

  /**
   * Inject `text` into the foreground field by:
   *   1. Save current clipboard text.
   *   2. Write `text` to clipboard.
   *   3. Send Ctrl+V atomically.
   *   4. After a small delay, restore the saved clipboard.
   *
   * Used exclusively by STTService for transcript injection (PRD §11.11 step 6,
   * FR-V-06). The 50 ms restore delay matches the PRD spec (§11.10 says
   * 150 ms; we use 150 ms to match exactly).
   *
   * Privacy: `text` may be transcript content. NEVER log it. The eslint
   * no-restricted-syntax rule enforces this for `transcript` identifiers; we
   * additionally avoid logging the local variable here.
   */
  async pasteWithClipboardRestore(text: string): Promise<void> {
    if (this.disposed) return;
    let saved = '';
    try {
      saved = await clipboard.getContent();
    } catch {
      // best-effort; if read fails we still write+restore-empty
      saved = '';
    }
    try {
      await clipboard.setContent(text);
      await keyboard.type(Key.LeftControl, Key.V);
      // Small delay so the foreground app has time to read clipboard before
      // we overwrite it with the restored content.
      await sleep(150);
    } finally {
      try {
        await clipboard.setContent(saved);
      } catch {
        // Best-effort; failure to restore is logged at error level by caller
      }
    }
  }

  // ---- Modifier safety -------------------------------------------------

  /**
   * THE load-bearing API. Releases the 8 standard modifier keys plus any
   * held mouse button. Best-effort: every individual release is wrapped in
   * try/catch; a single failure does NOT prevent subsequent releases.
   *
   * Called by:
   *   - constructor sweep (via AppShell startup, per Research C insight #3)
   *   - app.before-quit (AppShell)
   *   - process.uncaughtException (AppShell)
   *   - process.SIGINT (AppShell)
   *   - Watchdog interval timeout (Watchdog.ts)
   *   - ShortcutGuard panic (ShortcutGuard.ts)
   *   - FSMReducer state-exit belt-and-braces
   *
   * MUST NOT throw. MUST be idempotent. MUST be cheap enough to call from
   * synchronous lifecycle hooks (it's async but each individual nut-js call
   * is millisecond-scale on Windows).
   */
  async panicReleaseAll(): Promise<void> {
    // Release every modifier — even ones we never tracked as held. A spurious
    // KEYUP for a non-pressed key is a no-op; a missing KEYUP for a pressed
    // key is catastrophic (Research C: AutoHotkey community wisdom).
    for (const k of PANIC_MODIFIERS) {
      try {
        await keyboard.releaseKey(k);
      } catch {
        // ignore — best effort, never throw out of panic
      }
    }
    this.heldModifiers.clear();

    // Release any mouse button we were holding via dragStart.
    if (this.heldMouseButton !== null) {
      const btn =
        this.heldMouseButton === 'LEFT' ? Button.LEFT : Button.RIGHT;
      try {
        await mouse.releaseButton(btn);
      } catch {
        // ignore
      }
      this.heldMouseButton = null;
    }
  }

  /** Watchdog inspects this to decide whether to fire panic release. */
  getHeldModifiers(): readonly Key[] {
    return Array.from(this.heldModifiers);
  }

  /** Watchdog inspects this to decide whether to fire panic release. */
  getHeldMouseButton(): 'LEFT' | 'RIGHT' | null {
    return this.heldMouseButton;
  }

  /**
   * Most-recent resolved pixel position written by `moveCursor`. Used by
   * FSMReducer (Step 2 / minimize-control-fix.md) to anchor the
   * SystemCursorMonitor on every successful MOVE_CURSOR Intent — a non-throttled
   * sibling to the throttled `cursor-moved` OSEvent. Returns null until the
   * first cursor move has resolved screen dimensions.
   */
  getLastCursorPx(): { x: number; y: number } | null {
    return this.lastCursorPx ? { x: this.lastCursorPx.x, y: this.lastCursorPx.y } : null;
  }

  /**
   * BUG-04 follow-up — sincronizza `lastCursorPx` con la posizione corrente
   * dell'OS senza chiamare SetCursorPos. Usato da AppShell dopo un
   * MOUSE→HAND transition: durante il MOUSE mode l'utente sposta il cursore
   * col mouse fisico e `lastCursorPx` rimane fermo all'ultima posizione
   * hand-driven. Senza questa sync, il primo displacement check post-reclaim
   * vede un delta enorme (vecchio lastSet vs cursore attuale) e re-flippa a
   * MOUSE per falso positivo. Chiama questo metodo dopo il reclaim per
   * resettare la baseline a dove il cursore è ORA.
   */
  noteCursorPos(xPx: number, yPx: number): void {
    this.lastCursorPx = { x: xPx, y: yPx };
  }

  // ---- Event subscription (AREA v2-5) ----------------------------------

  /**
   * Subscribe to OSEvents (cursor-moved + action). Returns an unsubscribe
   * function. Multiple subscribers are supported but the GlobalCursorFeedback
   * window is currently the only one. A throwing listener does NOT block the
   * other listeners — the throw is caught and logged.
   *
   * Privacy: this is the ONLY surface through which OSController exposes
   * cursor activity to the rest of the app. The events carry pixel
   * coordinates and action-kind enums ONLY — never any payload from
   * DICTATE_AUDIO_CHUNK or other Intent paths.
   */
  onAction(cb: (e: OSEvent) => void): () => void {
    this.listeners.push(cb);
    return () => {
      const i = this.listeners.indexOf(cb);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /** Internal: dispatch an OSEvent to all subscribers. Never throws. */
  private emit(e: OSEvent): void {
    if (this.listeners.length === 0) return;
    // Snapshot to defend against listeners that unsubscribe themselves
    // mid-iteration.
    const snapshot = this.listeners.slice();
    for (const cb of snapshot) {
      try {
        cb(e);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown';
        // eslint-disable-next-line no-console
        console.warn(`[OSController] listener throw (${e.kind}): ${msg}`);
      }
    }
  }

  /** Tear down: panic release once, then mark disposed. Idempotent. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.panicReleaseAll();
  }

  // ---- Internal --------------------------------------------------------

  private async getScreenSize(): Promise<{ w: number; h: number }> {
    if (this.screenWidth !== null && this.screenHeight !== null) {
      return { w: this.screenWidth, h: this.screenHeight };
    }
    const w = await screen.width();
    const h = await screen.height();
    this.screenWidth = w;
    this.screenHeight = h;
    return { w, h };
  }
}

function clamp(v: number, lo: number, hi: number): number {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
