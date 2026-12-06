import { describe, expect, it } from 'vitest';
import {
  PANEL_WIDTH,
  forwardAction,
  lockOf,
  offsetOf,
  panelWidth,
  releaseOf,
  zoneOf,
  type SwipeCaps,
} from './swipe.ts';

const all: SwipeCaps = { forward: true, noShow: true, more: true };
const W = 350;

describe('lockOf', () => {
  it('waits 10px, then sideways or vertical wins', () => {
    expect(lockOf(6, 3)).toBeNull();
    expect(lockOf(12, 4)).toBe('x');
    expect(lockOf(-12, 4)).toBe('x');
    expect(lockOf(5, 14)).toBe('y');
  });
});

describe('forwardAction', () => {
  it('takes the first of call, start, complete, check in that the row allows', () => {
    expect(forwardAction(['no_show', 'call', 'remove'])).toBe('call');
    expect(forwardAction(['recall', 'start', 'no_show'])).toBe('start');
    expect(forwardAction(['complete', 'requeue'])).toBe('complete');
    expect(forwardAction(['check_in', 'remove'])).toBe('check_in');
    expect(forwardAction(['reinstate', 'remove'])).toBeNull();
  });
});

describe('offsetOf', () => {
  it('follows the finger both ways when the row allows it', () => {
    expect(offsetOf(0, 120, all)).toBe(120);
    expect(offsetOf(0, -120, all)).toBe(-120);
  });
  it('does not move right without a forward action, nor left with no buttons', () => {
    expect(offsetOf(0, 120, { ...all, forward: false })).toBe(0);
    expect(offsetOf(0, -120, { forward: true, noShow: false, more: false })).toBe(0);
  });
  it('starts from the open position', () => {
    expect(offsetOf(-168, 40, all)).toBe(-128);
  });
});

describe('releaseOf', () => {
  it('moves the guest forward past 40% of the row, else springs back', () => {
    expect(releaseOf(0.41 * W, W, all)).toBe('forward');
    expect(releaseOf(0.39 * W, W, all)).toBe('close');
  });
  it('rests open past one button, marks a no-show past 60%', () => {
    expect(releaseOf(-40, W, all)).toBe('close');
    expect(releaseOf(-PANEL_WIDTH, W, all)).toBe('open');
    expect(releaseOf(-0.59 * W, W, all)).toBe('open');
    expect(releaseOf(-0.61 * W, W, all)).toBe('no_show');
  });
  it('never marks a no-show the row does not allow; More alone still opens', () => {
    const moreOnly = { ...all, noShow: false };
    expect(releaseOf(-0.9 * W, W, moreOnly)).toBe('open');
    expect(panelWidth(moreOnly)).toBe(PANEL_WIDTH);
    expect(panelWidth(all)).toBe(2 * PANEL_WIDTH);
  });
  it('names the zone where the vibration tick fires', () => {
    expect(zoneOf(0.5 * W, W, all)).toBe('forward');
    expect(zoneOf(-0.7 * W, W, all)).toBe('no_show');
    expect(zoneOf(-100, W, all)).toBeNull();
  });
});
