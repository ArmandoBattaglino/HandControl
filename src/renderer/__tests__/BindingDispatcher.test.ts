// HandControl — BindingDispatcher unit tests (TASK #v2.61, AREA v2-7).
//
// Covers:
//  - empty profile / null profile → no actions fired regardless of gestures
//  - rising-edge detection: action fires once per gesture acquisition
//  - cooldown table: fast double-pulse is dropped within cooldownMs
//  - disabled bindings never fire
//  - composite gestures: only fire when BOTH partners visible same frame
//  - Either hand: matches both Left and Right
//  - profile change resets cooldowns and edge state
//  - multiple bindings on same gesture: all fire (independent cooldowns)
//  - default-profile click dedup: pinch_thumb_index R / pinch_thumb_middle R
//    bindings to {kind:'click'} are SKIPPED (handled by IntentEmitter)
//  - non-click bindings on those same pairs DO fire (rebinding works)
//  - privacy: no console.log of action contents (logs only error codes)

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BindingDispatcher } from '../bindings/BindingDispatcher';
import { makeDefaultBindingProfile } from '@shared/bindings';
import type {
  ActionDescriptor,
  BindingProfile,
  GestureBinding,
} from '@shared/bindings';
import type { ClassifiedHand, GestureLabel, Hand } from '@shared/gestures';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function hand(handSide: Hand, label: GestureLabel | string, t = 0): ClassifiedHand {
  return {
    hand: handSide,
    label: label as GestureLabel,
    confidence: 1,
    fingertip: { x: 0.5, y: 0.5 },
    palmCenter: { x: 0.5, y: 0.5 },
    timestamp: t,
  };
}

function makeBinding(over: Partial<GestureBinding> & {
  id: string;
  gesture: string;
  hand: 'L' | 'R' | 'Either';
  action: ActionDescriptor;
}): GestureBinding {
  return {
    enabled: true,
    ...over,
  } as GestureBinding;
}

function makeProfile(bindings: GestureBinding[]): BindingProfile {
  return {
    id: 'p-test',
    name: 'Test',
    createdAt: '2026-05-04T00:00:00.000Z',
    bindings,
  };
}

type ExecFn = (action: ActionDescriptor) => Promise<{ ok: boolean; error?: string }>;
interface StubExec {
  fn: ExecFn & ReturnType<typeof vi.fn>;
  results: Array<{ ok: boolean; error?: string }>;
}
function stubExec(): StubExec {
  const results: Array<{ ok: boolean; error?: string }> = [];
  const fn = vi.fn(async (_action: ActionDescriptor) => {
    results.push({ ok: true });
    return { ok: true } as { ok: boolean; error?: string };
  }) as ExecFn & ReturnType<typeof vi.fn>;
  return { fn, results };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('BindingDispatcher — basic dispatch', () => {
  let exec: StubExec;
  let dispatcher: BindingDispatcher;

  beforeEach(() => {
    exec = stubExec();
    dispatcher = new BindingDispatcher({ executeAction: exec.fn });
  });

  it('null profile → never fires', () => {
    dispatcher.process([hand('Right', 'scissors_close')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 100);
    expect(exec.fn).not.toHaveBeenCalled();
  });

  it('empty profile → never fires', () => {
    dispatcher.setProfile(makeProfile([]));
    dispatcher.process([hand('Right', 'scissors_close')], 0);
    expect(exec.fn).not.toHaveBeenCalled();
  });

  it('single non-click binding fires once on rising edge', async () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'scissors_close',
        hand: 'R',
        action: { kind: 'shortcut', keys: ['Ctrl', 'c'] },
      }),
    ]);
    dispatcher.setProfile(profile);
    // First frame with gesture absent.
    dispatcher.process([hand('Right', 'idle')], 0);
    expect(exec.fn).toHaveBeenCalledTimes(0);
    // Rising edge: idle → scissors_close.
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(1);
    expect(exec.fn).toHaveBeenCalledWith({ kind: 'shortcut', keys: ['Ctrl', 'c'] });
    // Same gesture sustained → no second fire.
    dispatcher.process([hand('Right', 'scissors_close')], 32);
    expect(exec.fn).toHaveBeenCalledTimes(1);
  });

  it('cooldown drops a re-acquired pulse within cooldownMs', () => {
    dispatcher = new BindingDispatcher({ executeAction: exec.fn, cooldownMs: 350 });
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'palm_flick_down',
        hand: 'R',
        action: { kind: 'system', cmd: 'vol_up' },
      }),
    ]);
    dispatcher.setProfile(profile);
    // Rising edge fires.
    dispatcher.process([hand('Right', 'palm_flick_down')], 0);
    expect(exec.fn).toHaveBeenCalledTimes(1);
    // Release.
    dispatcher.process([hand('Right', 'idle')], 50);
    // Re-acquire within cooldown — should NOT fire.
    dispatcher.process([hand('Right', 'palm_flick_down')], 100);
    expect(exec.fn).toHaveBeenCalledTimes(1);
    // After cooldown elapses + re-acquire from idle.
    dispatcher.process([hand('Right', 'idle')], 200);
    dispatcher.process([hand('Right', 'palm_flick_down')], 500);
    expect(exec.fn).toHaveBeenCalledTimes(2);
  });

  it('cooldownMs=0 disables cooldown but rising-edge still required', () => {
    dispatcher = new BindingDispatcher({ executeAction: exec.fn, cooldownMs: 0 });
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'scissors_close',
        hand: 'R',
        action: { kind: 'shortcut', keys: ['Ctrl', 'c'] },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Right', 'scissors_close')], 0);
    dispatcher.process([hand('Right', 'idle')], 5);
    dispatcher.process([hand('Right', 'scissors_close')], 10);
    expect(exec.fn).toHaveBeenCalledTimes(2);
  });

  it('disabled binding never fires', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        enabled: false,
        gesture: 'scissors_close',
        hand: 'R',
        action: { kind: 'shortcut', keys: ['Ctrl', 'c'] },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    expect(exec.fn).not.toHaveBeenCalled();
  });
});

