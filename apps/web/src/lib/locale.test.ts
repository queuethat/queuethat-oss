import { describe, expect, it } from 'vitest';
import { detectLocale, GUEST_LOCALES, LOCALE_NAMES, offeredLocales } from './locale.ts';

describe('detectLocale', () => {
  it('offers twelve languages, each named in its own language (#281)', () => {
    expect([...GUEST_LOCALES]).toEqual([
      'en',
      'es',
      'de',
      'fr',
      'zh',
      'vi',
      'tl',
      'ar',
      'pa',
      'ko',
      'pt',
      'ru',
    ]);
    expect(LOCALE_NAMES.ar).toBe('العربية');
    expect(LOCALE_NAMES.zh).toBe('中文（简体）');
    expect(Object.keys(LOCALE_NAMES)).toEqual([...GUEST_LOCALES]);
  });

  it('prefers the saved choice, then the first browser language we have, then English', () => {
    expect(detectLocale('de', ['fr'])).toBe('de');
    expect(detectLocale(null, ['it-IT', 'fr-CA', 'es'])).toBe('fr');
    expect(detectLocale(null, ['de-AT'])).toBe('de');
    expect(detectLocale('xx', ['pt-BR'])).toBe('pt');
    expect(detectLocale(null, ['zh-CN'])).toBe('zh');
    expect(detectLocale('xx', ['it-IT'])).toBe('en');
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
