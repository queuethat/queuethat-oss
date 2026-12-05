import { describe, expect, it } from 'vitest';
import { nativeAllows } from './nativeRoutes.ts';

describe('nativeAllows', () => {
  it.each(['/staff', '/staff/welcome', '/auth', '/auth/code'])('opens %s', (path) => {
    expect(nativeAllows(path)).toBe(true);
  });
  it.each(['/', '/admin', '/admin/billing', '/q/demo', '/v/abc', '/kiosk', '/staffing'])(
    'keeps %s out',
    (path) => {
      expect(nativeAllows(path)).toBe(false);
    },
  );
});
