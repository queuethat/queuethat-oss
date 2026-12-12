/**
 * Location CSV import (#140): parsing and the dry-run plan. Pure, so the preview a person checks is
 * exactly what apply does. The database still checks every value (formats, time zones, limits).
 */

/** Columns the import reads, in the order of the template. Only `name` is always required. */
export const CSV_COLUMNS = [
  'name',
  'slug',
  'tz',
  'address',
  'city',
  'region',
  'postal_code',
  'country',
  'lat',
  'lng',
  'listed',
] as const;
export type CsvColumn = (typeof CSV_COLUMNS)[number];

/** At most this many data rows per file: a big chain imports in parts. */
export const MAX_ROWS = 500;

/** Splits CSV text into rows of cells (RFC 4180: quoted cells, doubled quotes, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** One location's values from a row; undefined = the column is absent, so an update leaves it alone. */
export interface LocationValues {
  name: string;
  slug?: string;
  tz?: string;
  address?: string | null;
  city?: string | null;
  region?: string | null;
  postal_code?: string | null;
  country_code?: string | null;
  lat?: number | null;
  lng?: number | null;
  listed?: boolean;
}

export type RowError =
  | 'name_missing'
  | 'slug_invalid'
  | 'slug_repeated'
  | 'tz_missing'
  | 'tz_invalid'
  | 'country_invalid'
  | 'position_invalid'
  | 'listed_invalid'
  | 'too_long';

export interface PlannedRow {
  /** The line in the file, counting the header as 1. */
  line: number;
  action: 'create' | 'update' | 'error';
  /** The existing location an update changes. */
  locationId?: string;
  values: LocationValues;
  errors: RowError[];
}

export type Plan =
  | { ok: true; rows: PlannedRow[] }
  | {
      ok: false;
      error: 'empty' | 'no_name_column' | 'unknown_columns' | 'too_many_rows';
      detail?: string;
    };

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const COUNTRY = /^[A-Z]{2}$/;
const LIMITS: Partial<Record<CsvColumn, number>> = {
  name: 120,
  address: 300,
  city: 120,
  region: 120,
  postal_code: 20,
};

/**
 * The dry run: which rows create a location, which update one (matched by slug among
 * `existing`, the organization's own locations) and which have errors. Nothing is ever deleted:
 * a location missing from the file is left as it is.
 */
export function planImport(
  text: string,
  existing: ReadonlyArray<{ id: string; slug: string }>,
  zones: ReadonlyArray<string>,
): Plan {
  const rows = parseCsv(text);
  if (rows.length < 2) return { ok: false, error: 'empty' };
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  const unknown = header.filter((h) => !(CSV_COLUMNS as readonly string[]).includes(h));
  if (unknown.length > 0)
    return { ok: false, error: 'unknown_columns', detail: unknown.join(', ') };
  if (!header.includes('name')) return { ok: false, error: 'no_name_column' };
  if (rows.length - 1 > MAX_ROWS) return { ok: false, error: 'too_many_rows' };

  const bySlug = new Map(existing.map((l) => [l.slug, l.id]));
  const zoneSet = new Set(zones);
  const seen = new Set<string>();
  return {
    ok: true,
    rows: rows.slice(1).map((cells, i) => {
      const cell = (column: CsvColumn): string | undefined => {
        const at = header.indexOf(column);
        return at === -1 ? undefined : (cells[at] ?? '').trim();
      };
      const errors: RowError[] = [];
      const optional = (column: CsvColumn) => {
        const value = cell(column);
        if (value === undefined) return undefined;
        if ((LIMITS[column] ?? Infinity) < value.length) errors.push('too_long');
        return value === '' ? null : value;
      };

      const name = cell('name') ?? '';
      if (name === '') errors.push('name_missing');
      if (name.length > (LIMITS.name ?? 120)) errors.push('too_long');
      const values: LocationValues = { name };

      const slug = cell('slug')?.toLowerCase();
      if (slug) {
        if (!SLUG.test(slug) || slug.length > 64) errors.push('slug_invalid');
        else if (seen.has(slug)) errors.push('slug_repeated');
        seen.add(slug);
        values.slug = slug;
      }
      const locationId = slug ? bySlug.get(slug) : undefined;

      const tz = cell('tz');
      if (tz) {
        if (!zoneSet.has(tz)) errors.push('tz_invalid');
        values.tz = tz;
      } else if (!locationId) errors.push('tz_missing');

      for (const column of ['address', 'city', 'region', 'postal_code'] as const) {
        const value = optional(column);
        if (value !== undefined) values[column] = value;
      }
      const country = optional('country');
      if (country !== undefined) {
        const code = country?.toUpperCase() ?? null;
        if (code !== null && !COUNTRY.test(code)) errors.push('country_invalid');
        values.country_code = code;
      }

      const lat = cell('lat');
      const lng = cell('lng');
      if (lat !== undefined || lng !== undefined) {
        const la = Number(lat);
        const ln = Number(lng);
        if (!lat && !lng) {
          values.lat = null;
          values.lng = null;
        } else if (!lat || !lng || !(Math.abs(la) <= 90) || !(Math.abs(ln) <= 180)) {
          errors.push('position_invalid');
        } else {
          values.lat = la;
          values.lng = ln;
        }
      }

      const listed = cell('listed')?.toLowerCase();
      if (listed) {
        if (['yes', 'true', '1', 'y'].includes(listed)) values.listed = true;
        else if (['no', 'false', '0', 'n'].includes(listed)) values.listed = false;
        else errors.push('listed_invalid');
      }

      return {
        line: i + 2,
        action: errors.length > 0 ? 'error' : locationId ? 'update' : 'create',
        locationId,
        values,
        errors: [...new Set(errors)],
      };
    }),
  };
}

/** The template a person downloads to start from. */
export const CSV_TEMPLATE = `${CSV_COLUMNS.join(',')}
Downtown,acme-downtown,America/Winnipeg,1 Main St,Winnipeg,MB,R3C 4T3,CA,49.8951,-97.1384,yes
`;
