import type { Page } from '@playwright/test';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { guestJoins, openQueue } from './support/console.ts';
import { freshQueue } from './support/queues.ts';

// iPhone redesign slice 3b: a guest's name opens a half-height sheet (next step, four quick
// actions, grouped rows, leaving actions last); Add guest is a full sheet with Cancel and Add.

async function setUp(staff: Page, names: string[]) {
  test.skip(test.info().project.name !== 'iphone', 'touch layout'); // #253
  await staff.setViewportSize({ width: 390, height: 844 });
  await staff.addInitScript(() =>
    localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
  );
  const queue = await freshQueue();
  for (const name of names) await guestJoins(name, queue.id);
  await openQueue(staff, queue.id);
  await staff.getByLabel('My counter').selectOption({ index: 1 });
  return staff.getByTestId('section-waiting').getByTestId('visit');
}

test('the guest sheet opens half height with the next step, hides the phone, and goes full', async ({
  devices,
}) => {
  const { staff } = devices;
  const rows = await setUp(staff, ['Sheet Sue']);
  await rows
    .first()
    .getByRole('button', { name: /Sheet Sue/ })
    .click();
  const sheet = staff.getByRole('dialog', { name: /^Details for / });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText('Sheet Sue', { exact: true })).toBeVisible();
  await staff.screenshot({ path: '/tmp/gs-half.png' });
  await expect(sheet.getByRole('button', { name: 'Call Sheet Sue' })).toBeVisible();
  for (const name of ['Message', 'Phone', 'More'])
    await expect(sheet.getByRole('button', { name })).toBeVisible();
  // A walk-in without a number: the tap says so, and nothing digit-shaped was on screen before.
  await expect(sheet.getByText(/\+\d{6,}/)).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Phone' }).click();
  await expect(sheet.getByText('No phone number.')).toBeVisible();
  await expect(sheet).toHaveAttribute('data-detent', 'half');
  await expect.poll(async () => (await sheet.boundingBox())!.y).toBe(844 - Math.round(844 * 0.66));
  await sheet.getByRole('button', { name: 'Resize' }).click();
  await expect(sheet).toHaveAttribute('data-detent', 'full');
  await expect.poll(async () => (await sheet.boundingBox())!.y).toBe(56);
  await expectNoSeriousA11yViolations(staff);
});

test('the filled button moves the guest forward; Remove from line asks first', async ({
  devices,
}) => {
  const { staff } = devices;
  const rows = await setUp(staff, ['Fwd Fay', 'Gone Gus']);
  await rows
    .first()
    .getByRole('button', { name: /Fwd Fay/ })
    .click();
  await staff.getByRole('dialog').getByRole('button', { name: 'Call Fwd Fay' }).click();
  await expect(staff.getByTestId('section-called').getByTestId('visit')).toContainText('Fwd Fay');

  await rows
    .first()
    .getByRole('button', { name: /Gone Gus/ })
    .click();
  const sheet = staff.getByRole('dialog', { name: /^Details for / });
  // No-show and Remove read as different in kind: the danger colour, not ink.
  const remove = sheet.getByRole('button', { name: /^Remove/ });
  await expect(remove.locator('span')).toHaveCSS('color', 'rgb(180, 35, 24)');
  await remove.click();
  const confirm = staff.getByRole('alertdialog').or(staff.getByRole('dialog', { name: /Remove/ }));
  await expect(confirm.first()).toBeVisible();
  await expect(rows).toHaveCount(1);
});

test('Add guest is a full sheet: Cancel asks before discarding, the party size is remembered', async ({
  devices,
}) => {
  const { staff } = devices;
  await setUp(staff, ['Anchor Abe']);
  await staff.getByRole('button', { name: 'Add guest' }).click();
  const sheet = staff.getByRole('dialog', { name: 'Add a guest' });
  await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(sheet.getByLabel(/^Name/)).toBeFocused();
  await sheet.getByLabel(/^Name/).fill('Typed Tess');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await staff.getByRole('button', { name: 'Keep editing' }).click();
  await expect(sheet.getByLabel(/^Name/)).toHaveValue('Typed Tess');
  const more = sheet.getByRole('button', { name: 'More people' });
  await more.click();
  await more.click();
  await sheet.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(staff.getByText(/^Added /)).toBeVisible();
  await staff.getByRole('button', { name: 'Add guest' }).click();
  await expect(staff.getByRole('dialog', { name: 'Add a guest' }).getByRole('status')).toHaveText(
    '3',
  );
  await staff
    .getByRole('dialog', { name: 'Add a guest' })
    .getByRole('button', { name: 'Cancel' })
    .click();
  await expect(staff.getByRole('dialog', { name: 'Add a guest' })).toHaveCount(0);
});
