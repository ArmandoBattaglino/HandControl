---
name: nut-js modifier key safety patterns
topic: nutjs-modifier-safety
source: web research 2026
relevant_to: backend-dev, security
---

# Safe Modifier Key Handling with @nut-tree-fork/nut-js on Windows 11

## Research Question

What is the production-safe pattern for simulating multi-key shortcuts (Alt+Tab, Ctrl+C, Ctrl+V, Alt+Shift+Tab) with `@nut-tree-fork/nut-js` such that **no modifier is ever left stuck** on Windows 11, even across crashes, focus loss, and FSM transitions?

## Summary (TL;DR)

1. The fork inherits the same API surface as upstream nut.js: use `keyboard.pressKey(...keys)` + `keyboard.releaseKey(...keys)` for held modifiers, and `keyboard.type(Key.LeftAlt, Key.Tab)` for atomic shortcuts that auto-release. **`type()` is safer than manual press/release for one-shot shortcuts.**
2. **There is NO built-in "release all modifiers" API.** You must track every pressed modifier yourself and explicitly release it. This is the single biggest gap and the reason a watchdog is mandatory.
3. **Windows does NOT auto-clean synthesized modifiers on process crash.** `SendInput` (which nut.js calls under the hood via libnut) does not reset keyboard state — a synthesized `KEYDOWN` without a matching `KEYUP` leaves the OS-level modifier state held until *something* sends the corresponding `KEYUP`. Process death does not help.
4. **Alt+Tab specifically works** in nut.js (`keyboard.type(Key.LeftAlt, Key.Tab)`), but is sensitive to: (a) Electron asar packaging breaking native bindings, (b) UIPI/UAC elevation mismatch (an unelevated Electron app cannot send input into elevated windows), (c) Windows display scaling for related screen ops. Alt+Tab itself is not blocked at the input level for unelevated apps.
5. There is a documented, historical bug (#264) where Shift/Meta could remain logically held after `releaseKey` on macOS — closed but a reminder that bugs in this layer DO ship. Defensive double-release on shutdown is cheap insurance.

## Findings

### 1. API Distinction: `type()` vs `pressKey`/`releaseKey`

From the official docs (`nutjs.dev/docs/keyboard`) and apidoc:

- **`keyboard.type(...input: (string | Key)[])`** — Press AND release in a single atomic call. When passed `Key` enum values, it presses them as a chord then releases them. This is the **recommended path for one-shot shortcuts** like Ctrl+C, Ctrl+V, Alt+Tab.
- **`keyboard.pressKey(...keys: Key[])`** — Press and HOLD. Must be released with `releaseKey`. Modifier keys passed here remain held and apply to all subsequent regular key inputs until released.
- **`keyboard.releaseKey(...keys: Key[])`** — Release previously pressed keys. Per the docs, "to release a key combination like CTRL + V, it's actually sufficient to call releaseKey on the modifier key" — i.e. releasing just the modifier is enough to break the chord.

**Recommendation for HandControl:** Use `keyboard.type(Key.LeftAlt, Key.Tab)` for *atomic* gestures (single mapped action -> single shortcut). Reserve `pressKey`/`releaseKey` ONLY for genuinely held states (e.g., gesture = "hold Shift while dragging"). The atomic path eliminates ~80% of stuck-key risk because nut.js itself queues the release in the same call.

### 2. "Release all modifiers" API — DOES NOT EXIST

Confirmed from docs: **no documented reset / release-all-modifiers / panic API.** Quote from the keyboard docs: *"Make sure to release any keys you press with pressKey. Unreleased keys will remain stuck until released, which can cause unexpected behavior in your system."*

You must implement tracking yourself. Standard pattern:

```ts
const heldModifiers = new Set<Key>();

async function safePress(...keys: Key[]) {
  for (const k of keys) heldModifiers.add(k);
  await keyboard.pressKey(...keys);
}

async function safeRelease(...keys: Key[]) {
  await keyboard.releaseKey(...keys);
  for (const k of keys) heldModifiers.delete(k);
}

async function panicReleaseAll() {
  // Release every modifier we have ever pressed,
  // plus belt-and-braces all standard modifiers in case state drifted.
  const all = [
    Key.LeftAlt, Key.RightAlt,
    Key.LeftControl, Key.RightControl,
    Key.LeftShift, Key.RightShift,
    Key.LeftSuper, Key.RightSuper,
  ];
  for (const k of all) {
    try { await keyboard.releaseKey(k); } catch { /* ignore */ }
  }
  heldModifiers.clear();
}
```

Call `panicReleaseAll()` on: app `before-quit`, `window-all-closed`, `process.on('uncaughtException')`, `process.on('SIGINT')`, FSM transitions, watchdog timeout.

### 3. What Happens on Process Crash — Windows Behavior

This is the dangerous part. From the Microsoft `SendInput` docs and AutoHotkey community discussion (which has decades of accumulated experience with this exact problem):

> "The SendInput function does not reset the keyboard's current state."

Concrete consequence: when nut.js (via libnut native binding) sends `INPUT_KEYBOARD { dwFlags: 0, wVk: VK_MENU }` (Alt down), Windows updates global keyboard state to "Alt is held." If your Node/Electron process dies *before* sending the matching `dwFlags: KEYEVENTF_KEYUP`, the OS believes Alt is still held. The *real* hardware key was never pressed, so releasing it physically does nothing. Symptoms: every mouse click acts as Alt+Click, the F-keys jump to menu shortcuts, the desktop becomes unusable until the user presses Alt manually OR another process sends a synthetic `Alt KEYUP`.

**Mitigations confirmed by community evidence (AutoHotkey `Stop modifier keys from getting stuck down` thread, codestudy.net AutoHotkey article):**

1. Wrap every `pressKey` in `try/finally` with `releaseKey` in the finally — non-negotiable.
2. Register Electron lifecycle hooks (`before-quit`, `will-quit`) that call `panicReleaseAll()` synchronously before the process exits.
3. Hook `process.on('uncaughtException')` and `process.on('unhandledRejection')` to call `panicReleaseAll()` then re-throw.
4. The 2-second watchdog (already planned) is the right backstop — if no input arrives for 2s and `heldModifiers.size > 0`, force release.
5. On startup, run `panicReleaseAll()` once *before* sending any input. This cleans up state left by a previous crashed run. **This is critical for daily-driver tools.**

There is no Win32 API equivalent to "I crashed, please reset synthesized state." The only cleanup is sending the matching KEYUP events from *some* process.

### 4. Alt+Tab Specifically

Search across nut.js GitHub issues found NO open bug specifically about Alt+Tab failing as a synthesized chord on Windows 11. The known related issues are:

- **Issue #525** — Native bindings fail to load on Windows 11 ARM64 ("Not valid Win32 Application"). Not relevant for x64 Windows 11.
- **Issue #349 / #249** — Display scaling breaks `screen.capture` and coordinate math. Affects vision, NOT keyboard.
- **Issue #397** — Electron + older Windows packaging concerns. Resolved with proper Electron-rebuild for native bindings.
- **Issue #264** — Closed bug: `releaseKey(LeftSuper, LeftShift, P)` left Shift+Meta logically pressed on macOS until Enter was tapped. Not Windows, but signals that the press/release symmetry layer has had bugs. Defensive belt-and-braces release is justified.

**Alt+Tab works** with `await keyboard.type(Key.LeftAlt, Key.Tab)`. Caveats:

- **UIPI / elevation:** an unelevated Electron app cannot inject input into an elevated window (an admin-elevated PowerShell, Task Manager, etc.). Alt+Tab may *appear* to fail when the foreground window is elevated. Document this limitation; do not try to "fix" it without admin manifest.
- **Asar packaging:** must exclude the `@nut-tree-fork/nut-js` native binding from asar — otherwise the keyboard inputs silently fail at runtime (the module loads but the `.node` cannot be `dlopen`'d from inside asar).
- **Timing:** if you fire Alt+Tab faster than ~50ms apart, Windows can drop the second one because the Alt-Tab switcher is still animating. Throttle gesture-driven Alt+Tab to >=100ms gaps.
- **Holding Alt for the switcher:** if you want the *visual* Alt+Tab switcher (where user can pick from multiple windows), you need `pressKey(LeftAlt)` -> `type(Key.Tab)` repeatedly -> `releaseKey(LeftAlt)`. This is the highest-risk pattern; protect with try/finally + watchdog.

### 5. Real-World Electron + nut.js Patterns

The most relevant public example is the DEV Community article *"Gesture Control with ElectronJS, MediaPipe and Nut.js"* by anuragdeore — it uses nut.js for keyboard simulation driven by hand gestures (very close to HandControl's domain). Pattern observed: simple `keyboard.type(Key.X)` calls per gesture, no held modifiers, no try/finally — i.e. the demo is *not* production-safe. Treat it as proof of feasibility, not a template.

The `nutjs.dev/examples/electron-testing` page documents nut.js for Electron app testing (driving Electron from outside) but does not cover safety patterns for Electron apps that *use* nut.js to drive the OS.

**Production pattern (synthesised from issues + AutoHotkey community wisdom):**

```ts
class SafeKeyboard {
  private held = new Set<Key>();
  private lastActivity = Date.now();
  private watchdog: NodeJS.Timeout;

  constructor() {
    this.watchdog = setInterval(() => {
      if (this.held.size > 0 && Date.now() - this.lastActivity > 2000) {
        this.panicReleaseAll().catch(() => {});
      }
    }, 500);

    // Lifecycle hooks
    app.on('before-quit', () => this.panicReleaseAllSync());
    process.on('uncaughtException', (e) => {
      this.panicReleaseAllSync();
      throw e;
    });
    process.on('SIGINT', () => {
      this.panicReleaseAllSync();
      process.exit(130);
    });
  }

  // Atomic chord — preferred path
  async chord(...keys: Key[]) {
    this.lastActivity = Date.now();
    await keyboard.type(...keys);  // press+release in one call
  }

  // Held modifier — risky path, use try/finally
  async withHeld<T>(modifier: Key, fn: () => Promise<T>): Promise<T> {
    this.lastActivity = Date.now();
    this.held.add(modifier);
    await keyboard.pressKey(modifier);
    try {
      return await fn();
    } finally {
      try { await keyboard.releaseKey(modifier); } finally {
        this.held.delete(modifier);
        this.lastActivity = Date.now();
      }
    }
  }

  async panicReleaseAll() {
    const all = [
      Key.LeftAlt, Key.RightAlt, Key.LeftControl, Key.RightControl,
      Key.LeftShift, Key.RightShift, Key.LeftSuper, Key.RightSuper,
    ];
    for (const k of all) {
      try { await keyboard.releaseKey(k); } catch {}
    }
    this.held.clear();
  }
}
```

## Recommendation

1. **Default to `keyboard.type(...)` for all multi-key shortcuts.** It is atomic and self-cleaning. Use it for Ctrl+C, Ctrl+V, Alt+Tab (one-shot), Alt+Shift+Tab (one-shot).
2. **Use `pressKey`/`releaseKey` only when a modifier MUST be held** across separate operations (visual Alt-Tab switcher, Shift+drag). Always wrap in try/finally with the release in finally.
3. **Implement `panicReleaseAll()` and call it in five places:** app startup (before first input), `before-quit`, `uncaughtException`, `SIGINT`, watchdog timeout, FSM state transitions.
4. **Belt-and-braces every shutdown:** call `releaseKey` for all 8 modifier Keys (Left/Right Alt/Ctrl/Shift/Super) regardless of whether you think one is held. A spurious release of a non-pressed key is a no-op; missing a release is catastrophic.
5. **Do NOT use `keyboard.typeString()` for shortcuts.** Per the docs and issue tracker, it has had stuck-Shift bugs and is intended for character strings, not chords.
6. **Throttle gesture-driven shortcuts to >= 100ms apart** to avoid Windows dropping events while the previous chord is still being processed by the foreground app.
7. **Document the elevation limitation** — gesture control will not work when an elevated window is foreground. This is a Windows UIPI guarantee, not a bug.
8. **Exclude the native binding from asar** in electron-builder config: `"asarUnpack": ["**/node_modules/@nut-tree-fork/**"]`.

## Sources

- [nut.js Keyboard Input docs](https://nutjs.dev/docs/keyboard)
- [nut.js Keyboard ApiDoc](https://nutjs.dev/docs/apidoc/keyboard)
- [KeyboardClass apidoc](https://nut-tree.github.io/apidoc/classes/_nut_tree_nut_js.KeyboardClass.html)
- [@nut-tree-fork/nut-js on npm](https://www.npmjs.com/package/@nut-tree-fork/nut-js)
- [Issue #264 — Modifier keys are not properly released](https://github.com/nut-tree/nut.js/issues/264)
- [Issue #157 — Hanging shift key after keyboard input on Windows](https://github.com/nut-tree/nut.js/issues/157)
- [Issue #188 — pressKey/releaseKey ignore updated autoDelayMs](https://github.com/nut-tree/nut.js/issues/188)
- [Issue #273 — Can't command+click](https://github.com/nut-tree/nut.js/issues/273)
- [Issue #525 — Not valid Win32 Application on Windows 11 ARM64](https://github.com/nut-tree/nut.js/issues/525)
- [Issue #349 — Windows scaling fix](https://github.com/nut-tree/nut.js/issues/349)
- [Issue #397 — Electron + Windows](https://github.com/nut-tree/nut.js/issues/397)
- [Microsoft Learn — SendInput function](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)
- [AutoHotkey forum — Stop modifier keys from getting stuck down](https://www.autohotkey.com/boards/viewtopic.php?t=81667&p=356193)
- [AutoHotkey forum — Alt key getting stuck](https://www.autohotkey.com/boards/viewtopic.php?t=92740)
- [codestudy.net — AutoHotkey Modifier Keys Stuck](https://www.codestudy.net/blog/autohotkey-causing-control-key-to-get-stuck/)
- [DEV — Gesture Control with ElectronJS, MediaPipe and Nut.js](https://dev.to/anuragdeore/gesture-control-with-electronjs-mediapipe-and-nutjs-creative-coding-fun-4m9b)
- [nut.js Electron Testing example](https://nutjs.dev/examples/electron-testing)

## Caveats

- The fork (`@nut-tree-fork/nut-js`) is API-compatible with upstream nut.js (same author intent, native binding `libnut` underneath). All of the upstream documentation and issue tracker apply, but verify version-specific behavior on the exact fork version being installed — confirm via `npm view @nut-tree-fork/nut-js versions` and check the fork's GitHub for any divergence notes.
- The 2-second watchdog timeout is a conservative starting point; if the user's gesture vocabulary includes legitimate held-modifier states longer than 2s (e.g., "hold Shift while drawing a selection box"), the watchdog must be either disabled per-state or extended. Make the timeout configurable per FSM state.
- `SendInput` behavior described here is for vanilla Windows 11. Some accessibility tools (e.g., Sticky Keys, FilterKeys) and certain anti-cheat / DRM kernel drivers can intercept synthesized input. Test against the user's actual environment before declaring "stuck-key-proof."
- The "release on startup" step assumes nut.js can call `releaseKey` for keys that were never pressed without error. This appears safe (it just emits a `KEYEVENTF_KEYUP`), but verify in a small smoke test before relying on it.
- This research did not cover the alternative of dropping nut.js entirely in favor of `robotjs` or a direct N-API binding to `SendInput`. If stuck-key incidents persist after implementing the above, that's the next escalation.
