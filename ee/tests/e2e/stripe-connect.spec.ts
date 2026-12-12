// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { createClient } from '@supabase/supabase-js';
import { demo } from '../../../tests/fixtures/demo.ts';
import { expect, expectNoSeriousA11yViolations, test } from '../../../tests/e2e/fixtures.ts';
import { supabaseEnv } from '../../../tests/e2e/support/env.ts';

// Connecting a Stripe account in the browser. Stripe and the stripe-connect function are never contacted:
// the test plays the function's answers and writes what the function's database calls would have written.
// The OAuth protocol, state rules and role checks are covered by the function's Deno tests and pgTAP.

const { url, serviceRoleKey } = supabaseEnv();
const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false } });
const settings = () => admin.schema('app').from('provider_settings');
const ACCOUNT = 'acct_1E2eTestAccount';

test.describe.configure({ mode: 'serial' });
test.use({ staffUser: 'owner' });
let saved: Record<string, unknown> | null = null;

test.beforeAll(async () => {
  const { data } = await settings()
    .select('*')
    .eq('org_id', demo.orgId)
    .eq('channel', 'payments')
    .maybeSingle();
  saved = data;
  await settings().delete().eq('org_id', demo.orgId).eq('channel', 'payments');
});
test.afterAll(async () => {
  await settings().delete().eq('org_id', demo.orgId).eq('channel', 'payments');
  if (saved) await settings().insert(saved);
});

test('connect round trip, then disconnect', async ({ devices }) => {
  const { staff } = devices;
  await staff.route('**/functions/v1/stripe-connect', async (route) => {
    const body = route.request().postDataJSON() as { action: string };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204 });
    if (body.action === 'start') {
      const back = `${new URL(staff.url()).origin}/admin/x/stripe-connect?code=ac_e2e&state=st_e2e`;
      return route.fulfill({ json: { url: back } });
    }
    if (body.action === 'finish') {
      await settings().upsert(
        {
          org_id: demo.orgId,
          channel: 'payments',
          provider: 'stripe',
          mode: 'own',
          config: { charges_enabled: true, currency: 'cad' },
          stripe_account: ACCOUNT,
          enabled: true,
          verified_at: new Date().toISOString(),
        },
        { onConflict: 'org_id,channel' },
      );
      return route.fulfill({ json: { ok: true, charges_enabled: true, currency: 'cad' } });
    }
    await admin.schema('api').rpc('disconnect_payment_account', { p_account: ACCOUNT });
    return route.fulfill({ json: { ok: true } });
  });

  await staff.goto('/admin/x/stripe-connect');
  const card = staff.getByTestId('stripe-connect');
  await expect(card.getByText('Not connected')).toBeVisible();
  await expectNoSeriousA11yViolations(staff);

  await card.getByRole('button', { name: 'Connect Stripe' }).click();
  await expect(card.getByText('Connected', { exact: true })).toBeVisible();
  expect(staff.url()).not.toContain('code=');
  await expect(card.getByText(/in CAD/)).toBeVisible();

  await card.getByRole('button', { name: 'Disconnect' }).click();
  await staff.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  await expect(card.getByText('Disconnected')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Connect again' })).toBeVisible();
});
