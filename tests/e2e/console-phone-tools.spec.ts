import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { guestJoins, lineSwitcher, openQueue } from './support/console.ts';
import { freshQueue } from './support/queues.ts';

// Staff redesign slice 5c (#259): line tools in a sheet behind the title menu, and a gesture guide
// shown once after the first-run tips and from More.

const phoneOnly = (project: string) => test.skip(project !== 'iphone', 'phone layout'); // #259

test('phone: line tools open in a sheet, not at the bottom of the Queue screen', async ({
  devices,
}, testInfo) => {
  phoneOnly(testInfo.project.name);
  const { staff } = devices;
  await staff.setViewportSize({ width: 390, height: 844 });
  await staff.addInitScript(() =>
    localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
  );
  const queue = await freshQueue();
  await guestJoins('Tools Tia', queue.id);
  await openQueue(staff, queue.id);
  await expect(staff.getByTestId('queue-controls')).toHaveCount(0);
  await lineSwitcher(staff);
  await staff.getByRole('menuitem', { name: 'Queue controls' }).click();
  const sheet = staff.getByRole('dialog', { name: 'Queue controls' });
  await expect(sheet.getByTestId('queue-controls')).toBeVisible();
  // Rows, not filled buttons: Pause, wait time, message everyone (always listed), then Close.
  await expect(sheet.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Set the wait time' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^Message everyone waiting/ })).toBeVisible();
  // Closing still asks first.
  await sheet.getByRole('button', { name: 'Close queue' }).click();
  await expect(staff.getByRole('dialog', { name: /^Close / })).toBeVisible();
  await staff.getByRole('button', { name: 'Keep open' }).click();
  await expectNoSeriousA11yViolations(staff);
  await staff.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});

test('phone: Got it on the first-run tips shows the gesture guide once; More shows it again', async ({
  devices,
}, testInfo) => {
  phoneOnly(testInfo.project.name);
  const { staff } = devices;
  await staff.setViewportSize({ width: 390, height: 844 });
  const queue = await freshQueue();
  await guestJoins('Guide Gus', queue.id);
  await openQueue(staff, queue.id);
  await staff.getByRole('button', { name: 'Got it' }).click();
  const guide = staff.getByRole('dialog', { name: 'Gestures' });
  await expect(guide.getByText('Swipe right')).toBeVisible();
  await expect(guide.getByText('Press and hold')).toBeVisible();
  await expectNoSeriousA11yViolations(staff);
  // Try the gestures on the sample row: each one ticks its step.
  const row = guide.getByTestId('guide-row');
  const touch = (type: string, x: number) =>
    row.evaluate(
      (el, a) =>
        el.dispatchEvent(
          new PointerEvent(a.type, {
            pointerType: 'touch',
            clientX: a.x,
            clientY: 300,
            bubbles: true,
          }),
        ),
      { type, x },
    );
  await touch('pointerdown', 20);
  await touch('pointermove', 200);
  await touch('pointermove', 330);
  await touch('pointerup', 330);
  await expect(guide.locator('li[data-done]')).toHaveCount(1);
  await touch('pointerdown', 300);
  await touch('pointermove', 240);
  await touch('pointermove', 190);
  await touch('pointerup', 190);
  await expect(guide.locator('li[data-done]')).toHaveCount(2);
  // A tap closes the row that rests open; then hold.
  await touch('pointerdown', 100);
  await touch('pointerup', 100);
  await touch('pointerdown', 100);
  await expect(guide.locator('li[data-done]')).toHaveCount(3);
  await touch('pointerup', 100);
  await guide.getByRole('button', { name: 'Got it' }).click();
  await expect(guide).toBeHidden();

  await staff.reload();
  await expect(staff.getByRole('dialog')).toHaveCount(0);
  await staff
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('button', { name: 'More' })
    .click();
  await staff.getByRole('button', { name: 'Show the gesture guide' }).click();
  await expect(staff.getByRole('dialog', { name: 'Gestures' })).toBeVisible();
});
