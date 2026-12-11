import { randomUUID } from 'node:crypto';
import { expect, expectNoSeriousA11yViolations, LIVE_TIMEOUT_MS, test } from './fixtures.ts';
import { supabaseEnv } from './support/env.ts';
import { freshQueue } from './support/queues.ts';
import { testUsers } from './support/users.ts';

// #274: a guest whose job was dropped off sees progress steps instead of a place in line, and a
// full-screen ready alert when staff mark it ready.
const { url, anonKey } = supabaseEnv();

async function staffToken(): Promise<string> {
  const response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: anonKey, 'content-type': 'application/json' },
    body: JSON.stringify(testUsers.staff),
  });
  return ((await response.json()) as { access_token: string }).access_token;
}

async function call<T>(path: string, init: RequestInit, bearer: string, profile = 'api') {
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: anonKey,
      authorization: `Bearer ${bearer}`,
      'content-type': 'application/json',
      'content-profile': profile,
      'accept-profile': profile,
    },
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

test('a job shows progress steps, then a ready alert', async ({ devices }) => {
  const { guest } = devices;
  const bearer = await staffToken();
  const queue = await freshQueue({ kind: 'jobs' });
  const joined = await call<{ token: string }>(
    'rpc/join_queue',
    {
      method: 'POST',
      body: JSON.stringify({
        p_queue_id: queue.id,
        p_service_id: null,
        p_name: 'Drop Dee',
        p_phone_e164: null,
        p_email: null,
        p_party_size: 1,
        p_locale: 'en',
        p_idempotency_key: randomUUID(),
        p_device_key: randomUUID().replaceAll('-', ''),
      }),
    },
    bearer,
  );
  const [visit] = await call<{ id: string; version: number }[]>(
    `staff_visits?queue_id=eq.${queue.id}&select=id,version`,
    { method: 'GET' },
    bearer,
    'app',
  );
  const act = (action: string, version: number) =>
    call(
      'rpc/transition_visit',
      {
        method: 'POST',
        body: JSON.stringify({
          p_visit_id: visit!.id,
          p_action: action,
          p_expected_version: version,
          p_idempotency_key: randomUUID(),
        }),
      },
      bearer,
    );

  await guest.goto(`/v/${joined.token}`);
  await expect(guest.locator('[data-state="live"]')).toBeVisible({ timeout: LIVE_TIMEOUT_MS });
  await expect(guest.getByTestId('position')).toHaveCount(0);
  await expect(guest.getByTestId('job-step-dropped_off')).toHaveAttribute('aria-current', 'step');
  await expectNoSeriousA11yViolations(guest);

  await act('work', visit!.version);
  await expect(guest.getByTestId('job-step-in_progress')).toHaveAttribute('aria-current', 'step', {
    timeout: LIVE_TIMEOUT_MS,
  });
  await expect(guest.getByTestId('called-takeover')).toHaveCount(0);

  await act('ready', visit!.version + 1);
  const takeover = guest.getByTestId('called-takeover');
  await expect(takeover).toBeVisible({ timeout: LIVE_TIMEOUT_MS });
  await expect(takeover).toContainText('Your order is ready');
  await expectNoSeriousA11yViolations(guest);
});
