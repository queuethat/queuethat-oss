import { describe, expect, it } from 'vitest';
import { CSV_TEMPLATE, MAX_ROWS, parseCsv, planImport } from './csv.ts';

const ZONES = ['UTC', 'America/Winnipeg', 'Europe/Berlin'];
const EXISTING = [{ id: 'loc-1', slug: 'acme-downtown' }];

describe('parseCsv', () => {
  it('reads quoted cells, doubled quotes, CRLF and a BOM, and drops blank lines', () => {
    expect(parseCsv('﻿name,address\r\n"Main, East","1 ""A"" St"\r\n\r\nWest,\n')).toEqual([
      ['name', 'address'],
      ['Main, East', '1 "A" St'],
      ['West', ''],
    ]);
  });

  it('keeps a quoted line break inside a cell', () => {
    expect(parseCsv('name\n"Two\nlines"')).toEqual([['name'], ['Two\nlines']]);
  });
});

describe('planImport', () => {
  it('plans the template as one new location with every field', () => {
    const plan = planImport(CSV_TEMPLATE, [], ZONES);
    expect(plan).toEqual({
      ok: true,
      rows: [
        {
          line: 2,
          action: 'create',
          locationId: undefined,
          errors: [],
          values: {
            name: 'Downtown',
            slug: 'acme-downtown',
            tz: 'America/Winnipeg',
            address: '1 Main St',
            city: 'Winnipeg',
            region: 'MB',
            postal_code: 'R3C 4T3',
            country_code: 'CA',
            lat: 49.8951,
            lng: -97.1384,
            listed: true,
          },
        },
      ],
    });
  });

  it('updates a location matched by slug, touching only the columns in the file', () => {
    const plan = planImport('name,slug,city\nDowntown,acme-downtown,Brandon', EXISTING, ZONES);
    expect(plan.ok && plan.rows[0]).toEqual({
      line: 2,
      action: 'update',
      locationId: 'loc-1',
      errors: [],
      values: { name: 'Downtown', slug: 'acme-downtown', city: 'Brandon' },
    });
  });

  it('clears a column given blank, but leaves absent ones alone', () => {
    const plan = planImport(
      'name,slug,postal_code,lat,lng\nDowntown,acme-downtown,,,',
      EXISTING,
      ZONES,
    );
    expect(plan.ok && plan.rows[0]!.values).toEqual({
      name: 'Downtown',
      slug: 'acme-downtown',
      postal_code: null,
      lat: null,
      lng: null,
    });
  });

  it('flags each row problem and never plans a delete', () => {
    const csv = [
      'name,slug,tz,country,lat,lng,listed',
      ',bad slug,Mars/Base,Canada,91,0,maybe',
      'North,north,UTC,,,,no',
      'North again,north,UTC,,,,',
      'No zone,,,,,,',
    ].join('\n');
    const plan = planImport(csv, EXISTING, ZONES);
    if (!plan.ok) throw new Error('expected a plan');
    expect(plan.rows.map((r) => [r.line, r.action, r.errors])).toEqual([
      [
        2,
        'error',
        [
          'name_missing',
          'slug_invalid',
          'tz_invalid',
          'country_invalid',
          'position_invalid',
          'listed_invalid',
        ],
      ],
      [3, 'create', []],
      [4, 'error', ['slug_repeated']],
      [5, 'error', ['tz_missing']],
    ]);
    expect(plan.rows[1]!.values.listed).toBe(false);
  });

  it('refuses files it cannot read as a whole', () => {
    expect(planImport('name\n', [], ZONES)).toEqual({ ok: false, error: 'empty' });
    expect(planImport('city\nX', [], ZONES)).toEqual({ ok: false, error: 'no_name_column' });
    expect(planImport('name,phone\nX,1', [], ZONES)).toEqual({
      ok: false,
      error: 'unknown_columns',
      detail: 'phone',
    });
    const big = `name,tz\n${'X,UTC\n'.repeat(MAX_ROWS + 1)}`;
    expect(planImport(big, [], ZONES)).toEqual({ ok: false, error: 'too_many_rows' });
  });
});