describe('BindingDispatcher — hand selectors', () => {
  let exec: StubExec;
  let dispatcher: BindingDispatcher;

  beforeEach(() => {
    exec = stubExec();
    dispatcher = new BindingDispatcher({ executeAction: exec.fn });
  });

  it('hand=L matches only left hand', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'scissors_close',
        hand: 'L',
        action: { kind: 'system', cmd: 'mute' },
      }),
    ]);
    dispatcher.setProfile(profile);
    // Right-hand scissors does NOT trigger.
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    expect(exec.fn).not.toHaveBeenCalled();
    // Left-hand scissors DOES trigger.
    dispatcher.process([hand('Left', 'idle')], 32);
    dispatcher.process([hand('Left', 'scissors_close')], 48);
    expect(exec.fn).toHaveBeenCalledTimes(1);
  });

  it('hand=Either matches both L and R', () => {
    dispatcher = new BindingDispatcher({ executeAction: exec.fn, cooldownMs: 0 });
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'thumbs_up',
        hand: 'Either',
        action: { kind: 'system', cmd: 'media_play_pause' },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Left', 'idle')], 0);
    dispatcher.process([hand('Left', 'thumbs_up')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(1);
    dispatcher.process([hand('Right', 'idle')], 32);
    dispatcher.process([hand('Right', 'thumbs_up')], 48);
    expect(exec.fn).toHaveBeenCalledTimes(2);
  });
});

