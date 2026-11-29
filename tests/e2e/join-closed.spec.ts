import { restAs } from './support/accounts.ts';
import { bookableLocation } from './support/booking.ts';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';

// clock-ok: closes today's local date, whatever the hour; the usual hours still offer slots on later days.
// #176: a closed location's join page is one card: when it opens, a way to book, and no form.
test.use({ staffUser: null });

/** A closed day for today in Berlin: closed right now, while tomorrow's usual hours still offer slots. */
async function closedToday(shop: { orgId: string; locationId: string; owner: { email: string } }) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
  const added = await restAs(shop.owner.email, 'hours_exceptions', {
    method: 'POST',
    body: JSON.stringify({
      org_id: shop.orgId,
      location_id: shop.locationId,
      date,
      closed: true,
    }),
  });
  if (!added.ok) throw new Error(await added.text());
}

test('a closed location shows when it opens and a Book a time link, with no form', async ({
  devices,
}) => {
  const { guest } = devices;
  const shop = await bookableLocation();
  await closedToday(shop);
  await guest.goto(`/q/${shop.slug}`);
  await expect(guest.getByTestId('join-closed-text')).toContainText(/^Closed now\. Opens /);
  await expect(guest.getByRole('link', { name: 'Book a time' })).toHaveAttribute(
    'href',
    `/b/${shop.slug}`,
  );
  await expect(guest.getByLabel('First name')).toHaveCount(0);
  await expect(guest.getByRole('button', { name: 'Join the queue' })).toHaveCount(0);
  await expectNoSeriousA11yViolations(guest);
});
