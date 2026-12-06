import { describe, expect, it } from 'vitest';
import {
  IDLE,
  REFRESH_AT,
  SEARCH_AT,
  phaseOf,
  pullStep,
  releaseOf,
  resist,
  type PullEvent,
  type PullState,
} from './pull.ts';

const run = (events: PullEvent[], from: PullState = IDLE) => events.reduce(pullStep, from);
const start = (atTop = true): PullEvent => ({ type: 'start', x: 100, y: 200, atTop });
const to = (x: number, y: number): PullEvent => ({ type: 'move', x, y });

describe('resist', () => {
  it('is zero for upward travel and grows with downward travel', () => {
    expect(resist(-20)).toBe(0);
    expect(resist(0)).toBe(0);
    expect(resist(50)).toBeLessThan(resist(100));
  });
  it('gets heavier past the refresh point and never passes the cap', () => {
    const before = resist(180) - resist(170);
    const after = resist(400) - resist(390);
    expect(after).toBeLessThan(before);
    expect(resist(5000)).toBe(160);
  });
});

describe('phaseOf', () => {
  it('maps distance to the release outcome', () => {
    expect(phaseOf(SEARCH_AT - 1)).toBe('none');
    expect(phaseOf(SEARCH_AT)).toBe('search');
    expect(phaseOf(REFRESH_AT - 1)).toBe('search');
    expect(phaseOf(REFRESH_AT)).toBe('refresh');
  });
});

describe('pullStep', () => {
  it('ignores a gesture that starts below the top of the page', () => {
    const s = run([start(false), to(100, 400)]);
    expect(s.kind).toBe('ignored');
    expect(releaseOf(s)).toBe('none');
  });

  it('waits for 10px of travel before choosing a direction', () => {
    expect(run([start(), to(104, 206)]).kind).toBe('tracking');
  });

  it('follows a downward drag', () => {
    const s = run([start(), to(102, 230), to(103, 300)]);
    expect(s).toEqual({ kind: 'pulling', y: 200, distance: resist(100) });
  });

  it('ignores a sideways drag even if it later goes down (a row swipe)', () => {
    const s = run([start(), to(130, 205), to(130, 500)]);
    expect(s.kind).toBe('ignored');
  });

  it('ignores an upward drag (ordinary scrolling)', () => {
    expect(run([start(), to(100, 150), to(100, 400)]).kind).toBe('ignored');
  });

  it('drops back to zero when the finger returns above the start', () => {
    const s = run([start(), to(100, 300), to(100, 150)]);
    expect(s).toEqual({ kind: 'pulling', y: 200, distance: 0 });
    expect(releaseOf(s)).toBe('none');
  });

  it('reveals search on a medium pull and refreshes on a long one', () => {
    const travelFor = (d: number) => d / 0.6;
    expect(releaseOf(run([start(), to(100, 200 + travelFor(SEARCH_AT) + 1)]))).toBe('search');
    expect(releaseOf(run([start(), to(100, 200 + travelFor(REFRESH_AT) + 1)]))).toBe('refresh');
  });

  it('resets on end and cancel', () => {
    expect(pullStep(run([start(), to(100, 400)]), { type: 'end' })).toBe(IDLE);
    expect(pullStep(run([start(), to(100, 400)]), { type: 'cancel' })).toBe(IDLE);
  });
});
