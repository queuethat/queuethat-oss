// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Copyright (c) QueueThat. Licensed under the QueueThat Commercial License (ee/LICENSE).
import { describe, expect, it } from 'vitest';
import { instantOn } from './api.ts';

describe('instantOn', () => {
  it('puts the wall-clock time on the given day in every zone', () => {
    expect(instantOn('2026-12-06', '22:00', 'America/New_York').toISOString()).toBe(
      '2026-12-07T03:00:00.000Z',
    );
    expect(instantOn('2026-12-06', '22:00', 'Europe/Berlin').toISOString()).toBe(
      '2026-12-06T21:00:00.000Z',
    );
    // UTC+12 and beyond used to land a day late.
    expect(instantOn('2026-12-06', '22:00', 'Etc/GMT-12').toISOString()).toBe(
      '2026-12-06T10:00:00.000Z',
    );
    expect(instantOn('2026-12-06', '09:00', 'Pacific/Auckland').toISOString()).toBe(
      '2026-12-05T20:00:00.000Z',
    );
    expect(instantOn('2026-12-06', '09:00', 'Pacific/Kiritimati').toISOString()).toBe(
      '2026-12-05T19:00:00.000Z',
    );
  });
});
