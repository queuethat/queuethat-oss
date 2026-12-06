import postgres from 'postgres';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { guestJoins, openQueue } from './support/console.ts';
import { freshQueue } from './support/queues.ts';

// Staff redesign slice 5b (#257): Today is Booked / Timeline / Done, Inbox lists every conversation
// and opens chat in a sheet, More is grouped like iOS Settings.

const ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:55322/postgres';

const phoneOnly = (project: string) => test.skip(project !== 'iphone', 'phone layout'); // #257

test('phone: Today has Booked, Timeline and Done, and Inbox opens a chat in a sheet', async ({
  devices,
}, testInfo) => {
  phoneOnly(testInfo.project.name);
  test.setTimeout(90_000);
  const { staff, guest } = devices;
  await staff.setViewportSize({ width: 390, height: 844 });
  await staff.addInitScript(() =>
    localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
  );
  const queue = await freshQueue();
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql`update app.queues set chat_enabled = true where id = ${queue.id}`;
  } finally {
    await sql.end();
  }
  const { token } = await guestJoins('Inbox Ivy', queue.id);
  await openQueue(staff, queue.id);
  const tabs = staff.getByRole('navigation', { name: 'Sections' });

  // Today: three parts, Timeline and Done no longer sit on the Queue screen.
  await expect(staff.getByRole('button', { name: 'Timeline' })).toHaveCount(0);
  await tabs.getByRole('button', { name: 'Today' }).click();
  const today = staff.getByRole('region', { name: 'Today' });
  await expect(today.getByRole('radio', { name: 'Booked' })).toBeChecked();
  await today.getByText('Timeline', { exact: true }).click();
  await expect(today.getByRole('radio', { name: 'Timeline' })).toBeChecked();
  await expect(staff.locator('section[data-phone-screen]')).toBeVisible();
  await today.getByText('Done', { exact: true }).click();
  await expect(today.getByRole('radio', { name: 'Done' })).toBeChecked();
  await expectNoSeriousA11yViolations(staff);

  // Inbox: a guest wrote, the conversation is listed, a tap opens the chat sheet.
  await guest.goto(`/v/${token}`);
  await guest.getByRole('button', { name: 'Message the staff' }).click();
  await guest.getByLabel('Your message').fill('Running 5 min late');
  await guest.getByRole('button', { name: 'Send' }).click();
  await tabs.getByRole('button', { name: /^Inbox/ }).click();
  const row = staff.getByTestId('inbox-row').filter({ hasText: 'Inbox Ivy' });
  await expect(row).toContainText('Inbox Ivy', { timeout: 10_000 });
  await expect(row).toContainText('Running 5 min late');
  await row.getByRole('button').first().click();
  const sheet = staff.getByRole('dialog');
  await expect(sheet.getByText('Running 5 min late')).toBeVisible();
  await sheet.getByRole('button', { name: 'On our way' }).click();
  await expect(guest.getByText('On our way')).toBeVisible({ timeout: 3_000 });
  await staff.keyboard.press('Escape');
  // Read now: still listed (not only unread ones).
  await expect(row).toContainText('Inbox Ivy');
  // Press and hold opens the row's menu (the same one as its "..." button).
  await row.evaluate((li) => {
    li.firstElementChild!.dispatchEvent(
      new PointerEvent('pointerdown', {
        pointerType: 'touch',
        clientX: 100,
        clientY: 100,
        bubbles: true,
      }),
    );
  });
  await expect(staff.getByRole('menuitem', { name: 'Open guest' })).toBeVisible({ timeout: 3_000 });
  await staff.keyboard.press('Escape');

  // More: iOS Settings style groups.
  await tabs.getByRole('button', { name: 'More' }).click();
  for (const group of ['This shift', 'Alerts', 'Gestures', 'Account']) {
    await expect(staff.getByRole('group', { name: group, exact: true })).toBeVisible();
  }
  await expect(
    staff.getByRole('group', { name: 'This shift' }).getByLabel('My counter'),
  ).toBeVisible();
  await expectNoSeriousA11yViolations(staff);
});
