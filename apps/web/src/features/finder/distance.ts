/**
 * Location finder geometry (#142), all in the browser: the guest's position is never sent anywhere
 * (plan D-a). Pure functions, so sorting and filtering are unit tested.
 */

export interface Point {
  lat: number;
  lng: number;
}

const EARTH_KM = 6371.0088;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in kilometres (haversine). */
export function distanceKm(a: Point, b: Point): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Countries that sign road distances in miles. */
const MILE_COUNTRIES = new Set(['US', 'GB', 'LR', 'MM']);

/** Miles where the location's country uses them, else kilometres; the browser's region when unknown. */
export function distanceUnit(country: string | null | undefined, locale: string): 'km' | 'mi' {
  const region = country ?? new Intl.Locale(locale).maximize().region ?? '';
  return MILE_COUNTRIES.has(region.toUpperCase()) ? 'mi' : 'km';
}

/** "850 m", "3.2 km", "12 km", "0.4 mi", "25 mi", in the guest's language. */
export function formatDistance(km: number, unit: 'km' | 'mi', locale: string): string {
  const fmt = (value: number, u: 'meter' | 'kilometer' | 'mile', digits: number) =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: u, maximumFractionDigits: digits }).format(
      value,
    );
  if (unit === 'mi') {
    const mi = km / 1.609344;
    return fmt(mi, 'mile', mi < 10 ? 1 : 0);
  }
  if (km < 1) return fmt(Math.max(10, Math.round((km * 1000) / 10) * 10), 'meter', 0);
  return fmt(km, 'kilometer', km < 10 ? 1 : 0);
}

/**
 * Locations nearest first; those without a position keep their order after the rest. Each gets
 * its distance (null without a position or without the guest's position).
 */
export function byDistance<T extends { lat: number | null; lng: number | null }>(
  locations: readonly T[],
  from: Point | null,
): Array<T & { km: number | null }> {
  const withKm = locations.map((l) => ({
    ...l,
    km:
      from && l.lat !== null && l.lng !== null
        ? distanceKm(from, { lat: l.lat, lng: l.lng })
        : null,
  }));
  if (!from) return withKm;
  return withKm
    .map((l, i) => ({ l, i }))
    .sort((a, b) => (a.l.km ?? Infinity) - (b.l.km ?? Infinity) || a.i - b.i)
    .map(({ l }) => l);
}

const fold = (s: string) =>
  s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, '');

/**
 * The locations a typed city, postcode, name or street matches. Postcodes match by prefix with
 * spaces ignored ("R3C" finds "R3C 4T3"); other fields by any part. Empty text matches all.
 */
export function matchText<
  T extends {
    name: string;
    city: string | null;
    region: string | null;
    postal_code: string | null;
    address: string | null;
  },
>(locations: readonly T[], text: string): T[] {
  const q = fold(text);
  if (q === '') return [...locations];
  return locations.filter(
    (l) =>
      (l.postal_code !== null && fold(l.postal_code).startsWith(q)) ||
      [l.name, l.city, l.region, l.address].some((v) => v !== null && fold(v).includes(q)),
  );
}

/** A link that opens the phone's own maps app with directions; it carries only the venue. */
export function directionsUrl(
  to: { lat: number | null; lng: number | null; address: string | null; name: string },
  userAgent: string,
): string {
  const dest =
    to.lat !== null && to.lng !== null
      ? `${to.lat},${to.lng}`
      : `${to.name} ${to.address ?? ''}`.trim();
  return /iPhone|iPad|iPod|Macintosh/.test(userAgent)
    ? `https://maps.apple.com/?daddr=${encodeURIComponent(dest)}`
    : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
}
