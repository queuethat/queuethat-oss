import { expect, test } from './fixtures.ts';
import { ownerOfNewBusiness, restAs } from './support/accounts.ts';
import { createClient } from '@supabase/supabase-js';
import { supabaseEnv } from './support/env.ts';
import { withPublicJoin } from './support/public-join.ts';

// #281: a business's own wording shows on its guest pages, for its language only, and the
// language picker lists only the languages the location offers.
test.use({ staffUser: null });

test("a guest sees the business's own wording in the offered languages only", async ({
  devices,
}) => {
  const { guest } = devices;
  const { email, slug } = await ownerOfNewBusiness();
  const [location] = (await (
    await restAs(email, `locations?slug=eq.${slug}&select=id,org_id`)
  ).json()) as { id: string; org_id: string }[];
  const saved = await restAs(email, `locations?id=eq.${location!.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      guest_text: { es: { 'guest-join:join.title': 'Bienvenidos a la barbería' } },
      guest_locales: ['en', 'es'],
    }),
  });
  expect(saved.ok, await saved.clone().text()).toBe(true);
  const rejected = await restAs(email, `locations?id=eq.${location!.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ guest_text: { en: { 'guest-join:join.title': 'Visit evil.ru' } } }),
  });
  expect(rejected.ok).toBe(false);
  expect(await rejected.text()).toContain('locations_guest_text_check');

  // A new business has no line yet: give it one with the service role.
  const env = supabaseEnv();
  const service = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const made = await service.schema('app').from('queues').insert({
    org_id: location!.org_id,
    location_id: location!.id,
    name: 'Chairs',
    ticket_prefix: 'C',
  });
  expect(made.error).toBeNull();

  await withPublicJoin(guest, 'dev');
  await guest.goto(`/q/${slug}`);
  // AC2: English guests keep the built-in title; the Spanish override is not theirs.
  await expect(guest.getByRole('heading', { name: 'Join the queue' })).toBeVisible();
  // AC4: only the offered languages are listed.
  const picker = guest.getByLabel('Language');
  await expect(picker.locator('option')).toHaveText(['English', 'Español']);
  await picker.selectOption('es');
  await expect(guest.getByRole('heading', { name: 'Bienvenidos a la barbería' })).toBeVisible();
});

test('AC4: a location offering English and Chinese lists only those', async ({ devices }) => {
  const { guest } = devices;
  const { email, slug } = await ownerOfNewBusiness();
  const [location] = (await (
    await restAs(email, `locations?slug=eq.${slug}&select=id,org_id`)
  ).json()) as { id: string; org_id: string }[];
  const saved = await restAs(email, `locations?id=eq.${location!.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ guest_locales: ['en', 'zh'] }),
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
    ticket_prefix: 'F',
  });
  expect(made.error).toBeNull();

  await withPublicJoin(guest, 'dev');
  await guest.goto(`/q/${slug}`);
  const picker = guest.getByLabel('Language');
  await expect(picker.locator('option')).toHaveText(['English', '中文（简体）']);
  await picker.selectOption('zh');
  await expect(guest.locator('html')).toHaveAttribute('lang', 'zh');
  await expect(guest.getByRole('heading', { name: '加入排队' })).toBeVisible();
});
