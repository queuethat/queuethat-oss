// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { expect, expectNoSeriousA11yViolations, test } from '../../../tests/e2e/fixtures.ts';
import { signIn } from '../../../tests/e2e/support/auth.ts';

// 2B-ORG6 (#270): a manager plans a shift across midnight; it is one block, on the day it starts,
// in the week grid (tablet) and in the list (phone).

test.use({ staffUser: 'owner' });

// The projects run at once as the same owner, who cannot hold two overlapping shifts: each takes
// its own day of the week on screen.
const PROJECTS = ['desktop-chrome', 'iphone', 'ipad', 'galaxy-tab'];

test('AC1: a 22:00-02:00 shift is one block; AC2: the list view has no serious a11y problems', async ({
  devices,
}, testInfo) => {
  const { staff, guest } = devices;
  await staff.goto('/admin/x/shifts');
  await expect(staff.getByRole('heading', { name: 'Shifts' })).toBeVisible();

  await staff.getByRole('button', { name: 'Add shift' }).click();
  const dialog = staff.getByRole('dialog', { name: 'Add shift' });
  // The dialog starts on the Monday of the week shown, on the location's calendar.
  const monday = await dialog.getByLabel('Day').inputValue();
  const offset = Math.max(0, PROJECTS.indexOf(testInfo.project.name));
  const day = new Date(Date.parse(`${monday}T12:00:00Z`) + offset * 86_400_000);
  const dayValue = day.toISOString().slice(0, 10);
  const dayLabel = day.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  await dialog.getByLabel('Day').fill(dayValue);
  await dialog.getByLabel('Starts').fill('22:00');
  await dialog.getByLabel('Ends').fill('02:00');
  await dialog.getByLabel('Note').fill('Late cover');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);

  // That day's cell in the week grid, or its card when the list shows instead.
  const dayOn = (page: typeof staff) =>
    page
      .getByTestId(`cell-${dayValue}`)
      .or(page.getByTestId('shift-list').getByRole('heading', { name: dayLabel }).locator('..'));
  const blocks = dayOn(staff).getByRole('button', { name: /10:00 PM to 2:00 AM \+1/ });
  await expect(blocks).toHaveCount(1);

  // Phone: the list view.
  await signIn(guest, 'owner');
  await guest.goto('/admin/x/shifts');
  const list = guest.getByTestId('shift-list');
  await expect(list).toBeVisible();
  await expect(dayOn(guest).getByRole('button', { name: /10:00 PM to 2:00 AM \+1/ })).toHaveCount(
    1,
  );
  await expectNoSeriousA11yViolations(guest);

  // Clean up through the destructive confirmation.
  await blocks.click();
  await staff.getByRole('button', { name: 'Delete shift' }).click();
  await staff
    .getByRole('dialog', { name: 'Delete this shift?' })
    .getByRole('button', { name: 'Delete shift' })
    .click();
  await expect(blocks).toHaveCount(0);
});
