import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';
import { expect, test } from './fixtures.ts';
import { ownerOfNewBusiness, restAs } from './support/accounts.ts';
import { supabaseEnv } from './support/env.ts';
import { withPublicJoin } from './support/public-join.ts';

const ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:55322/postgres';

// #276: a location that turns on review requests shows a served guest a link to its review page.
test.use({ staffUser: null });

test('a served guest sees the review link; only allowlisted review sites save', async ({
  devices,
}) => {
  const { guest } = devices;
  const { email, slug } = await ownerOfNewBusiness();
  const [location] = (await (
    await restAs(email, `locations?slug=eq.${slug}&select=id,org_id`)
  ).json()) as { id: string; org_id: string }[];
  const reviewUrl = 'https://search.google.com/local/writereview?placeid=ChIJtest123';

  const rejected = await restAs(email, `locations?id=eq.${location!.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ review_request_enabled: true, review_url: 'https://evil.example/r' }),
  });
  expect(rejected.ok).toBe(false);
  const saved = await restAs(email, `locations?id=eq.${location!.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      review_request_enabled: true,
      review_url: reviewUrl,
      review_delay_minutes: 15,
    }),
  });
  expect(saved.ok, await saved.clone().text()).toBe(true);

  const env = supabaseEnv();
  const service = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const made = await service.schema('app').from('queues').insert({
    org_id: location!.org_id,
    location_id: location!.id,
    name: 'Front desk',
    ticket_prefix: 'FD',
  });
  expect(made.error).toBeNull();

  await withPublicJoin(guest, 'dev');
  await guest.goto(`/q/${slug}`);
  await guest.getByLabel('First name').fill('Robin');
  await guest.getByRole('button', { name: 'Join the queue' }).click();
  await expect(guest).toHaveURL(/\/v\/[\w-]+$/);
  await expect(guest.getByRole('link', { name: 'Leave us a review' })).toHaveCount(0);

  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      const [visit] = await tx<{ id: string }[]>`
        select id from app.visits where location_id = ${location!.id} order by joined_at desc limit 1`;
      const id = visit!.id;
      await tx`select private.set_actor('system', null, 'call')`;
      await tx`update app.visits set status = 'called', called_at = now() where id = ${id}`;
      await tx`select private.set_actor('system', null, 'start')`;
      await tx`update app.visits set status = 'serving', serving_at = now() where id = ${id}`;
      await tx`select private.set_actor('system', null, 'complete')`;
      await tx`update app.visits set status = 'served', finished_at = now() where id = ${id}`;
    });
  } finally {
    await sql.end();
  }

  await guest.reload();
  const link = guest.getByRole('link', { name: 'Leave us a review' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', reviewUrl);
  await expect(link).toHaveAttribute('rel', /noopener/);
});
