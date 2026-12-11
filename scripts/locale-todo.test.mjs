import { describe, expect, it } from 'vitest';
import { apply, todo } from './locale-todo.mjs';

const en = { a: { b: 'Hi', n_one: 'One', n_other: '{{count}}' }, c: 'Bye' };

describe('locale-todo', () => {
  it('lists what a translation lacks; any plural form counts as present', () => {
    expect(todo(en, { a: { n_few: 'x' } })).toEqual({
      missing: { 'a.b': 'Hi', c: 'Bye' },
      unknown: [],
    });
  });
  it('reports keys English no longer has', () => {
    expect(todo(en, { old: 'x', a: { b: 'y', n_other: 'z' }, c: 'w' }).unknown).toEqual(['old']);
  });
  it('applies translations and drops stale keys', () => {
    expect(apply(en, { old: 'x', c: 'Adiós' }, { 'a.b': 'Hola', 'a.n_many': 'muchos' })).toEqual({
      c: 'Adiós',
      a: { b: 'Hola', n_many: 'muchos' },
    });
  });
});
