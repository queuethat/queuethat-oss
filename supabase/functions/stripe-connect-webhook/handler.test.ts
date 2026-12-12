// Run with `pnpm test:functions`.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { type ConnectWebhookDeps, createConnectWebhookHandler, type DisputeArgs } from './handler.ts';

const NOW = Date.parse('2026-12-12T12:00:00Z');
const SECRET = 'whsec_connect_current';
const OLD = 'whsec_connect_previous';
const ACCT = 'acct_1AbCdEfGhIjK';

function signed(event: object, secret = SECRET, at = NOW) {
  const body = JSON.stringify(event);
  const t = Math.floor(at / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return new Request('https://x.test/stripe-connect-webhook', {
    method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${v1}` }, body,
  });
}
const ev = (type: string, object: Record<string, unknown>, extra: Record<string, unknown> = { account: ACCT }) =>
  ({ id: `evt_${type}`, type, data: { object }, ...extra });

function setup(over: Partial<ConnectWebhookDeps> = {}) {
  const log = {
    recorded: [] as string[], applied: [] as Array<[string, unknown]>, disconnected: [] as string[],
    disputes: [] as DisputeArgs[], refreshed: [] as Array<[string, boolean, string]>, processed: [] as Array<[number, string | undefined]>,
  };
  const seen = new Set<string>();
  const handler = createConnectWebhookHandler({
    secrets: [SECRET, OLD],
    now: () => NOW,
    async record(key) { log.recorded.push(key); const dup = seen.has(key); seen.add(key); return { eventId: log.recorded.length, isDuplicate: dup }; },
    async markProcessed(id, error) { log.processed.push([id, error]); },
    async apply(account, e) { log.applied.push([account, e]); return 'applied'; },
    async disconnect(account) { log.disconnected.push(account); return 1; },
    async refresh(account, enabled, currency) { log.refreshed.push([account, enabled, currency]); return 1; },
    async dispute(d) { log.disputes.push(d); return 'recorded'; },
    ...over,
  });
  return { handler, log };
}

Deno.test('a bad, stale or missing signature writes nothing', async () => {
  const { handler, log } = setup();
  const e = ev('payment_intent.succeeded', { id: 'pi_1' });
  assert.equal((await handler(signed(e, 'whsec_other'))).status, 400);
  assert.equal((await handler(signed(e, SECRET, NOW - 301_000))).status, 400);
  assert.equal((await handler(new Request('https://x.test', { method: 'POST', body: JSON.stringify(e) }))).status, 400);
  assert.deepEqual(log.recorded, []);
  assert.deepEqual(log.applied, []);
});

Deno.test('only POST is accepted', async () => {
  const { handler } = setup();
  assert.equal((await handler(new Request('https://x.test', { method: 'GET' }))).status, 405);
});

Deno.test('a payment event is applied under the account that sent it', async () => {
  const { handler, log } = setup();
  const e = ev('payment_intent.succeeded', { id: 'pi_1', metadata: { org_id: '6f1c1f0e-8d5a-4c55-9a1e-2b9f3c4d5e6f' } });
  assert.equal((await handler(signed(e))).status, 200);
  assert.equal(log.applied.length, 1);
  assert.equal(log.applied[0]![0], ACCT);
  assert.deepEqual(log.applied[0]![1], {
    type: 'succeeded', objectId: 'pi_1', metaOrg: '6f1c1f0e-8d5a-4c55-9a1e-2b9f3c4d5e6f',
    amountMinor: null, customerId: null, paymentMethodId: null,
  });
  assert.deepEqual(log.processed, [[1, undefined]]);
});

Deno.test('the account comes from the signed event, never from the object', async () => {
  const { handler, log } = setup();
  await handler(signed(ev('payment_intent.succeeded', { id: 'pi_1', account: 'acct_1Forged0000', metadata: { account: 'acct_1Forged0000' } })));
  assert.equal(log.applied[0]![0], ACCT);
});

Deno.test('an event without a connected account, or with a malformed one, is acknowledged and ignored', async () => {
  const { handler, log } = setup();
  assert.equal((await handler(signed(ev('payment_intent.succeeded', { id: 'pi_1' }, {})))).status, 200);
  assert.equal((await handler(signed(ev('payment_intent.succeeded', { id: 'pi_1' }, { account: 'sk_live_x' })))).status, 200);
  assert.deepEqual(log.recorded, []);
});

Deno.test('event types we do not act on are acknowledged without a write', async () => {
  const { handler, log } = setup();
  assert.equal((await handler(signed(ev('customer.created', { id: 'cus_1' })))).status, 200);
  assert.deepEqual(log.recorded, []);
});

Deno.test('a secret still in rotation verifies', async () => {
  const { handler, log } = setup();
  assert.equal((await handler(signed(ev('payment_intent.canceled', { id: 'pi_1' }), OLD))).status, 200);
  assert.equal(log.applied.length, 1);
});

Deno.test('revoking access switches the account off', async () => {
  const { handler, log } = setup();
  await handler(signed(ev('account.application.deauthorized', { id: 'ca_1', object: 'application' })));
  assert.deepEqual(log.disconnected, [ACCT]);
});

Deno.test('a dispute is recorded with its codes only', async () => {
  const { handler, log } = setup();
  await handler(signed(ev('charge.dispute.created', {
    id: 'dp_1', payment_intent: 'pi_1', amount: 2500, reason: 'fraudulent', status: 'needs_response',
    evidence: { customer_name: 'Ada' },
  })));
  assert.deepEqual(log.disputes, [{ account: ACCT, disputeId: 'dp_1', intentId: 'pi_1', amountMinor: 2500, reason: 'fraudulent', status: 'needs_response' }]);
});

Deno.test('a failure while applying answers 500, leaves no event row, and the retry applies it', async () => {
  let fail = true;
  const { handler, log } = setup({
    async apply(account, e) { if (fail) throw new Error('apply_connect_event'); log.applied.push([account, e]); return 'applied'; },
  });
  const e = ev('payment_intent.succeeded', { id: 'pi_1' });
  assert.equal((await handler(signed(e))).status, 500);
  assert.deepEqual(log.recorded, []);
  fail = false;
  assert.equal((await handler(signed(e))).status, 200);
  assert.equal(log.applied.length, 1);
  assert.deepEqual(log.recorded, ['evt_payment_intent.succeeded']);
});

Deno.test('a replay of an applied event applies idempotently and writes no second audit row', async () => {
  const { handler, log } = setup();
  const e = ev('payment_intent.succeeded', { id: 'pi_1' });
  await handler(signed(e));
  await handler(signed(e));
  assert.equal(log.processed.length, 1);
});

Deno.test('a body over the cap is refused even when streamed without a length', async () => {
  const { handler } = setup();
  const big = new Request('https://x.test', { method: 'POST', body: 'x'.repeat(1024 * 1024 + 1) });
  big.headers.delete('content-length');
  assert.equal((await handler(big)).status, 413);
});

Deno.test('account.updated refreshes whether the account can take charges, for the sending account only', async () => {
  const { handler, log } = setup();
  await handler(signed(ev('account.updated', { id: 'acct_1Forged0000', charges_enabled: true, default_currency: 'CAD' })));
  await handler(signed(ev('account.updated', { id: ACCT, charges_enabled: false, default_currency: 'nonsense1' })));
  assert.deepEqual(log.refreshed, [[ACCT, true, 'cad']]);
});
