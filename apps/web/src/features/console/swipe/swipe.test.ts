import { describe, expect, it } from 'vitest';
import { swipeOf } from './swipe.ts';

describe('swipeOf', () => {
  it('reads a long sideways drag as a swipe', () => {
    expect(swipeOf(120, 10)).toBe('right');
    expect(swipeOf(-120, -10)).toBe('left');
  });
  it('ignores short drags and scrolls', () => {
    expect(swipeOf(40, 0)).toBeNull();
    expect(swipeOf(100, 90)).toBeNull();
    expect(swipeOf(0, 200)).toBeNull();
  });
});
