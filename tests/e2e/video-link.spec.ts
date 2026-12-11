import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';
import { expect, test } from './fixtures.ts';
import { ownerOfNewBusiness, restAs } from './support/accounts.ts';
import { supabaseEnv } from './support/env.ts';
import { withPublicJoin } from './support/public-join.ts';

const ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:55322/postgres';

// #277: a service with a meeting link gives a called guest a "Join video call" button.
test.use({ staffUser: null });

test('a called guest of a video service gets the join button', async ({ devices }) => {
  const { guest } = devices;
  const { email, slug } = await ownerOfNewBusiness();
  const [location] = (await (
    await restAs(email, `locations?slug=eq.${slug}&select=id,org_id`)
  ).json()) as { id: string; org_id: string }[];
  const link = 'https://meet.google.com/abc-defg-hij';

  const env = supabaseEnv();
  const service = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const made = await service.schema('app').from('queues').insert({
    org_id: location!.org_id,
    location_id: location!.id,
    name: 'Advising',
    ticket_prefix: 'AD',
  });
  expect(made.error).toBeNull();
  const created = await restAs(email, 'services', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      org_id: location!.org_id,
      location_id: location!.id,
      name: 'Video advising',
      expected_minutes: 15,
      video_link: link,
    }),
  });
  expect(created.ok, await created.clone().text()).toBe(true);
  const [svc] = (await created.json()) as { id: string }[];
  const refused = await restAs(email, `services?id=eq.${svc!.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ video_link: 'https://evil.example/j/1' }),
  });
  expect(refused.ok).toBe(false);
  expect(await refused.text()).toContain('video_link_invalid');

  await withPublicJoin(guest, 'dev');
  await guest.goto(`/q/${slug}`);
  await guest.getByLabel('First name').fill('Robin');
  await guest.getByRole('button', { name: 'Join the queue' }).click();
  await expect(guest).toHaveURL(/\/v\/[\w-]+$/);
  const join = guest.getByRole('link', { name: 'Join video call' });
  await expect(join).toHaveCount(0);

  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      const [visit] = await tx<{ id: string }[]>`
        select id from app.visits where location_id = ${location!.id} order by joined_at desc limit 1`;
      await tx`select private.set_actor('system', null)`;
      await tx`update app.visits set service_id = ${svc!.id} where id = ${visit!.id}`;
      await tx`select private.set_actor('system', null, 'call')`;
      await tx`update app.visits set status = 'called', called_at = now(), call_count = call_count + 1
               where id = ${visit!.id}`;
    });
  } finally {
    await sql.end();
  }

  await guest.reload();
  await expect(join.first()).toBeVisible();
  await expect(join.first()).toHaveAttribute('href', link);
  await expect(join.first()).toHaveAttribute('rel', /noopener/);
});
