// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// stripe-connect entry point. The logic and its contract are in handler.ts. verify_jwt stays on
// (supabase/config.toml): only signed-in users get this far, and the database then decides whether they may connect.
import { createClient } from '@supabase/supabase-js';
import { createObserver } from '../../../../supabase/functions/_shared/observe.ts';
import { createStripeConnectHandler, DbError } from './handler.ts';

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const observe = createObserver('stripe-connect', Deno.env.get('SENTRY_DSN'));
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), noSession);
const asCaller = (jwt: string) =>
  createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), { ...noSession, global: { headers: { Authorization: `Bearer ${jwt}` } } });
const clientId = Deno.env.get('STRIPE_CONNECT_CLIENT_ID');
const secretKey = Deno.env.get('STRIPE_SECRET_KEY');

async function rpc<T>(call: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await call;
  if (error) throw new DbError(error.message);
  return data as T;
}

Deno.serve(observe.serve(createStripeConnectHandler({
  config: clientId && secretKey
    ? { clientId, secretKey, redirectUri: `${env('PUBLIC_URL').replace(/\/+$/, '')}/admin/stripe-connect`, live: Deno.env.get('PAYMENTS_LIVE') === 'true' }
    : null,
  async userId(jwt) {
    const { data, error } = await admin.auth.getUser(jwt);
    return error ? null : data.user?.id ?? null;
  },
  begin: (jwt, orgId) => rpc<string>(asCaller(jwt).schema('api').rpc('begin_payment_connect', { p_org_id: orgId })),
  consume: (state, userId) => rpc<string>(admin.schema('api').rpc('consume_payment_connect_state', { p_state: state, p_user_id: userId })),
  async save(orgId, account, chargesEnabled, currency) {
    await rpc(admin.schema('api').rpc('save_payment_account', { p_org_id: orgId, p_account: account, p_charges_enabled: chargesEnabled, p_currency: currency }));
  },
  accountOf: (orgId, userId) => rpc<string | null>(admin.schema('api').rpc('payment_account_to_disconnect', { p_org_id: orgId, p_user_id: userId })),
  async disconnected(account) {
    await rpc(admin.schema('api').rpc('disconnect_payment_account', { p_account: account }));
  },
  log: observe.error,
})));
