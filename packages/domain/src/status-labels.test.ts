import { describe, expect, it } from 'vitest';
import { isValidStatusLabel, resolveStatusLabel } from './status-labels.ts';

const labels = { called: { en: 'Your car is ready', es: ' Su coche está listo ' } };

describe('resolveStatusLabel', () => {
  it('uses the override for the reader language', () => {
    expect(resolveStatusLabel(labels, 'called', 'en', 'Called')).toBe('Your car is ready');
    expect(resolveStatusLabel(labels, 'called', 'es-MX', 'Llamado')).toBe('Su coche está listo');
  });
  it('falls back to the default, never to another language', () => {
    expect(resolveStatusLabel(labels, 'called', 'de', 'Aufgerufen')).toBe('Aufgerufen');
    expect(resolveStatusLabel(labels, 'served', 'en', 'Done')).toBe('Done');
  });
  it('tolerates a missing or malformed map', () => {
    for (const bad of [undefined, null, 'x', 3, [], { called: 'x' }, { called: { en: '' } }]) {
      expect(resolveStatusLabel(bad, 'called', 'en', 'Called')).toBe('Called');
    }
  });
});

describe('isValidStatusLabel', () => {
  it('matches the database check', () => {
    expect(isValidStatusLabel('Your car is ready')).toBe(true);
    expect(isValidStatusLabel('   ')).toBe(false);
    expect(isValidStatusLabel('a'.repeat(41))).toBe(false);
    expect(isValidStatusLabel('{{ticket}}')).toBe(false);
    expect(isValidStatusLabel('<b>x</b>')).toBe(false);
  });
});
