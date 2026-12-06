import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { ownerOfNewBusiness, readAs, signInTo } from './support/accounts.ts';
import { supabaseEnv } from './support/env.ts';
import { guestJoins, openQueue } from './support/console.ts';
import { freshQueue } from './support/queues.ts';

// Staff redesign slice 5a: the shell's brand, location and account rows are hidden on a phone once
// the tab bar is on screen. Sign out must stay reachable in every state, with or without the bar.

const phoneOnly = (testInfo: TestInfo) =>
  test.skip(testInfo.project.name !== 'iphone', 'phone layout'); // #249

const ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ??
  'postgresql://supabase_admin:postgres@127.0.0.1:55322/postgres';

/** Sign out is a button on the page, or, when the tab bar stands in, one tap away in More. */
async function expectSignOutReachable(page: Page) {
  const signOut = page.getByRole('button', { name: 'Sign out' });
  const tabs = page.getByRole('navigation', { name: 'Sections' });
  // The shell header (with Sign out) shows first and hides once the tab bar is up: settle first.
  const bar = await tabs.waitFor({ timeout: 8_000 }).then(
    () => true,
    () => false,
  );
  if (bar) await tabs.getByRole('button', { name: 'More' }).click();
  // More scrolls; Sign out must be reachable by scrolling, then fully on screen.
  await signOut.scrollIntoViewIfNeeded();
  await expect(signOut).toBeVisible();
  const box = (await signOut.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
}

test('phone: with the tab bar up the shell header is gone and Sign out lives in More', async ({
  devices,
}, testInfo) => {
  phoneOnly(testInfo);
  const { staff } = devices;
  await staff.setViewportSize({ width: 390, height: 844 });
  const queue = await freshQueue();
  await guestJoins('Shell Sue', queue.id);
  await openQueue(staff, queue.id);
  await expect(staff.locator('[data-shell-header]')).toBeHidden();
  await expect(staff.getByRole('button', { name: 'Sign out' })).toBeHidden();
  await expectSignOutReachable(staff);
});

test('phone: when the list fails to load, Sign out is still reachable', async ({
  devices,
}, testInfo) => {
  phoneOnly(testInfo);
  const { staff } = devices;
  await staff.setViewportSize({ width: 390, height: 844 });
  const queue = await freshQueue();
  await staff.route('**/rest/v1/staff_visits*', (route) => route.abort());
  await staff.goto(`/staff?queue=${queue.id}`);
  // Whether the page sits on its loading state or its error, the person can still get out.
  await expect(
    staff
      .getByRole('button', { name: 'Sign out' })
      .or(staff.getByRole('navigation', { name: 'Sections' })),
  ).toBeVisible();
  await expectSignOutReachable(staff);
});

test.describe('suspended business', () => {
  test.use({ staffUser: null });
  test('phone: a suspended business can still sign out', async ({ devices }, testInfo) => {
    phoneOnly(testInfo);
    const { staff } = devices;
    await staff.setViewportSize({ width: 390, height: 844 });
    const { email } = await ownerOfNewBusiness();
    const [[org]] = (await readAs(email, ['organizations?select=id'])) as [[{ id: string }]];
    // A first line, so the owner lands on the console and not on setup.
    const env = supabaseEnv();
    const service = createClient(env.url, env.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const [[location]] = (await readAs(email, ['locations?select=id'])) as [[{ id: string }]];
    const { error } = await service
      .schema('app')
      .from('queues')
      .insert({ org_id: org.id, location_id: location.id, name: 'Walk-ins', ticket_prefix: 'A' });
    if (error) throw error;
    const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
    try {
      await sql`update app.organizations
        set status = 'suspended', suspended_reason = 'Abuse reports', suspended_at = now()
        where id = ${org.id}`;
    } finally {
      await sql.end();
    }
    await signInTo(staff, email, '/staff');
    await expect(staff.getByTestId('suspended-banner')).toContainText('Abuse reports');
    await expectSignOutReachable(staff);
  });
});
