import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { demo } from '../fixtures/demo.ts';
import { ownerOfNewBusiness, restAs } from './support/accounts.ts';
import { withPublicJoin } from './support/public-join.ts';
import { freshQueue } from './support/queues.ts';

// 2P-BRD3 (#204): guest pages wear the business's branding.
test.use({ staffUser: null });

test('AC1, AC2: the join page shows logo, colour, welcome text and legal links, and stays accessible', async ({
  devices,
}) => {
  const { guest } = devices;
  const { email, slug } = await ownerOfNewBusiness();
  const [location] = (await (
    await restAs(email, `locations?slug=eq.${slug}&select=id,org_id`)
  ).json()) as {
    id: string;
    org_id: string;
  }[];
  const orgId = location!.org_id;
  const logoPath = `org/${orgId}/branding/logo-e2e.webp`;
  expect(
    (
      await restAs(email, `organizations?id=eq.${orgId}`, {
        method: 'PATCH',
        body: JSON.stringify({ brand_primary: '#0b3d91', logo_path: logoPath }),
      })
    ).ok,
  ).toBe(true);
  expect(
    (
      await restAs(email, `locations?id=eq.${location!.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          welcome_text: '<script>window.__xss = 1</script>Welcome in',
          terms_url: 'https://example.com/terms',
          privacy_url: 'https://example.com/privacy',
        }),
      })
    ).ok,
  ).toBe(true);

  await guest.goto(`/q/${slug}`);
  const branded = guest.getByTestId('branded');
  await expect(branded).toBeVisible();
  await expect(guest.getByText('<script>window.__xss = 1</script>Welcome in')).toBeVisible();
  expect(
    await guest.evaluate(() => (window as unknown as { __xss?: number }).__xss),
  ).toBeUndefined();
  // #179: one header on every guest page: logo, business name, then the location.
  const place = guest.getByTestId('guest-place');
  await expect(place.locator('img')).toHaveAttribute('width', '40');
  await expect(place.locator('p').first()).toContainText('E2E Business');
  await expect(place.locator('p').nth(1)).toContainText('Main Street');
  expect(
    await guest.evaluate(() => document.documentElement.style.getPropertyValue('--color-primary')),
  ).toBe('#0b3d91');
  await expect(guest.getByRole('link', { name: 'Terms' })).toHaveAttribute(
    'rel',
    'noopener noreferrer',
  );
  await expect(guest.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
    'href',
    'https://example.com/privacy',
  );
  await expectNoSeriousA11yViolations(guest);

  await guest.goto(`/b/${slug}`);
  await expect(guest.getByTestId('guest-place').locator('p').first()).toContainText('E2E Business');
  await expect(guest.getByTestId('guest-place').locator('p').nth(1)).toContainText('Main Street');
});

test('a business without branding keeps the default page', async ({ devices }) => {
  const { guest } = devices;
  const { slug } = await ownerOfNewBusiness();
  await guest.goto(`/q/${slug}`);
  await expect(guest.getByRole('heading').first()).toBeVisible();
  await expect(guest.getByTestId('branded')).toHaveCount(0);
});

// #179 (X-13): a guest who scans a broken address is told to scan again, not sent to a start page.
test('an unknown address under a guest path says to scan the code again', async ({ devices }) => {
  const { guest } = devices;
  await guest.goto('/q/some-place/not-a-page');
  await expect(guest.getByText('Scan the code again')).toBeVisible();
  await expect(guest.getByRole('link', { name: 'Go to the start page' })).toHaveCount(0);
  await guest.goto('/no-such-page');
  await expect(guest.getByRole('link', { name: 'Go to the start page' })).toBeVisible();
});

// #179 follow-up: a status link opened on a device that never joined still names the business.
test('a status link opened on another device shows the business and location', async ({
  devices,
  browser,
}) => {
  const { guest } = devices;
  await withPublicJoin(guest, 'dev');
  const queue = await freshQueue();
  await guest.goto(`/q/${demo.locationSlug}`);
  await guest.getByLabel('Queue').selectOption(queue.id);
  await guest.getByLabel('First name').fill('Dana');
  await guest.getByRole('button', { name: 'Join the queue' }).click();
  await expect(guest).toHaveURL(/\/v\/[\w-]+$/);

  const other = await browser.newContext(); // no storage: it never saw the join page
  try {
    const page = await other.newPage();
    await page.goto(guest.url());
    const place = page.getByTestId('guest-place');
    await expect(place.locator('p').first()).toContainText('Demo Barber');
    await expect(place).toContainText('Main Street');
  } finally {
    await other.close();
  }
});
