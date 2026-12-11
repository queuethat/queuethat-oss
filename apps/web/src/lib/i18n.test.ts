import { describe, expect, it } from 'vitest';
import { createI18n } from './i18n-core.ts';
import i18n, { deepMerge, loadNamespaces, syncDocumentLanguage } from './i18n.ts';

describe('i18n', () => {
  it('t() resolves a key from a namespace', () => {
    expect(i18n.t('join.title', { ns: 'guest' })).toBe('Join the queue');
    expect(i18n.t('guest:status.title')).toBe('Your place in line');
  });

  it('loads a staff-side namespace on demand', async () => {
    expect(i18n.hasLoadedNamespace('auth')).toBe(false);
    await loadNamespaces('auth');
    expect(i18n.t('auth:signIn.title')).toBe('Sign in');
  });

  it('defaults to the common namespace and interpolates', () => {
    expect(i18n.t('placeholder.builtIn', { ticket: 'G2 (#52)' })).toBe('Built in G2 (#52).');
  });

  it('sets <html lang dir> from the active language', async () => {
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');

    const rtl = createI18n({
      language: 'en',
      fallbackLanguage: 'en',
      defaultNS: 'common',
      fallbackNS: [],
      resources: {},
      load: async () => undefined,
    });
    const doc = document.implementation.createHTMLDocument();
    syncDocumentLanguage(rtl, doc);
    await rtl.changeLanguage('ar');
    expect(doc.documentElement.lang).toBe('ar');
    expect(doc.documentElement.dir).toBe('rtl');
  });
});

describe('i18n-core rules shared with i18next', () => {
  const make = () => {
    const i = createI18n({
      language: 'en',
      fallbackLanguage: 'en',
      defaultNS: 'common',
      fallbackNS: ['extra'],
      resources: {
        common: {
          hi: 'Hi {{name}}, {{ missing }}',
          n: { a: 'A', list: ['x {{name}}', 'y'] },
          items_one: '{{count}} item',
          items_other: '{{count, number}} items',
        },
        extra: { fromFallback: 'F' },
      },
      load: async (lng, ns) => (lng === 'es' && ns === 'common' ? { hi: 'Hola' } : undefined),
    });
    return i;
  };

  it('interpolates, leaves unknown names, and returns the key when missing', () => {
    const i = make();
    expect(i.t('hi', { name: 'Sam' })).toBe('Hi Sam, {{ missing }}');
    expect(i.t('nope')).toBe('nope');
    expect(i.t('nope', { defaultValue: 'Fallback {{name}}', name: 'Z' })).toBe('Fallback Z');
    expect(i.t('common:n.a')).toBe('A');
    expect(i.t('fromFallback')).toBe('F');
  });

  it('picks plural forms and formats numbers', () => {
    const i = make();
    expect(i.t('items', { count: 1 })).toBe('1 item');
    expect(i.t('items', { count: 1234 })).toBe('1,234 items');
  });

  it('returns arrays when asked, with values filled', () => {
    const i = make();
    expect(i.t('n.list', { returnObjects: true, name: 'Q' })).toEqual(['x Q', 'y']);
  });

  it('switches language after loading it, and falls back to English per key', async () => {
    const i = make();
    await i.changeLanguage('es');
    expect(i.language).toBe('es');
    expect(i.t('hi')).toBe('Hola');
    expect(i.t('n.a')).toBe('A');
    expect(i.getFixedT('en')('hi', { name: 'B' })).toBe('Hi B, {{ missing }}');
  });
});

describe('deepMerge (a deployment’s wording over a shipped namespace)', () => {
  it('replaces leaves, merges nested objects and changes neither input', () => {
    const base = { a: 'one', nested: { b: 'two', c: 'three' } };
    const over = { nested: { c: 'THREE' }, d: 'four' };
    expect(deepMerge(base, over)).toEqual({
      a: 'one',
      nested: { b: 'two', c: 'THREE' },
      d: 'four',
    });
    expect(base.nested.c).toBe('three');
  });
});

describe('business wording (#281)', () => {
  const make = () =>
    createI18n({
      language: 'en',
      fallbackLanguage: 'en',
      defaultNS: 'guest',
      fallbackNS: ['guest-join'],
      resources: {
        guest: { status: { ahead: '{{count}} ahead', ahead_one: 'One ahead' } },
        'guest-join': { join: { title: 'Join the queue' } },
      },
      load: async (lng, ns) =>
        lng === 'es' && ns === 'guest-join' ? { join: { title: 'Únete a la fila' } } : undefined,
    });

  it('AC1: with no wording set, strings are unchanged', () => {
    const i18n = make();
    i18n.setGuestText({});
    expect(i18n.t('join.title')).toBe('Join the queue');
  });

  it('AC2: a Spanish override shows for Spanish only', async () => {
    const i18n = make();
    i18n.setGuestText({ es: { 'guest-join:join.title': 'Bienvenido a Gil' } });
    expect(i18n.t('join.title')).toBe('Join the queue');
    await i18n.changeLanguage('es');
    expect(i18n.t('join.title')).toBe('Bienvenido a Gil');
    i18n.setGuestText({});
    expect(i18n.t('join.title')).toBe('Únete a la fila');
  });

  it('AC3: an override that drops a placeholder is not shown', () => {
    const i18n = make();
    i18n.setGuestText({ en: { 'guest:status.ahead': 'People ahead of you' } });
    expect(i18n.t('status.ahead', { count: 'x' })).toBe('x ahead');
  });

  it('never replaces a plural form, and a key the bundle lacks stays missing', () => {
    const i18n = make();
    i18n.setGuestText({ en: { 'guest:status.ahead': 'Wait: {{count}}', 'guest:nope': 'Hi' } });
    expect(i18n.t('status.ahead', { count: 1 })).toBe('One ahead');
    expect(i18n.t('nope')).toBe('nope');
  });

  it('an override keeping its placeholders is interpolated', () => {
    const i18n = make();
    i18n.setGuestText({ en: { 'guest:status.ahead': 'Wait for {{count}} people' } });
    expect(i18n.t('status.ahead', { count: 'three' })).toBe('Wait for three people');
  });
});
