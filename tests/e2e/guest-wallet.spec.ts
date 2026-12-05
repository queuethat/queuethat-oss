import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures.ts';
import { supabaseEnv } from './support/env.ts';
import { freshQueue } from './support/queues.ts';

// W4 (#213): "Add to Apple Wallet" on the status page. Only an iPhone shows it, and only on a
// deployment that runs the wallet-pass function (WALLET_PASS_URL in config.js). Whether Safari then
// opens its Wallet sheet needs a real device and the Pass Type ID certificate (docs/ops/wallet-pass.md).

const { url, anonKey } = supabaseEnv();
const WALLET = 'https://wallet.example.test/functions/v1/wallet-pass';

async function join(queueId: string): Promise<string> {
  const response = await fetch(`${url}/rest/v1/rpc/join_queue`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      authorization: `Bearer ${anonKey}`,
      'content-type': 'application/json',
      'content-profile': 'api',
      'accept-profile': 'api',
    },
    body: JSON.stringify({
      p_queue_id: queueId,
      p_service_id: null,
      p_name: 'Wanda',
      p_phone_e164: null,
      p_email: null,
      p_party_size: 1,
      p_locale: 'en',
      p_idempotency_key: randomUUID(),
      p_device_key: randomUUID().replaceAll('-', ''),
    }),
  });
  return ((await response.json()) as { token: string }).token;
}

test('AC1: an iPhone posts the token to the wallet-pass function; no other device shows the button', async ({
  devices,
}, testInfo) => {
  const { guest } = devices;
  const queue = await freshQueue();
  const token = await join(queue.id);
  await guest.route('**/config.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `window.__APP_CONFIG__ = { WALLET_PASS_URL: ${JSON.stringify(WALLET)} };`,
    }),
  );
  await guest.goto(`/v/${token}`);
  await expect(guest.getByTestId('ticket')).toBeVisible();
  const button = guest.getByRole('button', { name: 'Add to Apple Wallet' });
  if (testInfo.project.name !== 'iphone') {
    await expect(button).toHaveCount(0);
    return;
  }

  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(48);
  const request = guest.waitForRequest(`${WALLET}/issue`);
  await guest.route(`${WALLET}/issue`, (route) =>
    route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }),
  );
  await button.click();
  const sent = await request;
  expect(sent.method()).toBe('POST');
  expect(sent.url()).not.toContain(token);
  expect(sent.postData()).toContain(`token=${token}`);
});
