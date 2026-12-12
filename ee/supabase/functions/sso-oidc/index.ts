// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// sso-oidc entry point. The logic and its contract are in handler.ts. verify_jwt is off (supabase/config.toml):
// the browser arrives from the sign-in page and from the identity provider without a session.
import { createClient } from '@supabase/supabase-js';
import { createObserver } from '../../../../supabase/functions/_shared/observe.ts';
import { DbError, createSsoHandler } from './handler.ts';
import { createSafeFetch } from './safe-fetch.ts';

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const observe = createObserver('sso-oidc', Deno.env.get('SENTRY_DSN'));
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), noSession);
const api = admin.schema('api');
const net = createSafeFetch({
  allowInsecureLocal: Deno.env.get('SSO_ALLOW_INSECURE_LOCAL') === 'true',
  async resolve(host) {
    const [a, aaaa] = await Promise.allSettled([Deno.resolveDns(host, 'A'), Deno.resolveDns(host, 'AAAA')]);
    return [...(a.status === 'fulfilled' ? a.value : []), ...(aaaa.status === 'fulfilled' ? aaaa.value : [])];
  },
});
const ipHeader = Deno.env.get('SSO_CLIENT_IP_HEADER') ?? 'x-real-ip';

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await api.rpc(name, args);
  if (error) throw new DbError(error.message);
  return data as T;
}

Deno.serve(observe.serve(createSsoHandler({
  cookieName: env('SSO_REDIRECT_URI').startsWith('https:') ? '__Host-sso' : 'sso',
  appUrl: env('SSO_APP_URL').replace(/\/+$/, ''),
  redirectUri: env('SSO_REDIRECT_URI'),
  // Already secret and server-only; a rotation only fails sign-ins started before it (states live minutes).
  pkceKey: Deno.env.get('SSO_PKCE_KEY') ?? env('SUPABASE_SERVICE_ROLE_KEY'),
  getJson: net.getJson,
  postForm: net.postForm,
  async find(domain, orgId) {
    const rows = await rpc<{ org_id: string; issuer: string; client_id: string; client_secret: string }[]>('sso_find', { p_domain: domain, p_org_id: orgId });
    return rows[0] ?? null;
  },
  begin: (orgId, binding) => rpc('sso_begin', { p_org_id: orgId, p_binding: binding }),
  async takeState(state, binding) {
    const rows = await rpc<{ org_id: string; nonce: string | null }[]>('sso_take_state', { p_state: state, p_binding: binding });
    return rows[0] ?? null;
  },
  complete: (a) => rpc('sso_complete', {
    p_org_id: a.orgId, p_issuer: a.issuer, p_subject: a.subject, p_email: a.email,
    p_email_verified: a.emailVerified, p_new_user_id: a.newUserId,
  }),
  async createUser(email) {
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error || !data.user) throw new Error('create_user');
    return data.user.id;
  },
  async magicToken(email) {
    const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email });
    if (error || !data.properties?.hashed_token) throw new Error('generate_link');
    return data.properties.hashed_token;
  },
  async ownerClaims(jwt, orgId, domain) {
    const caller = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), { ...noSession, global: { headers: { Authorization: `Bearer ${jwt}` } } });
    const { error } = await caller.schema('api').rpc('add_sso_domain', { p_org_id: orgId, p_domain: domain });
    if (error) throw new DbError(error.message);
  },
  async lookupTxt(name) {
    return (await Deno.resolveDns(name, 'TXT')).map((chunks) => chunks.join(''));
  },
  verifyDomain: (orgId, domain, values) => rpc<boolean>('sso_verify_domain', { p_org_id: orgId, p_domain: domain, p_txt_values: values }),
  async hit(key, limit, windowSeconds) {
    // Fail closed: if the limiter is down we cannot tell a flood from a sign-in.
    const { data, error } = await api.rpc('hit_rate_limit', { p_key: key, p_limit: limit, p_window_seconds: windowSeconds });
    if (error || typeof data !== 'boolean') throw new Error('hit_rate_limit');
    return data;
  },
  async clientKey(req) {
    const ip = req.headers.get(ipHeader)?.split(',')[0]?.trim() || 'unknown';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${ip}|${env('SUPABASE_SERVICE_ROLE_KEY')}`));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  },
  log: (line, cause) => observe.error(line, cause),
})));
