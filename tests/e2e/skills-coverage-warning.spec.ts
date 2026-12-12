import { createClient } from '@supabase/supabase-js';
import { bookableLocation } from './support/booking.ts';
import { supabaseEnv } from './support/env.ts';
import { expect, expectNoSeriousA11yViolations, signInAs, test } from './fixtures.ts';

// #303: the admin screens warn when skills and "who can serve" lists leave a service with nobody.
test.skip(process.env.E2E_PILOT === '1', 'needs the service role to set up services and counters'); // #32
test.use({ staffUser: null });

const env = supabaseEnv();
const service = createClient(env.url, env.serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
}).schema('app');
const check = <T>(r: { data: T; error: unknown }): NonNullable<T> => {
  if (r.error) throw r.error;
  return r.data as NonNullable<T>;
};

test('ticking skills that leave a service with nobody shows the warning until fixed', async ({
  devices,
}) => {
  const { staff } = devices;
  const shop = await bookableLocation();
  const base = { org_id: shop.orgId, location_id: shop.locationId };
  // Vaccines is served only by Counter 2.
  const vaccines = check(
    await service
      .from('services')
      .insert({ ...base, name: 'Vaccines' })
      .select('id')
      .single(),
  );
  check(
    await service
      .from('services')
      .insert({ ...base, name: 'Prescriptions' })
      .select('id'),
  );
  // Counter 1 has no skills, so it serves every service nothing else restricts.
  check(
    await service
      .from('counters')
      .insert({ ...base, label: 'Counter 1' })
      .select('id'),
  );
  const counter = check(
    await service
      .from('counters')
      .insert({ ...base, label: 'Counter 2' })
      .select('id')
      .single(),
  );
  check(
    await service
      .from('service_resources')
      .insert({ ...base, service_id: vaccines.id, counter_id: counter.id }),
  );

  await signInAs(staff, shop.owner);
  await staff.goto('/admin/services');
  await expect(staff.getByRole('heading', { name: 'Vaccines' })).toBeVisible();
  await expect(staff.getByTestId('unservable-service')).toHaveCount(0);

  // Counter 2 is ticked for Prescriptions only: nobody serves Vaccines.
  await staff.goto('/admin/counters');
  await staff
    .getByRole('listitem')
    .filter({ hasText: 'Counter 2' })
    .getByRole('button', { name: 'Edit' })
    .click();
  const skills = staff.getByTestId('resource-skills');
  await skills.getByLabel('Prescriptions').check();
  await staff.getByRole('button', { name: 'Save resource' }).click();
  const warning = staff.getByTestId('unservable-services');
  await expect(warning).toContainText('No one can serve Vaccines');
  await expectNoSeriousA11yViolations(staff);

  await staff.goto('/admin/services');
  const card = staff.getByRole('listitem').filter({ hasText: 'Vaccines' });
  await expect(card.getByTestId('unservable-service')).toBeVisible();
  await expect(
    staff
      .getByRole('listitem')
      .filter({ hasText: 'Prescriptions' })
      .getByTestId('unservable-service'),
  ).toHaveCount(0);

  // Fix it: Counter 2 also serves Vaccines.
  await staff.goto('/admin/counters');
  await staff
    .getByRole('listitem')
    .filter({ hasText: 'Counter 2' })
    .getByRole('button', { name: 'Edit' })
    .click();
  await staff.getByTestId('resource-skills').getByLabel('Vaccines').check();
  await staff.getByRole('button', { name: 'Save resource' }).click();
  await expect(staff.getByTestId('unservable-services')).toHaveCount(0);
});
