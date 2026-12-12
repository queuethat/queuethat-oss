// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// calendar-push entry point. The logic and its contract are in handler.ts.
// verify_jwt is off (supabase/config.toml): Google and Microsoft call it without a JWT; the channel
// token is the credential, checked by api.calendar_push.
import { createClient } from '@supabase/supabase-js';
import { logInfo } from '../../../../supabase/functions/_shared/log.ts';
import { createCalendarPushHandler } from './handler.ts';

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const api = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
}).schema('api');

Deno.serve(createCalendarPushHandler({
  async push(channelId, token) {
    const { data, error } = await api.rpc('calendar_push', { p_channel_id: channelId, p_token: token });
    if (error) throw new Error('calendar_push');
    return data === true;
  },
  log: (line) => logInfo(line),
}));