describe('BindingDispatcher — composite gestures', () => {
  let exec: StubExec;
  let dispatcher: BindingDispatcher;

  beforeEach(() => {
    exec = stubExec();
    dispatcher = new BindingDispatcher({ executeAction: exec.fn });
  });

  it('composite fires only when BOTH gestures visible same frame', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'pinch_thumb_index',
        hand: 'R',
        composite: { with: 'fist', hand: 'L' },
        action: { kind: 'open_url', url: 'https://example.com' },
      }),
    ]);
    dispatcher.setProfile(profile);
    // Only primary present — no fire.
    dispatcher.process([hand('Right', 'idle'), hand('Left', 'idle')], 0);
    dispatcher.process(
      [hand('Right', 'pinch_thumb_index'), hand('Left', 'idle')],
      16,
    );
    expect(exec.fn).not.toHaveBeenCalled();
    // Only composite partner present — no fire.
    dispatcher.process(
      [hand('Right', 'idle'), hand('Left', 'fist')],
      32,
    );
    expect(exec.fn).not.toHaveBeenCalled();
    // BOTH on same frame — fires.
    dispatcher.process(
      [hand('Right', 'pinch_thumb_index'), hand('Left', 'fist')],
      48,
    );
    expect(exec.fn).toHaveBeenCalledTimes(1);
  });

  it('composite requires DIFFERENT hand for partner (rejects same-hand spec)', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'pinch_thumb_index',
        hand: 'R',
        // Pathological: composite specifies same hand as primary; we reject.
        composite: { with: 'fist', hand: 'R' },
        action: { kind: 'open_url', url: 'https://example.com' },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process(
      [hand('Right', 'pinch_thumb_index'), hand('Left', 'fist')],
      0,
    );
    // Right hand can't be both pinch AND fist — never fires.
    expect(exec.fn).not.toHaveBeenCalled();
  });

  it('composite released → next acquisition re-arms (rising edge per primary)', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'pinch_thumb_index',
        hand: 'R',
        composite: { with: 'fist', hand: 'L' },
        action: { kind: 'open_url', url: 'https://example.com' },
      }),
    ]);
    dispatcher.setProfile(profile);
    // Idle to acquire baseline.
    dispatcher.process([hand('Right', 'idle'), hand('Left', 'idle')], 0);
    dispatcher.process(
      [hand('Right', 'pinch_thumb_index'), hand('Left', 'fist')],
      16,
    );
    expect(exec.fn).toHaveBeenCalledTimes(1);
    // Release primary, hold partner.
    dispatcher.process(
      [hand('Right', 'idle'), hand('Left', 'fist')],
      500,
    );
    // Re-acquire BOTH after cooldown.
    dispatcher.process(
      [hand('Right', 'pinch_thumb_index'), hand('Left', 'fist')],
      900,
    );
    expect(exec.fn).toHaveBeenCalledTimes(2);
  });
});

describe('BindingDispatcher — profile lifecycle', () => {
  let exec: StubExec;
  let dispatcher: BindingDispatcher;

  beforeEach(() => {
    exec = stubExec();
    dispatcher = new BindingDispatcher({ executeAction: exec.fn });
  });

  it('setProfile resets cooldowns and edge state', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'scissors_close',
        hand: 'R',
        action: { kind: 'system', cmd: 'vol_up' },
      }),
    ]);
    dispatcher.setProfile(profile);
    // Fire then immediately swap profile.
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(1);
    // Swap to identical profile — even though gesture is held, we don't
    // re-fire because the rising-edge memory was reset to null and the
    // gesture is still held — but rising edge requires
    // prevLabel !== gesture, and prevLabel is now null. So it WILL fire.
    // This is the documented behavior: setProfile clears state.
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Right', 'scissors_close')], 32);
    expect(exec.fn).toHaveBeenCalledTimes(2);
  });

  it('setProfile(null) disables dispatch', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'scissors_close',
        hand: 'R',
        action: { kind: 'system', cmd: 'vol_up' },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.setProfile(null);
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    expect(exec.fn).not.toHaveBeenCalled();
  });

  it('reset() clears cooldowns but preserves profile', () => {
    dispatcher = new BindingDispatcher({ executeAction: exec.fn, cooldownMs: 1000 });
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'scissors_close',
        hand: 'R',
        action: { kind: 'system', cmd: 'vol_up' },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(1);
    dispatcher.reset();
    expect(dispatcher.getProfile()).toBe(profile);
    // Without reset the next rising edge would still respect cooldown; reset
    // wipes both, so we can fire again immediately.
    dispatcher.process([hand('Right', 'idle')], 20);
    dispatcher.process([hand('Right', 'scissors_close')], 32);
    expect(exec.fn).toHaveBeenCalledTimes(2);
  });
});

