import { describe, expect, it } from 'vitest';
import { checkGuestText, guestTextFor, placeholders } from './guest-text.ts';

describe('placeholders', () => {
  it('lists each name once, with or without a format', () => {
    expect(placeholders('{{count, number}} ahead of {{ total }}, {{count}}')).toEqual([
      'count',
      'total',
    ]);
    expect(placeholders('No values')).toEqual([]);
  });
});

describe('checkGuestText (AC3)', () => {
  const base = 'You are number {{position}} in {{queue}}';
  it('accepts the same placeholders in any order and form', () => {
    expect(checkGuestText(base, '{{queue}}: place {{ position, number }}')).toBeNull();
  });
  it('rejects an override that drops a placeholder', () => {
    expect(checkGuestText(base, 'You are in {{queue}}')).toEqual({
      kind: 'missing',
      names: ['position'],
    });
  });
  it('rejects a placeholder the base string is not given', () => {
    expect(checkGuestText('Welcome', 'Welcome {{guest_name}}')).toEqual({
      kind: 'unknown',
      names: ['guest_name'],
    });
  });
  it('rejects markup and placeholder forms the check does not count', () => {
    expect(checkGuestText('Hi', '<b>Hi</b>')).toEqual({ kind: 'markup' });
    expect(checkGuestText('Hi {{name}}', 'Hi {{name}} {{phone, x}}')).toEqual({ kind: 'markup' });
  });
  it('rejects blank and over-long text', () => {
    expect(checkGuestText('Hi', '   ')).toEqual({ kind: 'empty' });
    expect(checkGuestText('Hi', 'a'.repeat(301))).toEqual({ kind: 'too_long' });
  });
});

describe('guestTextFor', () => {
  it('splits one language by namespace and ignores the others', () => {
    const map = guestTextFor(
      { es: { 'guest-join:join.title': 'Hola' }, en: { 'guest-join:join.title': 'Hi' } },
      'es',
    );
    expect(map['guest-join']?.['join.title']).toBe('Hola');
    expect(Object.keys(map)).toEqual(['guest-join']);
  });
  it('keeps only guest namespaces', () => {
    const map = guestTextFor({ en: { 'staff:title': 'x', 'kiosk:title': 'y' } }, 'en');
    expect(Object.keys(map)).toEqual(['kiosk']);
  });
  it('drops malformed entries and never touches Object.prototype', () => {
    const map = guestTextFor(
      { en: { nocolon: 'x', 'guest:a': 3 as unknown as string, '__proto__:polluted': 'yes' } },
      'en',
    );
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.getPrototypeOf(map)).toBeNull();
    expect(map['guest']).toBeUndefined();
  });
});
