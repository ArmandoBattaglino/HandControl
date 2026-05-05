// HandControl — fsm.ts pure-helper tests (Blocco 1).
//
// Currently covers only `computeIndicatorState` — a pure precedence function
// derived from the (FsmState, ControlSource) tuple. The FSM transition map and
// hold-threshold constants are exercised through FSMReducer.test.ts (main
// authoritative FSM) and IntentEmitter.test.ts (renderer advisory FSM); we
// don't duplicate that coverage here.

import { describe, it, expect } from 'vitest';
import {
  CONTROL_SOURCES,
  computeIndicatorState,
  type ControlSource,
  type FsmState,
} from '../fsm';

describe('CONTROL_SOURCES', () => {
  it('exposes the canonical HAND/MOUSE pair as a const tuple', () => {
    expect(CONTROL_SOURCES).toEqual(['HAND', 'MOUSE']);
  });
});

describe('computeIndicatorState — precedence', () => {
  it('PAUSED dominates over any source (HAND)', () => {
    expect(computeIndicatorState('PAUSED', 'HAND')).toBe('Paused');
  });

  it('PAUSED dominates over any source (MOUSE)', () => {
    expect(computeIndicatorState('PAUSED', 'MOUSE')).toBe('Paused');
  });

  it('DICTATING dominates over any source (HAND)', () => {
    expect(computeIndicatorState('DICTATING', 'HAND')).toBe('Dictating');
  });

  it('DICTATING dominates over any source (MOUSE)', () => {
    expect(computeIndicatorState('DICTATING', 'MOUSE')).toBe('Dictating');
  });

  it('CURSOR + MOUSE → Mouse Control', () => {
    expect(computeIndicatorState('CURSOR', 'MOUSE')).toBe('Mouse Control');
  });

  it('CURSOR + HAND → Hand Control', () => {
    expect(computeIndicatorState('CURSOR', 'HAND')).toBe('Hand Control');
  });

  it('IDLE + HAND → Hand Control (default fallthrough)', () => {
    expect(computeIndicatorState('IDLE', 'HAND')).toBe('Hand Control');
  });

  it('IDLE + MOUSE → Mouse Control', () => {
    expect(computeIndicatorState('IDLE', 'MOUSE')).toBe('Mouse Control');
  });

  it('CLICKING + HAND → Hand Control', () => {
    expect(computeIndicatorState('CLICKING', 'HAND')).toBe('Hand Control');
  });

  it('DRAGGING + MOUSE → Mouse Control (cursor-driving FSM states fall through to source)', () => {
    expect(computeIndicatorState('DRAGGING', 'MOUSE')).toBe('Mouse Control');
  });

  it('exhaustively covers every (FsmState × ControlSource) combination', () => {
    const fsmStates: FsmState[] = [
      'IDLE',
      'CURSOR',
      'CLICKING',
      'DRAGGING',
      'DICTATING',
      'PAUSED',
    ];
    const sources: ControlSource[] = ['HAND', 'MOUSE'];
    const valid = new Set(['Hand Control', 'Mouse Control', 'Paused', 'Dictating']);
    for (const f of fsmStates) {
      for (const s of sources) {
        const out = computeIndicatorState(f, s);
        expect(valid.has(out)).toBe(true);
      }
    }
  });
});
