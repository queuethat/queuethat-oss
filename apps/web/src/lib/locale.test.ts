import { describe, expect, it } from 'vitest';
import { detectLocale, GUEST_LOCALES, LOCALE_NAMES, offeredLocales } from './locale.ts';

describe('detectLocale', () => {
  it('offers English, Spanish, German and French, each named in its own language', () => {
    expect([...GUEST_LOCALES]).toEqual(['en', 'es', 'de', 'fr']);
    expect(LOCALE_NAMES).toEqual({ en: 'English', es: 'Español', de: 'Deutsch', fr: 'Français' });
  });

  it('prefers the saved choice, then the first browser language we have, then English', () => {
    expect(detectLocale('de', ['fr'])).toBe('de');
    expect(detectLocale(null, ['it-IT', 'fr-CA', 'es'])).toBe('fr');
    expect(detectLocale(null, ['de-AT'])).toBe('de');
    expect(detectLocale('xx', ['pt-BR'])).toBe('en');
  });
});

describe('offered languages (#281)', () => {
  it('AC4: lists only what the location enables, in our order', () => {
    expect(offeredLocales(['es', 'en'])).toEqual(['en', 'es']);
    expect(offeredLocales(null)).toEqual([...GUEST_LOCALES]);
    expect(offeredLocales(['xx'])).toEqual([...GUEST_LOCALES]);
  });
  it('detects only among offered languages', () => {
    expect(detectLocale('de', ['fr'], ['en', 'es'])).toBe('en');
    expect(detectLocale(null, ['fr-CA', 'es-MX'], ['en', 'es'])).toBe('es');
    expect(detectLocale(null, ['de'], ['es', 'fr'])).toBe('es');
  });
});
