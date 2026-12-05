import { describe, expect, it } from 'vitest';
import { isOlder } from './minVersion.ts';

describe('isOlder', () => {
  it('compares each part as a number', () => {
    expect(isOlder('1.2', '1.10')).toBe(true);
    expect(isOlder('1.10', '1.2')).toBe(false);
    expect(isOlder('1.0', '1.0.0')).toBe(false);
    expect(isOlder('1.0.1', '1.1')).toBe(true);
  });
  it('never blocks on a value it cannot read', () => {
    expect(isOlder('dev', '1.0')).toBe(false);
    expect(isOlder('1.0', '')).toBe(false);
  });
});
