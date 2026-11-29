import { describe, expect, it } from 'vitest';
import {
  allNamed,
  defaultProviders,
  fitToLimit,
  MAX_PROVIDERS,
  maxPeople,
  poolFits,
  resize,
} from './ProviderFields.tsx';

describe('provider setup', () => {
  it('starts with one unnamed line, whatever count the template suggests, and its pool choice', () => {
    expect(defaultProviders({ noun: 'barber', defaultCount: 3, pool: true })).toEqual({
      names: [''],
      pool: true,
    });
  });

  it('keeps typed names when the count changes; new lines start unnamed; stays within 1 to 20', () => {
    const typed = { names: ['Dr. Lee', 'Dr. Ng'], pool: false };
    expect(resize(typed, 3).names).toEqual(['Dr. Lee', 'Dr. Ng', '']);
    expect(resize(typed, 1).names).toEqual(['Dr. Lee']);
    expect(resize(typed, 0).names).toHaveLength(1);
    expect(resize(typed, 99).names).toHaveLength(MAX_PROVIDERS);
  });

  it('is only complete when every line has a real name', () => {
    expect(allNamed({ names: ['Sam', 'Alex'], pool: false })).toBe(true);
    expect(allNamed({ names: ['Sam', ''], pool: false })).toBe(false);
    expect(allNamed({ names: ['Sam', '   '], pool: false })).toBe(false);
  });

  it('fits people plus the shared line into the plan limit; no limit changes nothing', () => {
    expect(maxPeople(2, true)).toBe(1);
    expect(maxPeople(2, false)).toBe(2);
    expect(maxPeople(1, true)).toBe(1);
    expect(maxPeople(null, true)).toBe(MAX_PROVIDERS);
    expect(poolFits(4, 3)).toBe(true);
    expect(poolFits(4, 4)).toBe(false);
    const three = { names: ['A', 'B', 'C'], pool: true };
    expect(fitToLimit(three, null)).toBe(three);
    // limit 2: the shared line goes first, then the last name, so it is never three lines
    expect(fitToLimit(three, 2)).toEqual({ names: ['A', 'B'], pool: false });
    // limit 2 (Free): both lines are people; a shared line over one person is never made
    expect(fitToLimit({ names: ['A'], pool: true }, 2)).toEqual({ names: ['A'], pool: false });
    expect(poolFits(2, 1)).toBe(false);
    expect(maxPeople(2, poolFits(2, 1))).toBe(2);
    // limit 3: two people share the pool; one person plus the pool also fits
    expect(fitToLimit({ names: ['A', 'B'], pool: true }, 3)).toEqual({
      names: ['A', 'B'],
      pool: true,
    });
    expect(fitToLimit({ names: ['A', 'B'], pool: true }, 4)).toEqual({
      names: ['A', 'B'],
      pool: true,
    });
    // one line only: a person, no shared line
    expect(fitToLimit({ names: ['A', 'B'], pool: true }, 1)).toEqual({ names: ['A'], pool: false });
  });
});
