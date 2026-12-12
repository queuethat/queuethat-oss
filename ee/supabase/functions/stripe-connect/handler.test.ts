// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Run with `pnpm test:functions`.
import assert from 'node:assert/strict';
import { createStripeConnectHandler, DbError, type StripeConnectDeps } from './handler.ts';

const ORG = '6f1c1f0e-8d5a-4c55-9a1e-2b9f3c4d5e6f';
const ACCT = 'acct_1AbCdEfGhIjK';
const CONFIG = { clientId: 'ca_test_1', secretKey: 'sk_test_1', redirectUri: 'https://app.example.test/admin/stripe-connect', live: false };

function setup(over: Partial<StripeConnectDeps> = {}, stripe: (url: string, init?: RequestInit) => Response = () => new Response('{}', { status: 400 })) {
  const calls: Array<{ url: string; auth: string | null; body: string }> = [];
  const saved: unknown[][] = [];
  const disconnected: string[] = [];
  const handler = createStripeConnectHandler({
    config: CONFIG,
    async userId(jwt) { return jwt === 'good' ? 'user-1' : null; },
    async begin(_jwt, orgId) { if (orgId !== ORG) throw new DbError('not_found'); return 'state-1'; },
    async consume(state, userId) { if (state !== 'state-1' || userId !== 'user-1') throw new DbError('not_found'); return ORG; },
    async save(...a) { saved.push(a); },
    async accountOf() { return ACCT; },
    async disconnected(a) { disconnected.push(a); },
    fetch: ((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization'), body: String(init?.body ?? '') });
      return Promise.resolve(stripe(String(url), init));
    }) as typeof fetch,
    ...over,
  });
  return { handler, calls, saved, disconnected };
}
const post = (body: unknown, jwt = 'good') =>
  new Request('https://x.test/stripe-connect', { method: 'POST', headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const stripeOk = (url: string) =>
  url.endsWith('/oauth/token') ? Response.json({ stripe_user_id: ACCT })
  : url.includes('/v1/accounts/') ? Response.json({ charges_enabled: true, default_currency: 'CAD' })
  : Response.json({ stripe_user_id: ACCT });

Deno.test('start returns the Stripe authorize URL with our state and redirect', async () => {
  const { handler } = setup();
  const res = await handler(post({ action: 'start', org_id: ORG }));
  assert.equal(res.status, 200);
  const url = new URL((await res.json()).url);
  assert.equal(url.origin + url.pathname, 'https://connect.stripe.com/oauth/authorize');
  assert.equal(url.searchParams.get('state'), 'state-1');
  assert.equal(url.searchParams.get('client_id'), 'ca_test_1');
  assert.equal(url.searchParams.get('redirect_uri'), CONFIG.redirectUri);
});

Deno.test('callers without a valid session, and unconfigured deployments, are refused', async () => {
  assert.equal((await setup().handler(post({ action: 'start', org_id: ORG }, 'bad'))).status, 401);
  assert.equal((await setup({ config: null }).handler(post({ action: 'start', org_id: ORG }))).status, 503);
  assert.equal((await setup({ config: { ...CONFIG, secretKey: 'sk_live_1' } }).handler(post({ action: 'start', org_id: ORG }))).status, 503);
});

Deno.test('finish exchanges the code, asks Stripe about the account, and saves what Stripe said', async () => {
  const { handler, calls, saved } = setup({}, stripeOk);
  const res = await handler(post({ action: 'finish', state: 'state-1', code: 'ac_123' }));
  assert.deepEqual(await res.json(), { ok: true, charges_enabled: true, currency: 'cad' });
  assert.deepEqual(saved, [[ORG, ACCT, true, 'cad']]);
  assert.equal(calls[0]!.auth, `Basic ${btoa('sk_test_1:')}`);
  assert.match(calls[0]!.body, /grant_type=authorization_code/);
});

Deno.test('finish with a bad state does not reach Stripe', async () => {
  const { handler, calls } = setup({}, stripeOk);
  assert.equal((await handler(post({ action: 'finish', state: 'other', code: 'ac_1' }))).status, 404);
  assert.deepEqual(calls, []);
});

Deno.test('finish when Stripe refuses the code saves nothing', async () => {
  const { handler, saved } = setup({}, () => new Response('{}', { status: 400 }));
  assert.equal((await handler(post({ action: 'finish', state: 'state-1', code: 'ac_1' }))).status, 502);
  assert.deepEqual(saved, []);
});

Deno.test('an account another org holds is a 409; a deployment refusal reaches the caller', async () => {
  const inUse = setup({ async save() { throw new DbError('account_in_use'); } }, stripeOk);
  assert.equal((await inUse.handler(post({ action: 'finish', state: 'state-1', code: 'ac_1' }))).status, 409);
  const refused = setup({ async begin() { throw new DbError('plan_required'); } });
  const res = await refused.handler(post({ action: 'start', org_id: ORG }));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'plan_required' });
});

Deno.test('disconnect revokes our access at Stripe, then switches payments off', async () => {
  const { handler, calls, disconnected } = setup({}, stripeOk);
  assert.equal((await handler(post({ action: 'disconnect', org_id: ORG }))).status, 200);
  assert.match(calls[0]!.url, /oauth\/deauthorize$/);
  assert.match(calls[0]!.body, /client_id=ca_test_1/);
  assert.deepEqual(disconnected, [ACCT]);
});

Deno.test('disconnect with no account connected does nothing', async () => {
  const { handler, calls } = setup({ async accountOf() { return null; } });
  assert.equal((await handler(post({ action: 'disconnect', org_id: ORG }))).status, 200);
  assert.deepEqual(calls, []);
});
