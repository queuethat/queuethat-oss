// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import type { ExtensionBanner, ExtensionSlots } from '@app/extensions/types.ts';

/** Google / Outlook calendar sync (#282). Keep this module light: everything loads lazily. */
export const calendarSlots: ExtensionSlots = {
  'account.calendar': async () => ({ default: (await import('./CalendarSync.tsx')).CalendarSync }),
};

export const calendarBanners: ExtensionBanner[] = [
  {
    id: 'calendar-reauth',
    areas: ['staff', 'admin'],
    load: async () => ({ default: (await import('./ReauthBanner.tsx')).CalendarReauthBanner }),
  },
];
