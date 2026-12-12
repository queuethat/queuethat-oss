// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// calendar-sync entry point. The logic and its contract are in handler.ts.
import { createClient } from '@supabase/supabase-js';
import { logInfo } from '../../../../supabase/functions/_shared/log.ts';
import { calendarClientsFromEnv } from '../_shared/calendar-clients.ts';
import { createCalendarSyncHandler } from './handler.ts';

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const api = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
}).schema('api');

async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await api.rpc(name, args);
  if (error) throw new Error(name);
  return data;
}

const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');

Deno.serve(createCalendarSyncHandler({
  secret: env('DISPATCH_SECRET'),
  clients: calendarClientsFromEnv((n) => Deno.env.get(n)),
  // The public address of calendar-push; without it the 15-minute sync is the only refresh.
  pushUrl: Deno.env.get('CALENDAR_PUSH_URL') ?? null,
  claim: async (limit, lease) => (await rpc('claim_calendar_work', { p_limit: limit, p_lease_seconds: lease })) as never,
  reportSync: async (id, lease, r) => void (await rpc('report_calendar_sync', { p_id: id, p_result: { ...r, lease } })),
  reportEvent: async (id, lease, r) => void (await rpc('report_calendar_event', { p_id: id, p_result: { ...r, lease } })),
  saveWatch: async (connectionId, calendarId, channelId, resourceId, token, expiresAt) =>
    void (await rpc('save_calendar_watch', {
      p_connection_id: connectionId, p_calendar_id: calendarId, p_channel_id: channelId,
      p_resource_id: resourceId, p_token: token, p_expires_at: expiresAt,
    })),
  newId: () => crypto.randomUUID(),
  newToken: () => hex(32),
  now: () => new Date(),
  log: (line) => logInfo(line),
}));
