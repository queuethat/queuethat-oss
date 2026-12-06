import { createClient } from '@supabase/supabase-js';
import { demo, demoUsers } from '../fixtures/demo.ts';
import { expect, test } from './fixtures.ts';
import { supabaseEnv } from './support/env.ts';
import { createMember } from './support/members.ts';

// 2A-TM5 (#99): a shared tablet signed in as the shop's account switches to a colleague with a PIN.

const SESSION_KEY = 'qm-operator-session';

/** #81: the console's tablet controls live in the one account menu, as in admin. */
async function openFromAccountMenu(page: import('@playwright/test').Page, item: string) {
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

async function enterPin(page: import('@playwright/test').Page, pin: string) {
  for (const digit of pin) {
    await page.getByRole('button', { name: `Digit ${digit}`, exact: true }).click();
  }
}

test('AC1: a colleague switches in with their PIN, then locks the tablet', async ({ devices }) => {
  const { staff } = devices;
  const name = `Switcher ${crypto.randomUUID().slice(0, 8)}`;
  await createMember(name, { pin: '2468' });

  await staff.goto('/staff');
  const chip = staff.getByTestId('operator-chip');
  // The tablet's own account shows no "Working as" chip.
  await expect(staff.getByTestId('account-menu')).toBeVisible();
  await expect(chip).toHaveCount(0);
  await openFromAccountMenu(staff, 'Switch operator');
  const dialog = staff.getByRole('dialog', { name: 'Who is working?' });
  await dialog.getByLabel('Name').selectOption({ label: name });

  await enterPin(staff, '1357');
  await dialog.getByRole('button', { name: 'Switch', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText("That PIN didn't work");
  await expect(dialog.getByTestId('pin-dots')).toHaveText('');

  await enterPin(staff, '2468');
  await dialog.getByRole('button', { name: 'Switch', exact: true }).click();
  await expect(chip).toContainText(`Working as ${name}`);
  // The token is kept for this tab only.
  expect(await staff.evaluate((k) => window.sessionStorage.getItem(k), SESSION_KEY)).toContain(
    '"token"',
  );
  expect(await staff.evaluate((k) => window.localStorage.getItem(k), SESSION_KEY)).toBeNull();

  await staff.getByTestId('account-menu').getByRole('button', { name: 'Lock' }).click();
  await expect(chip).toHaveCount(0);
  expect(await staff.evaluate((k) => window.sessionStorage.getItem(k), SESSION_KEY)).toBeNull();
});

test('AC2: a dead token is dropped and the tablet falls back to its own account', async ({
  devices,
}) => {
  const { staff } = devices;
  await staff.addInitScript((key) => {
    window.sessionStorage.setItem(
      key,
      JSON.stringify({
        token: 'not-a-real-token',
        userId: '00000000-0000-4000-8000-000000000000',
        displayName: 'Ghost',
        role: 'staff',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    );
  }, SESSION_KEY);
  await staff.goto('/staff');
  await expect(staff.getByTestId('account-menu')).toBeVisible();
  await expect(staff.getByTestId('operator-chip')).toHaveCount(0);
  await expect(staff.getByText('Working as Ghost')).toHaveCount(0);
});

test('AC3: the tablet locks after 10 idle minutes, with a warning first', async ({ devices }) => {
  const { staff } = devices;
  const name = `Idle ${crypto.randomUUID().slice(0, 8)}`;
  await createMember(name, { pin: '2468' });
  await staff.clock.install();
  await staff.goto('/staff');
  const chip = staff.getByTestId('operator-chip');
  await openFromAccountMenu(staff, 'Switch operator');
  const dialog = staff.getByRole('dialog', { name: 'Who is working?' });
  await dialog.getByLabel('Name').selectOption({ label: name });
  await enterPin(staff, '2468');
  await dialog.getByRole('button', { name: 'Switch', exact: true }).click();
  await expect(chip).toContainText(`Working as ${name}`);

  await staff.clock.fastForward(9 * 60_000 + 45_000);
  const warning = staff.getByRole('dialog', { name: 'Still there?' });
  await expect(warning).toBeVisible();
  await warning.getByRole('button', { name: 'Stay signed in' }).click();
  await expect(warning).toBeHidden();

  await staff.clock.fastForward(10 * 60_000 + 1_000);
  await expect(chip).toHaveCount(0);
});

test('AC4: Set my PIN rejects a weak PIN and saves a good one', async ({ devices }) => {
  const { staff } = devices;
  await staff.goto('/staff');
  await openFromAccountMenu(staff, 'Set my PIN');
  const dialog = staff.getByRole('dialog', { name: 'Set my PIN' });
  await enterPin(staff, '1234');
  await dialog.getByRole('button', { name: 'Save PIN' }).click();
  await expect(dialog.getByRole('alert')).toContainText('4 to 8 digits');
  await enterPin(staff, '7391');
  await dialog.getByRole('button', { name: 'Save PIN' }).click();
  await expect(staff.getByText('PIN saved.')).toBeVisible();
});

test("P5: switching operator unregisters the tablet account's alert device", async ({
  devices,
}) => {
  const { staff } = devices;
  const name = `Alerts ${crypto.randomUUID().slice(0, 8)}`;
  await createMember(name, { pin: '2468' });
  // A browser registered for the tablet account; a real push subscription can't be made in e2e.
  const token = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
  const { serviceRoleKey, url } = supabaseEnv();
  const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false } });
  const { error } = await admin
    .schema('app')
    .from('staff_push_devices')
    .insert({
      org_id: demo.orgId,
      user_id: demoUsers.e2eStaff.id,
      platform: 'web',
      endpoint: token,
      p256dh: 'A'.repeat(87),
      auth: 'B'.repeat(22),
    });
  if (error) throw error;
  const count = async () =>
    (
      await admin
        .schema('app')
        .from('staff_push_devices')
        .select('id', { count: 'exact', head: true })
        .eq('endpoint', token)
    ).count;
  expect(await count()).toBe(1);

  await staff.addInitScript(
    ([k, v]) => window.localStorage.setItem(k as string, v as string),
    ['qm.staff.alerts.device', JSON.stringify({ platform: 'web', key: token })],
  );
  await staff.goto('/staff');
  await openFromAccountMenu(staff, 'Switch operator');
  const dialog = staff.getByRole('dialog', { name: 'Who is working?' });
  await dialog.getByLabel('Name').selectOption({ label: name });
  await enterPin(staff, '2468');
  await dialog.getByRole('button', { name: 'Switch', exact: true }).click();
  await expect(staff.getByTestId('operator-chip')).toContainText(`Working as ${name}`);

  await expect.poll(count).toBe(0);
  expect(
    await staff.evaluate(() => window.localStorage.getItem('qm.staff.alerts.device')),
  ).toBeNull();
});
