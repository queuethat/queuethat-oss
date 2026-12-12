import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { newCode, pair, servePairDevice } from './support/pairing.ts';

// The evidence behind docs/accessibility/conformance-report.md: every admin page, the staff
// console, sign-in, the guest join page and the TV board against axe's WCAG 2.2 A/AA rules, at
// every impact (the shared helper only fails serious and critical). Desktop only: the layouts are
// responsive and the 320 px reflow is checked by the unit and kiosk specs.
test.use({ staffUser: 'owner' });

async function violations(page: Page): Promise<string[]> {
  await page.locator('main, [role="main"]').first().waitFor();
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return r.violations.map((v) => `${v.impact} ${v.id} (${v.nodes[0]?.target.join(' ')})`);
}

const adminRoutes = [
  '',
  'overview',
  'queues',
  'queues/priority',
  'counters',
  'services',
  'location',
  'location/hours',
  'appointments',
  'availability',
  'resources',
  'team',
  'devices',
  'signage',
  'poster',
  'widget',
  'branding',
  'wording',
  'forms',
  'finder',
  'guests',
  'blocks',
  'analytics',
  'heatmap',
  'journeys',
  'performance',
  'eta-accuracy',
  'feedback',
  'events',
  'export',
  'usage',
  'help',
  'integrations',
  'routing',
  'whatsapp',
  'privacy',
  'privacy/requests',
  'developers/api-keys',
  'developers/webhooks',
  'developers/chat-alerts',
  'account/security',
  'account/calendar',
  'notifications/failed',
  'settings/danger',
];

test('every surface passes axe at WCAG 2.2 AA', async ({ devices }) => {
  test.setTimeout(300_000);
  const { staff, guest, display } = devices;
  const found: Record<string, string[]> = {};
  const check = async (page: Page, name: string) => {
    const v = await violations(page);
    if (v.length) found[name] = v;
  };

  await guest.goto('/q/demo-barber');
  await check(guest, 'guest join');
  await guest.goto('/auth');
  await check(guest, 'sign in');
  await staff.goto('/staff');
  await check(staff, 'staff console');
  for (const r of adminRoutes) {
    await staff.goto('/admin/' + r);
    await check(staff, 'admin/' + r);
  }
  await servePairDevice(display);
  await display.goto('/display');
  await pair(display, await newCode('display'));
  await check(display, 'display');
  expect(found).toEqual({});
});

test('the first Tab stop on the staff console skips the header', async ({ devices }) => {
  const { staff } = devices;
  await staff.goto('/staff');
  await staff.getByRole('main').waitFor();
  await staff.keyboard.press('Tab');
  const skip = staff.getByRole('link', { name: 'Skip to page content' });
  await expect(skip).toBeFocused();
  await staff.keyboard.press('Enter');
  await expect(staff.getByRole('main')).toBeFocused();
});
