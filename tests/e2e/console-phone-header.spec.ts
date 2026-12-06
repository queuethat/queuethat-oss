import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import {
  closeLineSwitcher,
  guestJoins,
  lineSwitcher,
  openQueue,
  selectLine,
} from './support/console.ts';
import { freshQueue } from './support/queues.ts';

// Staff app redesign, slice 1 (#242): on a phone one header row replaces the title bar, the line
// tabs and the view buttons. The line's name is its title and opens the line menu.

test.beforeEach(async ({ devices }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'phone layout'); // #242
  await devices.staff.setViewportSize({ width: 390, height: 664 });
  await devices.staff.addInitScript(() =>
    localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
  );
});

test('the header shows the line name and how many wait, and little sits above the list', async ({
  devices,
}) => {
  const { staff } = devices;
  const queue = await freshQueue();
  for (const name of ['Head Ann', 'Head Bo', 'Head Cy']) await guestJoins(name, queue.id);
  await openQueue(staff, queue.id);

  const header = staff.getByTestId('phone-header');
  await expect(header.getByRole('button', { name: new RegExp(queue.name) })).toBeVisible();
  await expect(header).toContainText('3 waiting');
  // The line name is a large title: Button's own text size must not win over the title's.
  const titleSize = await header
    .getByRole('button', { name: new RegExp(queue.name) })
    .locator('span')
    .first()
    .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(titleSize).toBeGreaterThanOrEqual(28);
  // The header is two rows: connection with Scan and Search, then the title and its count. (The
  // app shell's brand, location and Account rows above it move into More in slice 5, and what
  // sits below it varies with prompts, so the guest and Call next below are what must fit.)
  expect((await header.boundingBox())!.height).toBeLessThan(140);
  // The first waiting guest and Call next are on the first screen.
  await expect(staff.getByRole('button', { name: 'Head Ann', exact: true })).toBeInViewport();
  await expect(staff.getByRole('button', { name: /^Call next/ })).toBeInViewport();
  await expectNoSeriousA11yViolations(staff);
});

test('the title menu switches line and the address follows', async ({ devices }) => {
  const { staff } = devices;
  const first = await freshQueue();
  const second = await freshQueue();
  await guestJoins('Menu Mia', second.id);
  await openQueue(staff, first.id);

  await selectLine(staff, new RegExp(second.name));
  await expect(staff).toHaveURL(new RegExp(`queue=${second.id}`));
  await expect(staff.getByTestId('phone-header')).toContainText(second.name);
  await expect(staff.getByTestId('section-waiting')).toContainText('Menu Mia');
  await closeLineSwitcher(staff);
});

test('a paused line says so in the header', async ({ devices }) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await openQueue(staff, queue.id);
  // The line tools live in a sheet behind the title menu (slice 5c).
  await lineSwitcher(staff);
  await staff.getByRole('menuitem', { name: 'Queue controls' }).click();
  await staff
    .getByRole('dialog')
    .getByTestId('queue-controls')
    .getByRole('button', { name: 'Pause' })
    .click();
  await staff.keyboard.press('Escape');
  await expect(staff.getByTestId('phone-header')).toContainText('Paused');
});