describe('BindingDispatcher — multiple bindings on same gesture', () => {
  let exec: StubExec;
  let dispatcher: BindingDispatcher;

  beforeEach(() => {
    exec = stubExec();
    dispatcher = new BindingDispatcher({ executeAction: exec.fn });
  });

  it('fires every matching binding on the same rising edge', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'thumbs_up',
        hand: 'R',
        action: { kind: 'system', cmd: 'vol_up' },
      }),
      makeBinding({
        id: 'b2',
        gesture: 'thumbs_up',
        hand: 'R',
        action: { kind: 'shortcut', keys: ['Ctrl', 'c'] },
      }),
      makeBinding({
        id: 'b3',
        gesture: 'thumbs_up',
        hand: 'Either',
        action: { kind: 'open_url', url: 'https://x.test' },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'thumbs_up')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(3);
  });

  it('cooldowns are independent per binding id', () => {
    dispatcher = new BindingDispatcher({ executeAction: exec.fn, cooldownMs: 1000 });
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'thumbs_up',
        hand: 'R',
        action: { kind: 'system', cmd: 'vol_up' },
      }),
      makeBinding({
        id: 'b2',
        gesture: 'thumbs_up',
        hand: 'R',
        action: { kind: 'shortcut', keys: ['Ctrl', 'c'] },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'thumbs_up')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(2);
    // Re-acquire within cooldown for both bindings — neither should fire.
    dispatcher.process([hand('Right', 'idle')], 50);
    dispatcher.process([hand('Right', 'thumbs_up')], 100);
    expect(exec.fn).toHaveBeenCalledTimes(2);
  });
});

describe('BindingDispatcher — default-profile click dedup', () => {
  let exec: StubExec;
  let dispatcher: BindingDispatcher;

  beforeEach(() => {
    exec = stubExec();
    dispatcher = new BindingDispatcher({ executeAction: exec.fn });
  });

  it('skips {kind:"click"} on pinch_thumb_index R (IntentEmitter handles it)', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b-default-click-left',
        gesture: 'pinch_thumb_index',
        hand: 'R',
        action: { kind: 'click', button: 'LEFT' },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'pinch_thumb_index')], 16);
    expect(exec.fn).not.toHaveBeenCalled();
  });

  it('skips {kind:"click"} on pinch_thumb_middle R (IntentEmitter handles it)', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b-default-click-right',
        gesture: 'pinch_thumb_middle',
        hand: 'R',
        action: { kind: 'click', button: 'RIGHT' },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'pinch_thumb_middle')], 16);
    expect(exec.fn).not.toHaveBeenCalled();
  });

  it('non-click action on pinch_thumb_index R DOES fire (rebinding works)', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b-rebind',
        gesture: 'pinch_thumb_index',
        hand: 'R',
        action: { kind: 'launch_app', path: 'C:\\Windows\\notepad.exe' },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'pinch_thumb_index')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(1);
    expect(exec.fn).toHaveBeenCalledWith({
      kind: 'launch_app',
      path: 'C:\\Windows\\notepad.exe',
    });
  });

  it('click on a NON-deduped gesture (e.g. scissors_close R) DOES fire', () => {
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'scissors_close',
        hand: 'R',
        action: { kind: 'click', button: 'MIDDLE' },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(1);
  });

  it('click on pinch_thumb_index L IS deduped (BUG-04 follow-up: IntentEmitter is the sole click authority)', () => {
    // BUG-04 follow-up: il dispatcher firava un click sul rising-edge
    // (al primo contatto pollice-indice) bypassando il release-fire +
    // debounce di handleLeftClick. Aggiunte le coppie Left a
    // INTENT_EMITTER_CLICK_PAIRS. Ora IntentEmitter è l'autorità unica
    // per i click pinch su entrambe le mani; il dispatcher salta.
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'pinch_thumb_index',
        hand: 'L',
        action: { kind: 'click', button: 'LEFT' },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.process([hand('Left', 'idle')], 0);
    dispatcher.process([hand('Left', 'pinch_thumb_index')], 16);
    // Dispatcher does NOT fire — handled by IntentEmitter.
    expect(exec.fn).not.toHaveBeenCalled();
  });
});

