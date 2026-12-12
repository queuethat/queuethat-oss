// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// calendar-oauth entry point. The logic and its contract are in handler.ts.
// verify_jwt stays on (supabase/config.toml): only signed-in members get this far, and the database
// decides whether they may connect.
import { createClient } from '@supabase/supabase-js';
import { createObserver } from '../../../../supabase/functions/_shared/observe.ts';
import { calendarClientsFromEnv } from '../_shared/calendar-clients.ts';
import { createCalendarOAuthHandler, DbError } from './handler.ts';

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const observe = createObserver('calendar-oauth', Deno.env.get('SENTRY_DSN'));
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), noSession);
// The caller's own JWT, so the RPC sees them and not the service role.
const asCaller = (jwt: string) =>
  createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), { ...noSession, global: { headers: { Authorization: `Bearer ${jwt}` } } });

Deno.serve(observe.serve(createCalendarOAuthHandler({
  clients: calendarClientsFromEnv((n) => Deno.env.get(n)),
  // The SPA's calendar page, e.g. https://app.example.com/admin/account/calendar, registered with both apps.
  redirectUri: Deno.env.get('CALENDAR_REDIRECT_URL') ?? '',
  // Already secret and server-only; a rotation only fails flows started before it (states live minutes).
  pkceKey: env('SUPABASE_SERVICE_ROLE_KEY'),
  async userId(jwt) {
    const { data, error } = await admin.auth.getUser(jwt);
    return error ? null : data.user?.id ?? null;
  },
  async begin(jwt, orgId, provider) {
    const { data, error } = await asCaller(jwt).schema('api').rpc('begin_calendar_connect', { p_org_id: orgId, p_provider: provider });
    if (error) throw new DbError(error.message);
    return data as string;
  },
  async finish(state, userId, refreshToken) {
    const { data, error } = await admin.schema('api').rpc('finish_calendar_connect', { p_state: state, p_user_id: userId, p_refresh_token: refreshToken });
    if (error) throw new DbError(error.message);
    return data as string;
  },
  async credentials(id, userId) {
    const { data, error } = await admin.schema('api').rpc('calendar_credentials', { p_id: id, p_user_id: userId });
    if (error) throw new DbError(error.message);
    return (data ?? null) as never;
  },
  async disconnect(jwt, id) {
    const { error } = await asCaller(jwt).schema('api').rpc('disconnect_calendar', { p_id: id });
    if (error) throw new DbError(error.message);
  },
  log: observe.error,
})));
