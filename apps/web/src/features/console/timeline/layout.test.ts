import { describe, expect, it } from 'vitest';
import type { ConsoleVisit } from '../api.ts';
import { hourRange, localMinute, timelineEntries } from './layout.ts';

const visit = (id: string, patch: Partial<ConsoleVisit>) =>
  ({ id, scheduledAt: null, joinedAt: '2026-10-30T12:00:00Z', ...patch }) as ConsoleVisit;

describe('timeline layout', () => {
  const tz = 'Asia/Kolkata'; // UTC+5:30
  const now = Date.parse('2026-10-30T09:00:00Z'); // 14:30 there

  it('reads minutes on the location clock, not the device clock', () => {
    expect(localMinute('2026-10-30T09:00:00Z', tz)).toBe(14 * 60 + 30);
  });

  it('places appointments at their time and walk-ins at when they joined, in order', () => {
    const entries = timelineEntries(
      [
        visit('walk', { joinedAt: '2026-10-30T08:00:00Z' }),
        visit('appt', { scheduledAt: '2026-10-30T07:00:00Z', joinedAt: '2026-10-29T10:00:00Z' }),
      ],
      tz,
      now,
    );
    expect(entries.map((e) => [e.visit.id, e.minute])).toEqual([
      ['appt', 12 * 60 + 30],
      ['walk', 13 * 60 + 30],
    ]);
  });

  it('leaves out other days (by the location date)', () => {
    expect(timelineEntries([visit('old', { joinedAt: '2026-10-28T09:00:00Z' })], tz, now)).toEqual(
      [],
    );
  });

  it("draws the location's opening hours today (X-8), not a fixed working day", () => {
    // 10:00 to 16:00 (closing on the hour) at 11:30: seven rows, none before opening or after closing.
    expect(hourRange([], 11 * 60 + 30, { opens: 10 * 60, closes: 16 * 60 })).toEqual([
      10, 11, 12, 13, 14, 15, 16,
    ]);
    // A closing past midnight stops at the last hour of the day.
    expect(hourRange([], 20 * 60, { opens: 18 * 60, closes: 26 * 60 }).at(-1)).toBe(23);
  });

  it('widens the opening hours for early or late entries and the current time', () => {
    const late = timelineEntries([visit('x', { scheduledAt: '2026-10-30T16:30:00Z' })], tz, now);
    expect(hourRange(late, 14 * 60, { opens: 9 * 60, closes: 17 * 60 }).at(-1)).toBe(22);
    expect(hourRange([], 7 * 60, { opens: 9 * 60, closes: 17 * 60 })[0]).toBe(7);
  });

  it('with no opening hours only the visits and the current hour set the range', () => {
    expect(hourRange([], 14 * 60)).toEqual([14]);
    const late = timelineEntries([visit('x', { scheduledAt: '2026-10-30T16:30:00Z' })], tz, now);
    expect(hourRange(late, 14 * 60)).toEqual([14, 15, 16, 17, 18, 19, 20, 21, 22]);
  });
});
