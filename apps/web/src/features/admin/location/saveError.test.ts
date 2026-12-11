import { describe, expect, it } from 'vitest';
import { saveErrorCode } from './api.ts';

describe('saveErrorCode', () => {
  it('names a rejected status label', () => {
    expect(
      saveErrorCode({
        code: '23514',
        message:
          'new row for relation "locations" violates check constraint "locations_status_labels_check"',
      }),
    ).toBe('status_labels_invalid');
  });
  it('maps everything else as before', () => {
    expect(saveErrorCode({ code: '42501', message: 'x' })).toBe('permission_denied');
    expect(
      saveErrorCode({ code: '23514', message: 'violates "locations_announce_repeat_check"' }),
    ).toBe('unknown');
    expect(saveErrorCode(null)).toBe('unknown');
  });
});
