import { demo } from '../fixtures/demo.ts';
import { expect, expectNoSeriousA11yViolations, LIVE_TIMEOUT_MS, test } from './fixtures.ts';
import { openKiosk, service, shop } from './support/kiosk.ts';
import { freshQueue } from './support/queues.ts';

// #278: a number-only queue asks no name anywhere and the guest is called by ticket number.
// The database rule (every entry point, transfers, cross-tenant) is pgTAP: queues/anonymous_tickets.test.sql.

async function makeAnonymous(queueId: string) {
  const { error } = await service
    .schema('app')
    .from('queues')
    .update({ anonymous_tickets: true })
    .eq('id', queueId);
  if (error) throw error;
}

test.describe('kiosk', () => {
  test.use({ staffUser: null });

  test('the kiosk issues a numbered ticket without asking a name', async ({ devices }) => {
    const { staff: kiosk } = devices;
    const { queueId, orgId, code } = await shop();
    await makeAnonymous(queueId);
    await openKiosk(kiosk, code);
    await kiosk.getByRole('button', { name: 'Check in' }).click();
    await expect(kiosk.getByText('No name needed.', { exact: false })).toBeVisible();
    await expect(kiosk.getByLabel('First name')).toHaveCount(0);
    await expectNoSeriousA11yViolations(kiosk);
    await kiosk.getByRole('button', { name: 'Get my ticket' }).click();
    await expect(kiosk.getByTestId('kiosk-ticket')).toHaveText(/^K\d+$/);

    const { data: visits } = await service
      .schema('app')
      .from('visits')
      .select('guest_name, source')
      .eq('queue_id', queueId)
      .eq('org_id', orgId);
    expect(visits).toEqual([{ guest_name: null, source: 'kiosk' }]);
  });
});

test('the join page skips the name and the console shows the line as number only', async ({
  devices,
}) => {
  const { guest, staff } = devices;
  const queue = await freshQueue();
  await makeAnonymous(queue.id);

  await guest.goto(`/q/${demo.locationSlug}`);
  await guest.getByLabel('Queue').selectOption(queue.id);
  await expect(guest.getByLabel('First name')).toHaveCount(0);
  await expect(guest.getByRole('button', { name: 'Add another person' })).toHaveCount(0);
  await expect(guest.getByText('No name needed.', { exact: false })).toBeVisible();
  await expectNoSeriousA11yViolations(guest);
  await guest.getByRole('button', { name: 'Join the queue' }).click();
  await expect(guest).toHaveURL(/\/v\/[\w-]+$/);
  await expect(guest.getByTestId('ticket')).toHaveText(/^[A-Z]{3}\d+$/);
  // No companion names either: the party form is not offered.
  await expect(guest.getByRole('button', { name: 'Add people with you' })).toHaveCount(0);

  await staff.goto(`/staff?queue=${queue.id}`);
  const row = staff.getByTestId('section-waiting').getByTestId('visit');
  await expect(row).toHaveCount(1, { timeout: LIVE_TIMEOUT_MS });
  await expect(row).toContainText('Number only');

  // The desk asks no name either.
  await staff.getByRole('button', { name: 'Add guest' }).first().click();
  await expect(staff.getByText('Number-only line', { exact: false })).toBeVisible();
  await expect(staff.getByLabel('Name (optional)')).toHaveCount(0);
});
