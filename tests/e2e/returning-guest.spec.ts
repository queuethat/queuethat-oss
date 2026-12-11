import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { isPhoneApp, openQueue, pickRowAction } from './support/console.ts';
import { supabaseEnv } from './support/env.ts';
import { freshQueue } from './support/queues.ts';
import { testUsers } from './support/users.ts';

// #279: staff recognise returning guests. A staff add links in the database; an online join with a
// guest-list number is offered as "Possibly …?" until staff confirm it.

function randomPhone() {
  const pick = 200 + Math.floor(Math.random() * 800);
  const exchange = pick % 100 === 11 ? pick + 1 : pick; // N11 exchanges aren't numbers
  const line = String(Math.floor(Math.random() * 10_000)).padStart(4, '0');
  return { typed: `+1 415 ${exchange} ${line}`, e164: `+1415${exchange}${line}` };
}

/** One finished visit for `phone`: staff add it, then call, start and complete it. */
async function servedVisit(queueId: string, name: string, phone: string) {
  const env = supabaseEnv();
  const client = createClient(env.url, env.anonKey, { auth: { persistSession: false } });
  const { error: signInError } = await client.auth.signInWithPassword(testUsers.staff);
  if (signInError) throw signInError;
  const api = client.schema('api');
  const added = await api.rpc('staff_add_visit', {
    p_queue_id: queueId,
    p_service_id: null as unknown as string,
    p_name: name,
    p_phone_e164: phone,
    p_party_size: 1,
    p_idempotency_key: randomUUID(),
  });
  if (added.error) throw added.error;
  let visit = added.data as { id: string; version: number };
  for (const action of ['call', 'start', 'complete'] as const) {
    const next = await api.rpc('transition_visit', {
      p_visit_id: visit.id,
      p_action: action,
      p_expected_version: visit.version,
      p_idempotency_key: randomUUID(),
    });
    if (next.error) throw next.error;
    visit = next.data as { id: string; version: number };
  }
}

/** An online join that typed `phone`, as a guest's phone would send it. */
async function onlineJoin(queueId: string, name: string, phone: string) {
  const { url, anonKey } = supabaseEnv();
  const response = await fetch(`${url}/rest/v1/rpc/join_queue`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      authorization: `Bearer ${anonKey}`,
      'content-type': 'application/json',
      'content-profile': 'api',
    },
    body: JSON.stringify({
      p_queue_id: queueId,
      p_service_id: null,
      p_name: name,
      p_phone_e164: phone,
      p_email: null,
      p_party_size: 1,
      p_locale: 'en',
      p_idempotency_key: randomUUID(),
      p_device_key: randomUUID().replaceAll('-', ''),
    }),
  });
  expect(response.ok, await response.clone().text()).toBe(true);
}

test('AC1-AC3: an online regular is offered as a possible match, staff link it, add guest knows the number', async ({
  devices,
}) => {
  const { staff } = devices;
  const queue = await freshQueue();
  const name = `Regular ${randomUUID().slice(0, 6)}`;
  const phone = randomPhone();
  await servedVisit(queue.id, name, phone.e164);
  await onlineJoin(queue.id, 'R', phone.e164);
  await openQueue(staff, queue.id);

  const row = staff.getByTestId('section-waiting').getByTestId('visit').first();
  if (isPhoneApp(staff)) await row.getByRole('button', { name: /^R/ }).click();
  else await pickRowAction(row, 'Details');
  const sheet = staff.getByRole('dialog', { name: /^Details for / });
  const card = sheet.getByTestId('guest-recall');
  await expect(card).toContainText(`Possibly ${name}?`);
  await expect(card).toContainText('1 past visit.');
  await expectNoSeriousA11yViolations(staff);
  await card.getByRole('button', { name: `Yes, it's ${name}` }).click();
  await expect(card).toContainText(`Returning guest: ${name}`);
  await expect(card.getByRole('button', { name: /Yes, it's/ })).toHaveCount(0);
  await staff.keyboard.press('Escape');

  // Add guest: a whole number that is on the guest list offers the saved name.
  await staff.getByRole('button', { name: 'Add guest' }).first().click();
  await staff.getByLabel('Mobile number (optional)').fill(phone.typed);
  const match = staff.getByTestId('phone-match');
  await expect(match).toContainText(`On your guest list: ${name}, 2 visits.`);
  await match.getByRole('button', { name: `Use name ${name}` }).click();
  await expect(staff.getByLabel('Name (optional)')).toHaveValue(name);
});
