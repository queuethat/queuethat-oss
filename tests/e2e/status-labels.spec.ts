import { expect, test } from './fixtures.ts';
import { ownerOfNewBusiness, restAs } from './support/accounts.ts';
import { createClient } from '@supabase/supabase-js';
import { supabaseEnv } from './support/env.ts';
import { withPublicJoin } from './support/public-join.ts';

// #273: a location renames what its guests see for each visit state; other states keep defaults.
test.use({ staffUser: null });

test("a guest sees the location's own word for their state, in their language", async ({
  devices,
}) => {
  const { guest } = devices;
  const { email, slug } = await ownerOfNewBusiness();
  const [location] = (await (
    await restAs(email, `locations?slug=eq.${slug}&select=id`)
  ).json()) as {
    id: string;
  }[];
  const saved = await restAs(email, `locations?id=eq.${location!.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      status_labels: { waiting: { en: 'Parked and waiting', es: 'Esperando en el coche' } },
    }),
  });
  expect(saved.ok, await saved.clone().text()).toBe(true);
  const rejected = await restAs(email, `locations?id=eq.${location!.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status_labels: { waiting: { en: '{{ticket}}' } } }),
  });
  expect(rejected.ok).toBe(false);
  // The admin editor maps this error to its own message by the constraint name.
  expect(await rejected.text()).toContain('locations_status_labels_check');

  // A new business has no line yet: give it one with the service role.
  const env = supabaseEnv();
  const service = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const [loc] = (await (
    await restAs(email, `locations?id=eq.${location!.id}&select=org_id`)
  ).json()) as { org_id: string }[];
  const made = await service.schema('app').from('queues').insert({
    org_id: loc!.org_id,
    location_id: location!.id,
    name: 'Drive-up',
    ticket_prefix: 'DU',
  });
  expect(made.error).toBeNull();

  await withPublicJoin(guest, 'dev');
  await guest.goto(`/q/${slug}`);
  await guest.getByLabel('First name').fill('Dana');
  await guest.getByRole('button', { name: 'Join the queue' }).click();
  await expect(guest).toHaveURL(/\/v\/[\w-]+$/);
  await expect(guest.getByText('Parked and waiting')).toBeVisible();
});
