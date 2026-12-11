import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { ownerOfNewBusiness } from './support/accounts.ts';
import { openKiosk, service, shop } from './support/kiosk.ts';
import { newCode, pair, servePairDevice } from './support/pairing.ts';

// #281 AC5: Arabic guest pages lay out right to left without breaking: the page is dir="rtl", nothing
// spills sideways, and screenshots are kept for review (test-results/rtl-*.png).

test.use({ staffUser: null });

async function expectRtlLayout(page: Page, name: string) {
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  await page.screenshot({ path: test.info().outputPath(`rtl-${name}.png`), fullPage: true });
}

test('AC5: join and status pages in Arabic are right to left', async ({ devices }) => {
  const { guest } = devices;
  const { slug } = await ownerOfNewBusiness();
  const { data: location } = await service
    .schema('app')
    .from('locations')
    .select('id, org_id')
    .eq('slug', slug)
    .single();
  const made = await service.schema('app').from('queues').insert({
    org_id: location!.org_id,
    location_id: location!.id,
    name: 'Chairs',
    ticket_prefix: 'C',
  });
  expect(made.error).toBeNull();

  await guest.addInitScript(() => localStorage.setItem('qm.locale', 'ar'));
  await guest.goto(`/q/${slug}`);
  await expect(guest.getByRole('heading', { name: 'انضم إلى الطابور' })).toBeVisible();
  await expectRtlLayout(guest, 'join');

  await guest.getByRole('textbox').first().fill('Dana');
  await guest.locator('form button[type="submit"]').first().click();
  await expect(guest).toHaveURL(/\/v\/[\w-]+$/);
  await expect(guest.getByText('C001').first()).toBeVisible();
  await expectRtlLayout(guest, 'status');
});

test('AC5: the kiosk in Arabic is right to left', async ({ devices }) => {
  const { staff: kiosk } = devices;
  await openKiosk(kiosk, (await shop()).code);
  await kiosk.getByLabel('Language').selectOption('ar');
  await expect(kiosk.getByRole('button', { name: 'تسجيل الحضور' })).toBeVisible();
  await expectRtlLayout(kiosk, 'kiosk-welcome');
  await kiosk.getByRole('button', { name: 'تسجيل الحضور' }).click();
  await expect(kiosk.getByRole('textbox').first()).toBeVisible();
  await expectRtlLayout(kiosk, 'kiosk-form');
});

test('AC5: the TV board lays out right to left without breaking', async ({ devices }) => {
  // The board has no guest language of its own yet (only its spoken calls do), so this checks the
  // layout itself is direction-safe: flipped to rtl it still fits the screen.
  const { display } = devices;
  await display.setViewportSize({ width: 1920, height: 1080 });
  await servePairDevice(display);
  await display.goto('/display');
  await pair(display, await newCode('display'));
  await expect(display.getByRole('heading', { name: 'Now serving' })).toBeVisible();
  await display.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
  await expectRtlLayout(display, 'tv-board');
});
