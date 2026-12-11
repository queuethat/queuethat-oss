import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { freshQueue } from './support/queues.ts';

// #274: staff drop a job off and take it to picked up from the console; the job never joins the
// walk-in list.

test('a job goes from dropped off to picked up, with a confirm on the last step', async ({
  devices,
}) => {
  const { staff } = devices;
  const queue = await freshQueue({ kind: 'jobs' });
  // A name of this run's own: the location's Recent list shows jobs other projects picked up.
  const name = `Repair ${queue.id.slice(0, 6)}`;
  await staff.goto(`/staff?queue=${queue.id}`);
  await expect(staff.getByRole('button', { name: 'Add guest' })).toBeVisible();
  await expect(staff.getByRole('button', { name: /^Call next/ })).toHaveCount(0);

  await staff.getByRole('button', { name: 'Add guest' }).click();
  const dialog = staff.getByRole('dialog', { name: `Add a guest to ${queue.name}` });
  await dialog.getByLabel('Name (optional)').fill(name);
  await dialog.getByRole('button', { name: 'Add to the line' }).click();
  await expect(dialog).toHaveCount(0);

  await expect(staff.getByRole('heading', { name: 'Dropped off (1)' })).toBeVisible();
  const row = staff.getByRole('listitem').filter({ hasText: name });
  await expect(row).toBeVisible();
  await expectNoSeriousA11yViolations(staff);

  await row.getByRole('button', { name: /^Start work/ }).click();
  await expect(staff.getByRole('heading', { name: 'In progress (1)' })).toBeVisible();
  await row.getByRole('button', { name: /^Mark ready/ }).click();
  await expect(staff.getByRole('heading', { name: 'Ready (1)' })).toBeVisible();

  await row.getByRole('button', { name: /^Picked up, / }).click();
  await expect(row).toBeVisible(); // nothing happens until the confirm
  await staff.getByRole('dialog').getByRole('button', { name: 'Picked up' }).click();
  // The picked-up job leaves the board (it shows in Recent, so assert on the board, not the name).
  await expect(staff.getByRole('heading', { name: /^Ready \(/ })).toHaveCount(0);
  await expect(staff.getByText(/No open jobs/)).toBeVisible();
});