describe('BindingDispatcher — default profile (regression smoke)', () => {
  it('default profile + only swipe-right gesture present → fires Alt+Tab binding', () => {
    const exec = stubExec();
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn });
    dispatcher.setProfile(makeDefaultBindingProfile());
    // The default profile has b-006 = swipe_right L → Alt+Tab. We can't emit
    // a real swipe_right via the classifier, but the dispatcher matches by
    // string label so we feed the synthetic label directly.
    dispatcher.process([hand('Left', 'idle')], 0);
    dispatcher.process([hand('Left', 'swipe_right')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(1);
    expect(exec.fn).toHaveBeenCalledWith({ kind: 'shortcut', keys: ['Alt', 'Tab'] });
  });

  it('default profile + scissors_close R → fires Ctrl+C binding (b-004)', () => {
    const exec = stubExec();
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn });
    dispatcher.setProfile(makeDefaultBindingProfile());
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(1);
    expect(exec.fn).toHaveBeenCalledWith({ kind: 'shortcut', keys: ['Ctrl', 'c'] });
  });

  it('default profile + click pairs → DEDUPED (no fire)', () => {
    const exec = stubExec();
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn });
    dispatcher.setProfile(makeDefaultBindingProfile());
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'pinch_thumb_index')], 16);
    dispatcher.process([hand('Right', 'idle')], 400);
    dispatcher.process([hand('Right', 'pinch_thumb_middle')], 500);
    expect(exec.fn).not.toHaveBeenCalled();
  });

  it('default profile + left fist (b-003 PTT) → fires {kind:"ptt"}', () => {
    const exec = stubExec();
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn });
    dispatcher.setProfile(makeDefaultBindingProfile());
    dispatcher.process([hand('Left', 'idle')], 0);
    dispatcher.process([hand('Left', 'fist')], 16);
    expect(exec.fn).toHaveBeenCalledTimes(1);
    expect(exec.fn).toHaveBeenCalledWith({ kind: 'ptt' });
  });
});

describe('BindingDispatcher — privacy + error logging', () => {
  it('does not log action payload contents on success', () => {
    const exec = stubExec();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn });
    dispatcher.setProfile(
      makeProfile([
        makeBinding({
          id: 'b1',
          gesture: 'scissors_close',
          hand: 'R',
          action: { kind: 'type_text', text: 'super-secret-password-123' },
        }),
      ]),
    );
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    // Assert that no console call carries the secret.
    const allCalls = [
      ...logSpy.mock.calls.flat(),
      ...warnSpy.mock.calls.flat(),
    ];
    for (const c of allCalls) {
      const text = typeof c === 'string' ? c : JSON.stringify(c);
      expect(text).not.toContain('super-secret-password-123');
    }
    logSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('on executeAction error: logs error CODE only, not payload content', async () => {
    const failingExec = vi.fn(async () => ({ ok: false, error: 'click_failed' }));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dispatcher = new BindingDispatcher({ executeAction: failingExec });
    dispatcher.setProfile(
      makeProfile([
        makeBinding({
          id: 'b-err',
          gesture: 'scissors_close',
          hand: 'R',
          action: { kind: 'launch_app', path: 'C:\\super\\secret\\path.exe' },
        }),
      ]),
    );
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    // Yield microtasks so the dispatch promise resolves.
    await new Promise((r) => setTimeout(r, 0));
    expect(failingExec).toHaveBeenCalledTimes(1);
    // The warn line should mention the binding id + kind + error code, but
    // NEVER the path.
    const allWarns = warnSpy.mock.calls.flat().map(String).join('\n');
    expect(allWarns).toContain('b-err');
    expect(allWarns).toContain('launch_app');
    expect(allWarns).toContain('click_failed');
    expect(allWarns).not.toContain('secret');
    expect(allWarns).not.toContain('path.exe');
    warnSpy.mockRestore();
  });

  it('executeAction is the ONLY external call', async () => {
    const exec = stubExec();
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn });
    dispatcher.setProfile(
      makeProfile([
        makeBinding({
          id: 'b1',
          gesture: 'scissors_close',
          hand: 'R',
          action: { kind: 'system', cmd: 'vol_up' },
        }),
      ]),
    );
    dispatcher.process([hand('Right', 'idle')], 0);
    dispatcher.process([hand('Right', 'scissors_close')], 16);
    await new Promise((r) => setTimeout(r, 0));
    expect(exec.fn).toHaveBeenCalledTimes(1);
    // No other external entry points exist on the dispatcher.
  });
});

