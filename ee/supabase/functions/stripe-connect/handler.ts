// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// stripe-connect: the server-side steps of a business connecting its own Stripe account (Standard accounts,
// direct charges). Stripe redirects the admin back to the signed-in SPA, which posts here with the admin's own
// JWT, so the one-time state is checked against the user who started the flow (no login CSRF).
//
// POST (Authorization: Bearer <user JWT>)
//   { action: "start", org_id }         -> 200 { url }   send the admin to Stripe
//   { action: "finish", state, code }   -> 200 { ok: true, charges_enabled, currency }
//   { action: "disconnect", org_id }    -> 200 { ok: true }   revokes our access and switches payments off
//   400 invalid_input | 401 not_authenticated | 403 permission_denied | 404 not_found | 409 account_in_use
//   502 stripe_refused | 503 not_configured | other codes: the deployment's own refusal (api.begin_payment_connect)
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCOUNT = /^acct_[A-Za-z0-9]{8,64}$/;
const STATUS: Record<string, number> = {
  invalid_input: 400,
  not_authenticated: 401,
  permission_denied: 403,
  not_found: 404,
  account_in_use: 409,
};

export class DbError extends Error {}

export interface StripeConnectDeps {
  /** The platform's Connect client id (`ca_...`) and secret key; null leaves the feature unconfigured. */
  config: { clientId: string; secretKey: string; redirectUri: string; live: boolean } | null;
  userId(jwt: string): Promise<string | null>;
  /** api.begin_payment_connect as the caller. */
  begin(jwt: string, orgId: string): Promise<string>;
  /** api.consume_payment_connect_state as the caller: the org the state was minted for. */
  consume(jwt: string, state: string): Promise<string>;
  /** api.save_payment_account */
  save(orgId: string, account: string, chargesEnabled: boolean, currency: string): Promise<void>;
  /** api.payment_account_to_disconnect as the caller. */
  accountOf(jwt: string, orgId: string): Promise<string | null>;
  /** api.disconnect_payment_account */
  disconnected(account: string): Promise<void>;
  fetch?: typeof fetch;
  log?(line: string): void;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export function createStripeConnectHandler(deps: StripeConnectDeps): (req: Request) => Promise<Response> {
  const f = deps.fetch ?? fetch;
  const basic = (key: string) => `Basic ${btoa(`${key}:`)}`;
  const post = (url: string, key: string, form: Record<string, string>) =>
    f(url, {
      method: 'POST',
      headers: { Authorization: basic(key), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });

  return async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
    const cfg = deps.config;
    if (!cfg) return json(503, { error: 'not_configured' });
    // Like StripePaymentProvider: a live key only where the deployment says live payments are on.
    if (!cfg.live && !/^(sk|rk)_test_/.test(cfg.secretKey.trim())) return json(503, { error: 'not_configured' });
    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer /i, '');
    const uid = jwt ? await deps.userId(jwt) : null;
    if (!uid) return json(401, { error: 'not_authenticated' });

    let body: Record<string, unknown> | null = null;
    try {
      body = await req.json();
    } catch {
      /* falls through to invalid_input */
    }

    try {
      if (body?.action === 'start' && typeof body.org_id === 'string' && UUID.test(body.org_id)) {
        const state = await deps.begin(jwt, body.org_id);
        const q = new URLSearchParams({
          response_type: 'code',
          client_id: cfg.clientId,
          scope: 'read_write',
          state,
          redirect_uri: cfg.redirectUri,
        });
        return json(200, { url: `https://connect.stripe.com/oauth/authorize?${q}` });
      }
      if (
        body?.action === 'finish' &&
        typeof body.state === 'string' &&
        typeof body.code === 'string' &&
        body.state.length <= 200 &&
        body.code.length <= 500
      ) {
        const orgId = await deps.consume(jwt, body.state);
        const token = await post('https://connect.stripe.com/oauth/token', cfg.secretKey, {
          grant_type: 'authorization_code',
          code: body.code,
        });
        const granted = token.ok ? ((await token.json().catch(() => ({}))) as { stripe_user_id?: unknown }) : {};
        const account = typeof granted.stripe_user_id === 'string' ? granted.stripe_user_id : '';
        if (!ACCOUNT.test(account)) return json(502, { error: 'stripe_refused' });
        // Whether it can take charges and in which currency is Stripe's to say; ask it, don't trust the browser.
        const res = await f(`https://api.stripe.com/v1/accounts/${account}`, {
          headers: { Authorization: basic(cfg.secretKey) },
          signal: AbortSignal.timeout(15_000),
        });
        const acct = res.ok ? ((await res.json().catch(() => ({}))) as { charges_enabled?: unknown; default_currency?: unknown }) : {};
        const currency = typeof acct.default_currency === 'string' ? acct.default_currency.toLowerCase() : '';
        if (!/^[a-z]{3}$/.test(currency)) return json(502, { error: 'stripe_refused' });
        const chargesEnabled = acct.charges_enabled === true;
        await deps.save(orgId, account, chargesEnabled, currency);
        return json(200, { ok: true, charges_enabled: chargesEnabled, currency });
      }
      if (body?.action === 'disconnect' && typeof body.org_id === 'string' && UUID.test(body.org_id)) {
        const account = await deps.accountOf(jwt, body.org_id);
        if (!account) return json(200, { ok: true });
        const res = await post('https://connect.stripe.com/oauth/deauthorize', cfg.secretKey, {
          client_id: cfg.clientId,
          stripe_user_id: account,
        });
        // An account that already revoked us answers 4xx; either way ours is off.
        if (!res.ok && res.status >= 500) return json(502, { error: 'stripe_refused' });
        await deps.disconnected(account);
        return json(200, { ok: true });
      }
      return json(400, { error: 'invalid_input' });
    } catch (e) {
      if (e instanceof DbError) {
        const known = Object.keys(STATUS).find((k) => e.message.includes(k));
        // Any other database error is the deployment's own refusal code (snake_case): shown as such, 403.
        if (known) return json(STATUS[known]!, { error: known });
        if (/^[a-z][a-z0-9_]{0,63}$/.test(e.message)) return json(403, { error: e.message });
      }
      deps.log?.('stripe-connect failed');
      return json(500, { error: 'internal' });
    }
  };
}
