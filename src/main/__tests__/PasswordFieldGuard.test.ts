/**
 * PasswordFieldGuard unit tests — TASK #40 sub-gate, PRD §11.12.
 *
 * Uses the `__setBindingsForTest` / `__resetBindingsForTest` hooks to inject
 * fake Win32 bindings without going through koffi. Verifies:
 *   - When bindings are null (koffi failed / non-Windows), returns false.
 *   - When class is "Edit" and ES_PASSWORD style is set, returns true.
 *   - When title contains a password hint, returns true (browser fallback).
 *   - When neither matches, returns false.
 *   - Errors thrown by Win32 calls are caught and treated as "not password".
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  PasswordFieldGuard,
  __setBindingsForTest,
  __resetBindingsForTest,
} from '../safety/PasswordFieldGuard';

interface FakeBindings {
  GetForegroundWindow: () => number;
  GetClassNameW: (hwnd: number, buf: Buffer, max: number) => number;
  GetWindowLongW: (hwnd: number, index: number) => number;
  GetWindowTextW: (hwnd: number, buf: Buffer, max: number) => number;
}

/** Helpers to write a UTF-16LE string into a Buffer the way koffi does. */
function writeWideString(target: Buffer, s: string): number {
  const enc = Buffer.from(s, 'utf16le');
  enc.copy(target, 0);
  return s.length; // returned char count (not bytes), matches GetClassNameW semantics
}

function makeBindings(opts: {
  hwnd?: number;
  className?: string;
  style?: number;
  title?: string;
  throwOnClass?: boolean;
  throwOnText?: boolean;
} = {}): FakeBindings {
  return {
    GetForegroundWindow: () => opts.hwnd ?? 0xdead,
    GetClassNameW: (_hwnd, buf, _max) => {
      if (opts.throwOnClass) throw new Error('GCN failed');
      if (opts.className === undefined) return 0;
      return writeWideString(buf, opts.className);
    },
    GetWindowLongW: (_hwnd, _index) => opts.style ?? 0,
    GetWindowTextW: (_hwnd, buf, _max) => {
      if (opts.throwOnText) throw new Error('GWT failed');
      if (opts.title === undefined) return 0;
      return writeWideString(buf, opts.title);
    },
  };
}

beforeEach(() => {
  __resetBindingsForTest();
});

describe('PasswordFieldGuard', () => {
  it('returns false when koffi bindings are unavailable (null)', () => {
    __setBindingsForTest(null);
    const g = new PasswordFieldGuard();
    expect(g.isPasswordFieldLikelyFocused()).toBe(false);
  });

  it('returns true for Edit class with ES_PASSWORD style', () => {
    __setBindingsForTest(
      makeBindings({ className: 'Edit', style: 0x0020 /* ES_PASSWORD */ }),
    );
    const g = new PasswordFieldGuard();
    expect(g.isPasswordFieldLikelyFocused()).toBe(true);
  });

  it('returns false for Edit class without ES_PASSWORD style', () => {
    __setBindingsForTest(makeBindings({ className: 'Edit', style: 0x0000 }));
    const g = new PasswordFieldGuard();
    expect(g.isPasswordFieldLikelyFocused()).toBe(false);
  });

  it('returns true for non-Edit class with password-hint title', () => {
    __setBindingsForTest(
      makeBindings({ className: 'Chrome_WidgetWin_1', title: 'Sign in to GitHub' }),
    );
    const g = new PasswordFieldGuard();
    expect(g.isPasswordFieldLikelyFocused()).toBe(true);
  });

  it('returns true for Italian password hint "Accedi"', () => {
    __setBindingsForTest(
      makeBindings({ className: 'Chrome_WidgetWin_1', title: 'Accedi a Google' }),
    );
    const g = new PasswordFieldGuard();
    expect(g.isPasswordFieldLikelyFocused()).toBe(true);
  });

  it('returns false for ordinary window title', () => {
    __setBindingsForTest(
      makeBindings({ className: 'Notepad', title: 'Untitled - Notepad' }),
    );
    const g = new PasswordFieldGuard();
    expect(g.isPasswordFieldLikelyFocused()).toBe(false);
  });

  it('returns false when GetForegroundWindow returns 0 (no foreground)', () => {
    __setBindingsForTest(makeBindings({ hwnd: 0 }));
    const g = new PasswordFieldGuard();
    expect(g.isPasswordFieldLikelyFocused()).toBe(false);
  });

  it('falls back to title heuristic if class read throws', () => {
    __setBindingsForTest(
      makeBindings({ throwOnClass: true, title: 'Login' }),
    );
    const g = new PasswordFieldGuard();
    expect(g.isPasswordFieldLikelyFocused()).toBe(true);
  });

  it('returns false if both class and text reads throw', () => {
    __setBindingsForTest(
      makeBindings({ throwOnClass: true, throwOnText: true }),
    );
    const g = new PasswordFieldGuard();
    expect(g.isPasswordFieldLikelyFocused()).toBe(false);
  });
});
