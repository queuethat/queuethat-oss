import { AUTH_STORAGE_KEY } from '../../apps/web/src/lib/auth-storage.ts';
import { expect, test } from './fixtures.ts';

// U5 (#206): inside the native shell (Capacitor injects `Capacitor` before the bundle runs) only
// staff and sign-in open; guest links, admin and billing stay on the web.

// The app keeps its session in Preferences, which in a browser is localStorage under this prefix.
test.beforeEach(async ({ devices }) => {
  await devices.staff.addInitScript((key) => {
    (globalThis as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true };
    const session = localStorage.getItem(key);
    if (session) localStorage.setItem(`CapacitorStorage.${key}`, session);
  }, AUTH_STORAGE_KEY);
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
