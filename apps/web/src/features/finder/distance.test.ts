import { describe, expect, it } from 'vitest';
import {
  byDistance,
  directionsUrl,
  distanceKm,
  distanceUnit,
  formatDistance,
  matchText,
} from './distance.ts';

const WINNIPEG = { lat: 49.8951, lng: -97.1384 };
const BRANDON = { lat: 49.8485, lng: -99.95 };

const loc = (
  name: string,
  lat: number | null,
  lng: number | null,
  extra: Record<string, string | null> = {},
) => ({
  name,
  lat,
  lng,
  city: null,
  region: null,
  postal_code: null,
  address: null,
  ...extra,
});

describe('distance', () => {
  it('measures great-circle distance', () => {
    expect(distanceKm(WINNIPEG, BRANDON)).toBeGreaterThan(200);
    expect(distanceKm(WINNIPEG, BRANDON)).toBeLessThan(205);
    expect(distanceKm(WINNIPEG, WINNIPEG)).toBe(0);
  });

  it('sorts nearest first and keeps locations without a position last, in order', () => {
    const list = [
      loc('Brandon', BRANDON.lat, BRANDON.lng),
      loc('Nowhere', null, null),
      loc('Downtown', 49.9, -97.14),
      loc('Also nowhere', null, null),
    ];
    expect(byDistance(list, WINNIPEG).map((l) => l.name)).toEqual([
      'Downtown',
      'Brandon',
      'Nowhere',
      'Also nowhere',
    ]);
    expect(byDistance(list, null).map((l) => [l.name, l.km])).toEqual([
      ['Brandon', null],
      ['Nowhere', null],
      ['Downtown', null],
      ['Also nowhere', null],
    ]);
  });

  it('uses miles where the country does', () => {
    expect(distanceUnit('US', 'en-CA')).toBe('mi');
    expect(distanceUnit('GB', 'en')).toBe('mi');
    expect(distanceUnit('CA', 'en-US')).toBe('km');
    expect(distanceUnit(null, 'en-US')).toBe('mi');
    expect(distanceUnit(null, 'fr')).toBe('km');
  });

  it('formats short and long distances', () => {
    expect(formatDistance(0.234, 'km', 'en')).toBe('230 m');
    expect(formatDistance(3.24, 'km', 'en')).toBe('3.2 km');
    expect(formatDistance(24.6, 'km', 'en')).toBe('25 km');
    expect(formatDistance(1.609344, 'mi', 'en')).toBe('1 mi');
    expect(formatDistance(3.24, 'km', 'de')).toBe('3,2 km');
  });
});

describe('matchText', () => {
  const list = [
    loc('Downtown', null, null, { city: 'Winnipeg', postal_code: 'R3C 4T3', address: '1 Main St' }),
    loc('Brandon East', null, null, { city: 'Brandon', postal_code: 'R7A 1B2', region: 'MB' }),
    loc('Montréal', null, null, { city: 'Montréal', postal_code: 'H2X 1Y4' }),
  ];
  it('matches postcode prefixes ignoring spaces and case', () => {
    expect(matchText(list, 'r3c4').map((l) => l.name)).toEqual(['Downtown']);
    expect(matchText(list, 'R7A 1').map((l) => l.name)).toEqual(['Brandon East']);
  });
  it('matches city, name and street, accents ignored', () => {
    expect(matchText(list, 'montreal').map((l) => l.name)).toEqual(['Montréal']);
    expect(matchText(list, 'main st').map((l) => l.name)).toEqual(['Downtown']);
    expect(matchText(list, 'east').map((l) => l.name)).toEqual(['Brandon East']);
    expect(matchText(list, '  ')).toHaveLength(3);
    expect(matchText(list, 'calgary')).toEqual([]);
  });
});

describe('directionsUrl', () => {
  const to = { lat: 49.9, lng: -97.1, address: '1 Main St', name: 'Downtown' };
  it('opens Apple Maps on Apple devices and Google Maps elsewhere, with the venue only', () => {
    expect(directionsUrl(to, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)')).toBe(
      'https://maps.apple.com/?daddr=49.9%2C-97.1',
    );
    expect(directionsUrl(to, 'Mozilla/5.0 (Linux; Android 14)')).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=49.9%2C-97.1',
    );
    expect(directionsUrl({ ...to, lat: null, lng: null }, 'Android')).toContain(
      'Downtown%201%20Main%20St',
    );
  });
});
