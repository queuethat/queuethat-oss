import type { Locator, Page } from '@playwright/test';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { guestJoins, openQueue } from './support/console.ts';
import { freshQueue } from './support/queues.ts';

// iPhone redesign slice 2: the row follows the finger. Right moves the guest forward, a short left
// rests open on More and No-show, a long left marks a no-show, a still press opens the menu.
// Every one has a visible control too (the row's button and its "More actions" menu).

/** Drags the row's touch surface from x0 to x1 the way a finger does: down, moves, up. */
async function drag(row: Locator, x0: number, x1: number) {
  await row.evaluate(
    (li, [from, to]) => {
      const el = li.firstElementChild!;
      const fire = (type: string, x: number) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            pointerType: 'touch',
            pointerId: 7,
            clientX: x,
            clientY: 300,
            bubbles: true,
          }),
        );
      fire('pointerdown', from!);
      for (let i = 1; i <= 8; i++) fire('pointermove', from! + ((to! - from!) * i) / 8);
      fire('pointerup', to!);
    },
    [x0, x1],
  );
}

async function setUp(staff: Page, names: string[]) {
  test.skip(test.info().project.name !== 'iphone', 'touch layout'); // #246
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

test('a long right swipe calls the guest, with Undo', async ({ devices }) => {
  const { staff } = devices;
  const rows = await setUp(staff, ['Right Rae']);
  await drag(rows.first(), 20, 330);
  await expect(staff.getByTestId('section-called').getByTestId('visit')).toContainText('Right Rae');
  await expect(staff.getByRole('button', { name: 'Undo' })).toBeVisible();
});

test('a short right swipe springs back and does nothing', async ({ devices }) => {
  const { staff } = devices;
  const rows = await setUp(staff, ['Short Sid']);
  await drag(rows.first(), 20, 90);
  await expect(rows.first().locator('[style*="translateX"]')).toHaveCount(0);
  await expect(staff.getByTestId('section-called')).toHaveCount(0);
});

test('a short left swipe shows More and No-show; No-show works with Undo', async ({ devices }) => {
  const { staff } = devices;
  const rows = await setUp(staff, ['Left Lou', 'Other Oz']);
  await drag(rows.first(), 300, 180);
  const panel = staff.getByTestId('swipe-panel');
  await expect(panel.getByRole('button', { name: 'More' })).toBeVisible();
  await expectNoSeriousA11yViolations(staff);
  await panel.getByRole('button', { name: /^No-show/ }).click();
  await expect(staff.getByTestId('section-waiting')).not.toContainText('Left Lou');
  await expect(staff.getByRole('button', { name: 'Undo' })).toBeVisible();
});

test('More on an open row opens the actions menu', async ({ devices }) => {
  const { staff } = devices;
  const rows = await setUp(staff, ['Menu Mae']);
  await drag(rows.first(), 300, 180);
  await staff.getByTestId('swipe-panel').getByRole('button', { name: 'More' }).click();
  await expect(staff.getByRole('menuitem', { name: 'Remove' })).toBeVisible();
});

test('a long left swipe marks a no-show, with Undo', async ({ devices }) => {
  const { staff } = devices;
  const rows = await setUp(staff, ['Gone Gus']);
  await drag(rows.first(), 340, 20);
  await expect(staff.getByTestId('section-waiting')).not.toContainText('Gone Gus');
  await expect(staff.getByRole('button', { name: 'Undo' })).toBeVisible();
});

test('press and hold opens the row menu, above the Call next dock', async ({ devices }) => {
  const { staff } = devices;
  const rows = await setUp(staff, ['Hold Hal', 'Hold Hope', 'Hold Hugo', 'Hold Hana', 'Hold Hank']);
  // The lowest row, scrolled to sit just above the dock: no room below, so the menu opens upward.
  const row = rows.last();
  await row.evaluate((li) => {
    const dock = document.querySelector('[data-testid="call-dock"]')!.getBoundingClientRect();
    window.scrollBy(0, li.getBoundingClientRect().bottom - dock.top + 4);
  });
  await row.evaluate(async (li) => {
    const el = li.firstElementChild!;
    const init = { pointerType: 'touch', pointerId: 9, clientX: 150, clientY: 300, bubbles: true };
    el.dispatchEvent(new PointerEvent('pointerdown', init));
    await new Promise((r) => setTimeout(r, 650));
    el.dispatchEvent(new PointerEvent('pointerup', init));
  });
  const menu = staff.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'No-show' })).toBeVisible();
  const box = (await menu.boundingBox())!;
  const dock = (await staff.getByTestId('call-dock').boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(dock.y + 1);
  // The hold opened the menu and did not also open the guest sheet.
  await expect(staff.getByRole('dialog')).toHaveCount(0);
});

test('with swipe turned off in More, rows do not move', async ({ devices }) => {
  const { staff } = devices;
  await staff.addInitScript(() => localStorage.setItem('qm.console.swipe', 'off'));
  const rows = await setUp(staff, ['Still Stu']);
  await drag(rows.first(), 20, 330);
  await drag(rows.first(), 340, 20);
  await expect(staff.getByTestId('swipe-panel')).toHaveCount(0);
  await expect(staff.getByTestId('section-waiting')).toContainText('Still Stu');
  await expect(staff.getByTestId('section-called')).toHaveCount(0);
});

test('a called guest sits under the Now heading, above the line, with Call again', async ({
  devices,
}) => {
  const { staff } = devices;
  await setUp(staff, ['Now Nia']);
  await staff.getByRole('button', { name: /^Call next/ }).click();
  await expect(staff.getByRole('heading', { name: 'Now' })).toBeVisible();
  const called = staff.getByTestId('section-called');
  await expect(called.getByRole('button', { name: /^Call again/ })).toBeVisible();
  await expect(called.getByRole('button', { name: /^Start/ })).toBeVisible();
  const now = (await staff.getByRole('heading', { name: 'Now' }).boundingBox())!;
  const waiting = (await staff.getByTestId('section-waiting').boundingBox())!;
  expect(now.y).toBeLessThan(waiting.y);
});
