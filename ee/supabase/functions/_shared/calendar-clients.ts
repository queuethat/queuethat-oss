// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// The deployment's Google and Microsoft OAuth apps for calendar sync (#282), from Edge Function
// secrets. A provider whose id or secret is missing is simply not offered.
import { googleCalendar, microsoftCalendar, type CalendarClient, type CalendarProviderName } from '../../../integrations/index.ts';

export type CalendarClients = Partial<Record<CalendarProviderName, CalendarClient>>;

export function calendarClientsFromEnv(get: (name: string) => string | undefined): CalendarClients {
  const clients: CalendarClients = {};
  const g = [get('GOOGLE_CALENDAR_CLIENT_ID'), get('GOOGLE_CALENDAR_CLIENT_SECRET')];
  if (g[0] && g[1]) clients.google = googleCalendar({ clientId: g[0], clientSecret: g[1] });
  const m = [get('MICROSOFT_CALENDAR_CLIENT_ID'), get('MICROSOFT_CALENDAR_CLIENT_SECRET')];
  if (m[0] && m[1]) clients.microsoft = microsoftCalendar({ clientId: m[0], clientSecret: m[1] });
  return clients;
}
