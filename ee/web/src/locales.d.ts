// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import type adminDomains from './locales/en/admin-domains.json';
import type adminReports from './locales/en/admin-reports.json';
import type adminRoles from './locales/en/admin-roles.json';
import type adminTemplates from './locales/en/admin-templates.json';
import type calendarSync from './locales/en/calendar-sync.json';
import type crm from './locales/en/crm.json';
import type gbp from './locales/en/gbp.json';
import type paymentsConnect from './locales/en/payments-connect.json';
import type paymentsDesk from './locales/en/payments-desk.json';
import type planning from './locales/en/planning.json';
import type shifts from './locales/en/shifts.json';
import type sso from './locales/en/sso.json';

declare module '@app/extensions/types.ts' {
  interface ExtensionLocaleResources {
    crm: typeof crm;
    'admin-reports': typeof adminReports;
    // Merged over the app's own `admin-templates` (its queue look strings).
    'admin-templates': typeof adminTemplates;
    'admin-domains': typeof adminDomains;
    'admin-roles': typeof adminRoles;
    'payments-connect': typeof paymentsConnect;
    'payments-desk': typeof paymentsDesk;
    planning: typeof planning;
    shifts: typeof shifts;
    gbp: typeof gbp;
    'calendar-sync': typeof calendarSync;
    sso: typeof sso;
  }
}
