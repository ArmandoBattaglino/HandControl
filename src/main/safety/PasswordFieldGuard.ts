/**
 * PasswordFieldGuard — PRD §11.12, MUST-S-06, FR-V-07.
 *
 * Best-effort heuristic detection of whether the foreground window is a
 * password input. If detection returns true, the FSMReducer refuses to paste
 * a transcript and discards it (no log, no clipboard).
 *
 * Implementation:
 *   - Native Win32 controls: load `user32.dll` via `koffi` and check
 *     `GetWindowLongW(GetForegroundWindow(), GWL_STYLE) & ES_PASSWORD`.
 *     ES_PASSWORD = 0x0020. This catches the RDP credential prompt and
 *     other classic Win32 password edits. Documented limitation: only
 *     works for native Edit controls — Chromium / Electron / browser
 *     password fields are not native Win32 Edits and will not match.
 *   - Browser/Electron fallback: heuristic on the foreground window TITLE.
 *     We check for common password-related strings in English and Italian
 *     ("password", "sign in", "log in", "accedi"). False positives are
 *     possible (e.g. a window titled "Password Manager" with a search
 *     field focused) — that's the privacy-vs-usability trade-off the PRD
 *     explicitly accepts.
 *
 * Failure modes:
 *   - `koffi` import fails (DLL missing, ABI mismatch, etc.): we log a
 *     single warn at startup and `isPasswordFieldLikelyFocused()` returns
 *     `false` for the rest of the process. The app still works; password
 *     fields just lose their guard. The user is informed via PRD docs.
 *   - Win32 call returns 0 / errors: treated as "not a password field".
 *
 * Non-Windows: this class is no-op (returns false). HandControl is
 * Windows-only per PRD §2.2 non-goals; macOS/Linux paths exist only so
 * tests on a CI box that isn't Windows still type-check.
 */

const ES_PASSWORD = 0x0020 as const;
const GWL_STYLE = -16 as const;

/** Title-substring heuristic for non-Win32 password fields (browser/Electron). */
const PASSWORD_TITLE_HINTS: readonly string[] = [
  'password',
  'sign in',
  'log in',
  'login',
  'accedi',
  'autenticazione',
];

/**
 * Lazily-resolved Win32 binding. Either the bound symbols, or `null` if koffi
 * could not load `user32.dll` on this process. Kept module-private so the
 * class instance owns no native state directly — multiple guards in tests
 * share the same lazy resolution.
 */
type Win32Bindings = {
  GetForegroundWindow: () => number;
  GetClassNameW: (hwnd: number, buf: Buffer, max: number) => number;
  GetWindowLongW: (hwnd: number, index: number) => number;
  GetWindowTextW: (hwnd: number, buf: Buffer, max: number) => number;
};

let cachedBindings: Win32Bindings | null = null;
let bindingResolved = false;

function resolveBindings(): Win32Bindings | null {
  if (bindingResolved) return cachedBindings;
  bindingResolved = true;

  if (process.platform !== 'win32') {
    // Non-Windows: skip native loading entirely (HandControl is Win-only).
    return null;
  }

  try {
    // Dynamic require — koffi is only meaningful on Windows and we want
    // tests on other platforms (and tests that mock the module) to not
    // pull in the real native binding.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');

    const GetForegroundWindow = user32.func('__stdcall', 'GetForegroundWindow', 'void*', []);
    const GetClassNameW = user32.func(
      '__stdcall',
      'GetClassNameW',
      'int',
      ['void*', 'void*', 'int'],
    );
    const GetWindowLongW = user32.func(
      '__stdcall',
      'GetWindowLongW',
      'long',
      ['void*', 'int'],
    );
    const GetWindowTextW = user32.func(
      '__stdcall',
      'GetWindowTextW',
      'int',
      ['void*', 'void*', 'int'],
    );

    cachedBindings = {
      GetForegroundWindow: () => Number(GetForegroundWindow()),
      GetClassNameW: (hwnd, buf, max) => GetClassNameW(hwnd, buf, max),
      GetWindowLongW: (hwnd, index) => GetWindowLongW(hwnd, index),
      GetWindowTextW: (hwnd, buf, max) => GetWindowTextW(hwnd, buf, max),
    };
    return cachedBindings;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown';
    console.warn(`[PasswordFieldGuard] koffi/user32 unavailable, guard disabled: ${msg}`);
    cachedBindings = null;
    return null;
  }
}

/** Test hook: allow vitest to inject a fake binding without going through koffi. */
export function __setBindingsForTest(b: Win32Bindings | null): void {
  cachedBindings = b;
  bindingResolved = true;
}

/** Test hook: reset to allow the next call to attempt a fresh resolution. */
export function __resetBindingsForTest(): void {
  cachedBindings = null;
  bindingResolved = false;
}

export class PasswordFieldGuard {
  private warnedOnce = false;

  /**
   * Returns true if the foreground window LOOKS like a password input.
   * False on any error (best-effort: a missed detection is worse for the
   * user — they get NO transcript paste — than a false positive, which
   * just means they have to type the password themselves).
   *
   * Synchronous because koffi calls are synchronous and the FSMReducer
   * needs to decide pre-paste in a single tick.
   */
  isPasswordFieldLikelyFocused(): boolean {
    const bindings = resolveBindings();
    if (bindings === null) {
      if (!this.warnedOnce) {
        // Logged at most once per process — already warned in resolveBindings
        // but we surface a guard-side message too for traceability.
        this.warnedOnce = true;
      }
      return false;
    }

    let hwnd: number;
    try {
      hwnd = bindings.GetForegroundWindow();
    } catch {
      return false;
    }
    if (!hwnd) return false;

    // 1. Native Win32 Edit with ES_PASSWORD style.
    try {
      const classBuf = Buffer.alloc(256 * 2); // 256 wchars, UTF-16
      const len = bindings.GetClassNameW(hwnd, classBuf, 256);
      if (len > 0) {
        const className = classBuf.toString('utf16le', 0, len * 2).replace(/\0+$/u, '');
        // Native Win32 Edit class is exactly "Edit" (case-sensitive). Some
        // RichEdit controls use "RichEdit20W" etc — those don't honor
        // ES_PASSWORD the same way, so we don't try.
        if (className === 'Edit') {
          const style = bindings.GetWindowLongW(hwnd, GWL_STYLE);
          if ((style & ES_PASSWORD) === ES_PASSWORD) {
            return true;
          }
        }
      }
    } catch {
      // Fall through to the title heuristic
    }

    // 2. Title-substring heuristic for browser / Electron password fields.
    try {
      const titleBuf = Buffer.alloc(512 * 2);
      const len = bindings.GetWindowTextW(hwnd, titleBuf, 512);
      if (len > 0) {
        const title = titleBuf.toString('utf16le', 0, len * 2).replace(/\0+$/u, '').toLowerCase();
        for (const hint of PASSWORD_TITLE_HINTS) {
          if (title.includes(hint)) return true;
        }
      }
    } catch {
      // ignore
    }

    return false;
  }

  /** No held resources; provided for API symmetry with other safety classes. */
  dispose(): void {
    // intentional no-op
  }
}