describe('BindingDispatcher — edge cases', () => {
  it('hand absent in current frame → no fire even if gesture matches a previous frame', () => {
    const exec = stubExec();
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn });
    dispatcher.setProfile(
      makeProfile([
        makeBinding({
          id: 'b1',
          gesture: 'scissors_close',
          hand: 'R',
          action: { kind: 'system', cmd: 'vol_up' },
        }),
      ]),
    );
    dispatcher.process([hand('Right', 'idle')], 0);
    // No hands present → no fire.
    dispatcher.process([], 16);
    expect(exec.fn).not.toHaveBeenCalled();
    // Hand reappears with target gesture → fires (last seen was null).
    dispatcher.process([hand('Right', 'scissors_close')], 32);
    expect(exec.fn).toHaveBeenCalledTimes(1);
  });

  it('no profile attached → process() does not throw', () => {
    const exec = stubExec();
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn });
    expect(() => dispatcher.process([hand('Right', 'scissors_close')], 0)).not.toThrow();
    expect(exec.fn).not.toHaveBeenCalled();
  });

  it('default cooldownMs is 350', () => {
    const exec = stubExec();
    const d = new BindingDispatcher({ executeAction: exec.fn });
    expect(d.__testCooldownMs()).toBe(350);
  });
});

// ---------------------------------------------------------------------------
// BUG-02 / Policy A — ControlSource MOUSE gate (renderer-side defense in depth).
// ---------------------------------------------------------------------------

describe('BindingDispatcher — BUG-02 ControlSource MOUSE gate', () => {
  it('does NOT call executeAction when currentSource = MOUSE', () => {
    const exec = stubExec();
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn, cooldownMs: 0 });
    const profile = makeProfile([
      makeBinding({
        id: 'b1',
        gesture: 'scissors_close',
        hand: 'R',
        action: { kind: 'shortcut', keys: ['Ctrl', 'C'] },
      }),
    ]);
    dispatcher.setProfile(profile);
    dispatcher.setControlSource('MOUSE');
    // First a non-matching frame to seed lastLabel.
    dispatcher.process([hand('Right', 'idle', 0)], 0);
    // Now the rising edge that would fire if we were in HAND.
    dispatcher.process([hand('Right', 'scissors_close', 100)], 100);
    expect(exec.fn).not.toHaveBeenCalled();
  });

  it('returning to HAND re-enables dispatch', () => {
    const exec = stubExec();
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn, cooldownMs: 0 });
    dispatcher.setProfile(
      makeProfile([
        makeBinding({
          id: 'b1',
          gesture: 'scissors_close',
          hand: 'R',
          action: { kind: 'shortcut', keys: ['Ctrl', 'C'] },
        }),
      ]),
    );
    dispatcher.setControlSource('MOUSE');
    dispatcher.process([hand('Right', 'idle', 0)], 0);
    dispatcher.process([hand('Right', 'scissors_close', 100)], 100);
    expect(exec.fn).not.toHaveBeenCalled();
    // Reclaim — back to HAND, drop the held label so next frame is a rising edge.
    dispatcher.setControlSource('HAND');
    dispatcher.process([hand('Right', 'idle', 200)], 200);
    dispatcher.process([hand('Right', 'scissors_close', 300)], 300);
    expect(exec.fn).toHaveBeenCalledTimes(1);
  });

  it('default currentSource is HAND (no setControlSource call needed for legacy tests)', () => {
    const exec = stubExec();
    const dispatcher = new BindingDispatcher({ executeAction: exec.fn, cooldownMs: 0 });
    dispatcher.setProfile(
      makeProfile([
        makeBinding({
          id: 'b1',
          gesture: 'scissors_close',
          hand: 'R',
          action: { kind: 'shortcut', keys: ['Ctrl', 'C'] },
        }),
      ]),
    );
    dispatcher.process([hand('Right', 'idle', 0)], 0);
    dispatcher.process([hand('Right', 'scissors_close', 100)], 100);
    expect(exec.fn).toHaveBeenCalledTimes(1);
  });
});
