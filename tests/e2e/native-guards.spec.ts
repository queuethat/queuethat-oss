import { expect, test } from './fixtures.ts';

// U5 (#206): inside the native shell (Capacitor injects `Capacitor` before the bundle runs) only
// staff and sign-in open; guest links, admin and billing stay on the web.

test.beforeEach(async ({ devices }) => {
  await devices.staff.addInitScript(() => {
    (globalThis as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true };
  });
});

for (const path of ['/admin', '/admin/billing', '/q/demo-barber', '/kiosk']) {
  test(`native: ${path} lands on the staff console`, async ({ devices }) => {
    const { staff } = devices;
    await staff.goto(path);
    await expect(staff).toHaveURL(/\/staff/);
    await expect(staff.getByRole('heading', { name: 'Staff console' })).toBeVisible();
  });
}

test('native: no service worker is registered', async ({ devices }) => {
  const { staff } = devices;
  await staff.goto('/staff');
  await expect(staff.getByRole('heading', { name: 'Staff console' })).toBeVisible();
  const registrations = await staff.evaluate(
    async () => (await navigator.serviceWorker.getRegistrations()).length,
  );
  expect(registrations).toBe(0);
});
