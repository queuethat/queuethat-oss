import { createClient } from '@supabase/supabase-js';
import { bookableLocation } from './support/booking.ts';
import { backdateVisit, guestJoins } from './support/console.ts';
import { supabaseEnv } from './support/env.ts';
import {
  expect,
  expectNoSeriousA11yViolations,
  LIVE_TIMEOUT_MS,
  signInAs,
  test,
} from './fixtures.ts';

// #280: "Call next for me" picks across every line, only among guests the person can serve.
test.skip(process.env.E2E_PILOT === '1', 'needs the service role to set up lines and skills'); // #32
test.use({ staffUser: null });

const env = supabaseEnv();
const service = createClient(env.url, env.serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
}).schema('app');
// Writes without .select() resolve to null data; reads below always select.
const check = <T>(r: { data: T; error: unknown }): NonNullable<T> => {
  if (r.error) throw r.error;
  return r.data as NonNullable<T>;
};

/** A pharmacy with a Prescriptions line and a Vaccines line; its staff member serves Prescriptions only. */
async function pharmacy() {
  const shop = await bookableLocation();
  const base = { org_id: shop.orgId, location_id: shop.locationId };
  check(await service.from('business_hours').delete().match(base));
  const services = check(
    await service
      .from('services')
      .insert([
        { ...base, name: 'Prescriptions', target_wait_minutes: 10 },
        { ...base, name: 'Vaccines' },
      ])
      .select('id, name'),
  );
  const lines = check(
    await service
      .from('queues')
      .insert([
        { ...base, name: 'Prescriptions', ticket_prefix: 'R', sort_order: 1 },
        { ...base, name: 'Vaccines', ticket_prefix: 'V', sort_order: 2 },
      ])
      .select('id, name'),
  );
  const id = (rows: { id: string; name: string }[], name: string): string =>
    rows.find((r) => r.name === name)!.id;
  const rx = { line: id(lines, 'Prescriptions'), service: id(services, 'Prescriptions') };
  const vax = { line: id(lines, 'Vaccines'), service: id(services, 'Vaccines') };
  check(
    await service.from('queue_services').insert([
      { ...base, queue_id: rx.line, service_id: rx.service },
      { ...base, queue_id: vax.line, service_id: vax.service },
    ]),
  );
  const member = check(
    await service
      .from('memberships')
      .select('user_id')
      .eq('org_id', shop.orgId)
      .eq('role', 'staff')
      .single(),
  );
  const sam = check(
    await service
      .from('counters')
      .insert({ ...base, label: 'Sam', kind: 'staff', member_user_id: member.user_id })
      .select('id')
      .single(),
  );
  check(
    await service
      .from('resource_skills')
      .insert({ ...base, counter_id: sam.id, service_id: rx.service }),
  );
  return { ...shop, rx, vax };
}

test('two staff with different skills each get only guests they can serve', async ({ devices }) => {
  const { staff, display: desk } = devices;
  const shop = await pharmacy();
  // The vaccine guest has waited longest, but the staff member only does prescriptions.
  await guestJoins('Vee', shop.vax.line, shop.vax.service);
  await backdateVisit(shop.vax.line, 0.5);
  await guestJoins('Rio', shop.rx.line, shop.rx.service);
  await backdateVisit(shop.rx.line, 0.25);

  await signInAs(staff, shop.staff);
  await staff.goto(`/staff?queue=${shop.vax.line}`);
  await expect(staff.locator('[data-state="live"]')).toBeVisible({ timeout: LIVE_TIMEOUT_MS });
  const forMe = staff.getByTestId('call-next-for-me');
  await expect(forMe).toBeVisible();
  await expectNoSeriousA11yViolations(staff);
  await forMe.click();
  await expect(staff.getByText('Called R001.')).toBeVisible();
  await forMe.click();
  await expect(staff.getByText('No one is waiting.')).toBeVisible();

  // The owner has no skills: the vaccine guest is theirs.
  await signInAs(desk, shop.owner);
  await desk.goto(`/staff?queue=${shop.rx.line}`);
  await expect(desk.locator('[data-state="live"]')).toBeVisible({ timeout: LIVE_TIMEOUT_MS });
  await desk.getByTestId('call-next-for-me').click();
  await expect(desk.getByText('Called V001.')).toBeVisible();

  // Reports: Rio waited 15 min against a 10 min target, so none of Prescriptions was within it.
  await desk.goto('/admin/analytics');
  const target = desk.getByTestId('target-stats');
  await expect(target.getByRole('row', { name: /Prescriptions/ })).toContainText('0%');
  await expect(target).not.toContainText('Vaccines');
});

test('a guest past the service target wait is marked in the console', async ({ devices }) => {
  const { staff } = devices;
  const shop = await pharmacy();
  await guestJoins('Rio', shop.rx.line, shop.rx.service);
  await backdateVisit(shop.rx.line, 0.5);
  await signInAs(staff, shop.staff);
  await staff.goto(`/staff?queue=${shop.rx.line}`);
  await expect(staff.locator('[data-state="live"]')).toBeVisible({ timeout: LIVE_TIMEOUT_MS });
  await expect(staff.getByTestId('over-target-badge')).toHaveText(/2\d min over target/);
});
