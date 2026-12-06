import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { guestJoins, isPhoneApp, openQueue, pickRowAction } from './support/console.ts';
import { freshQueue } from './support/queues.ts';

// The console leads with the day's work: Call next, then the line, then the queue controls.

test('Call next comes before the line, and the queue controls come after it', async ({
  devices,
}) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await guestJoins('Layout Lee', queue.id);
  await openQueue(staff, queue.id);

  const callNext = staff.getByRole('button', { name: 'Call next' });
  await expect(callNext).toBeVisible();
  const top = async (target: ReturnType<typeof staff.getByTestId>) =>
    (await target.boundingBox())!.y;
  const next = await top(callNext);
  const line = await top(staff.getByTestId('section-waiting'));
  const controls = await top(staff.getByTestId('queue-controls'));

  // On a phone the dock is pinned to the bottom edge instead (U1), so only the line precedes the controls.
  if (staff.viewportSize()!.width >= 640) expect(next).toBeLessThan(line);
  expect(line).toBeLessThan(controls);
  await expect(staff.getByRole('heading', { name: 'Queue controls' })).toBeVisible();
});

test('a waiting guest has one filled action, Call, and no other filled button', async ({
  devices,
}) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await guestJoins('Primary Pat', queue.id);
  await openQueue(staff, queue.id);

  const row = staff.getByTestId('section-waiting').getByTestId('visit').first();
  const call = row.getByRole('button', { name: /^Call / });
  const callFill = await call.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(callFill).not.toBe('rgba(0, 0, 0, 0)');
  const otherFilled = await row
    .getByRole('button')
    .evaluateAll(
      (buttons, fill) =>
        buttons
          .filter(
            (b) =>
              getComputedStyle(b).backgroundColor === fill &&
              !(b.getAttribute('aria-label') ?? '').startsWith('Call '),
          )
          .map((b) => b.getAttribute('aria-label')),
      callFill,
    );
  expect(otherFilled).toEqual([]);
});

test('Scan guest QR sits with the counter picker, above the queue', async ({ devices }) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await openQueue(staff, queue.id);

  const scan = await staff.getByRole('button', { name: 'Scan guest QR' }).boundingBox();
  // Wide screens put the line tabs under Scan; the phone has no tabs, so Scan sits above the list.
  const below = isPhoneApp(staff)
    ? staff.getByTestId('section-waiting')
    : staff.getByRole('tab').first();
  expect(scan!.y).toBeLessThan((await below.boundingBox())!.y);
});

// DS-24: Remove and No-show are never next to Call; they wait in the overflow menu, and each
// control on the row is a comfortable target.
test('a row shows Call and a menu; Remove is not adjacent to Call and sits behind a confirm', async ({
  devices,
}) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await guestJoins('Menu Mo', queue.id);
  await openQueue(staff, queue.id);

  const row = staff.getByTestId('section-waiting').getByTestId('visit').first();
  const ticket = ((await row.locator('span').first().textContent()) ?? '').trim();
  const call = row.getByRole('button', { name: `Call ${ticket}` });
  const more = row.getByRole('button', { name: `More actions for ${ticket}` });
  await expect(row.getByRole('button', { name: /^Remove / })).toHaveCount(0);
  await expect(row.getByRole('button', { name: /^No-show / })).toHaveCount(0);

  const width = staff.viewportSize()!.width;
  const floor = width >= 768 ? 56 : 48;
  for (const control of [call, more]) {
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(floor);
  }

  await more.click();
  const remove = staff.getByRole('menuitem', { name: 'Remove', exact: true });
  await expect(remove).toBeVisible();
  expect((await remove.boundingBox())!.height).toBeGreaterThanOrEqual(floor);
  await staff.keyboard.press('Escape');

  // Removing still asks first, and names the guest.
  await pickRowAction(row, 'Remove', ticket);
  const dialog = staff.getByRole('dialog', { name: `Remove ${ticket} from the line?` });
  await expect(dialog.getByTestId('confirm-guest')).toContainText('Menu Mo');
  await dialog.getByRole('button', { name: 'Keep' }).click();
  await expect(row).toBeVisible();
});

// UX audit D-1, D-3, D-4 (#64): the first screen shows the work, whatever the device.
for (const size of [
  { name: 'laptop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]) {
  test(`${size.name}: the first waiting guest and Call next show without scrolling, and so does the guest just called`, async ({
    devices,
  }) => {
    const { staff } = devices;
    await staff.setViewportSize({ width: size.width, height: size.height });
    // A returning operator: the first-visit hints are already dismissed.
    await staff.addInitScript(() =>
      localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
    );
    const queue = await freshQueue();
    for (const name of ['First Fay', 'Second Sam', 'Third Tia']) await guestJoins(name, queue.id);
    await openQueue(staff, queue.id);
    // A tablet remembers its counter; once chosen, a phone folds the settings away.
    await staff.getByLabel('My counter').selectOption({ index: 1 });
    await expect(staff.getByLabel('My counter')).toHaveValue(/.+/);

    const onScreen = async (target: ReturnType<typeof staff.getByTestId>) => {
      const box = (await target.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    };
    // One Call next for the page, not one per line.
    const callNext = staff.getByRole('button', { name: /^Call next/ });
    await expect(callNext).toHaveCount(1);
    await onScreen(callNext);
    await onScreen(staff.getByTestId('section-waiting').getByTestId('visit').first());

    await callNext.click();
    const called = staff.getByTestId('section-called').getByTestId('visit').first();
    await expect(called).toContainText('First Fay');
    await onScreen(called);
    // The called guest sits above the line, which now starts with the next guest.
    await expect(staff.getByTestId('section-waiting').getByTestId('visit').first()).toContainText(
      'Second Sam',
    );
  });
}

// #81: on a phone the account menu sits in More, and the Undo toast never covers Call next.
test('phone: account menu instead of tablet buttons, and the Undo toast clears Call next', async ({
  devices,
}) => {
  const { staff } = devices;
  await staff.setViewportSize({ width: 390, height: 844 });
  await staff.addInitScript(() =>
    localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
  );
  const queue = await freshQueue();
  for (const name of ['Toast Tom', 'Toast Tia']) await guestJoins(name, queue.id);
  await openQueue(staff, queue.id);
  await expect(staff.getByRole('button', { name: 'Switch operator' })).toHaveCount(0);
  await expect(staff.getByRole('button', { name: 'Set my PIN' })).toHaveCount(0);
  // The shell's brand, location and account rows are gone on a phone: the line starts at the top
  // and the account menu lives in More.
  await expect(staff.getByTestId('account-menu')).toBeHidden();
  await expect(staff.locator('[data-shell-header]')).toBeHidden();
  await staff
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('button', { name: 'More' })
    .click();
  await expect(
    staff.locator('section[data-phone-screen]').getByTestId('account-menu'),
  ).toBeVisible();
  await staff
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('button', { name: 'Queue' })
    .click();

  const callNext = staff.getByRole('button', { name: /^Call next/ });
  await callNext.click();
  const toast = staff.locator('[data-placement]').getByText(/^Called /);
  await expect(toast).toBeVisible();
  const a = (await toast.boundingBox())!;
  const b = (await callNext.boundingBox())!;
  const overlaps = a.y < b.y + b.height && b.y < a.y + a.height;
  expect(overlaps).toBe(false);
  await expect(callNext).toBeEnabled();
  await expectNoSeriousA11yViolations(staff);
});

// U1 (#207): on a phone the dock stays pinned and names who Call next takes; a guest opens as a sheet.

test('phone: the Call next dock names the next guest and stays on screen', async ({
  devices,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'phone layout'); // #207
  const { staff } = devices;
  const queue = await freshQueue();
  await staff.setViewportSize({ width: 390, height: 664 });
  await staff.addInitScript(() =>
    localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
  );
  // Enough guests that the line scrolls: the dock then pins to the bottom edge.
  for (const name of ['Dock Dana', 'Dock Dev', 'Dock Dee', 'Dock Dot', 'Dock Dax', 'Dock Dil'])
    await guestJoins(name, queue.id);
  await openQueue(staff, queue.id);

  const dock = staff.getByTestId('call-dock');
  await expect(dock.getByRole('button', { name: 'Call next · Dock Dana' })).toBeVisible();
  const viewport = staff.viewportSize()!;
  const box = (await dock.boundingBox())!;
  // Pinned to the bottom, just above the tab bar.
  const bar = (await staff.getByRole('navigation', { name: 'Sections' }).boundingBox())!;
  expect(Math.abs(box.y + box.height - bar.y)).toBeLessThanOrEqual(1);
  expect(bar.y + bar.height).toBeGreaterThan(viewport.height - 4);

  // The guest sheet rises from the bottom edge, with the name as its way in.
  await staff.getByRole('button', { name: 'Dock Dana', exact: true }).click();
  const sheet = staff.getByRole('dialog');
  await expect(sheet).toBeVisible();
  const sheetBox = (await sheet.boundingBox())!;
  expect(sheetBox.width).toBeGreaterThan(viewport.width - 4);
  expect(sheetBox.y + sheetBox.height).toBeGreaterThan(viewport.height - 4);
});

test('phone: swiping a row right calls the guest, with Undo', async ({ devices }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'touch layout'); // #207
  const { staff } = devices;
  await staff.addInitScript(() =>
    localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
  );
  const queue = await freshQueue();
  await guestJoins('Swipe Sam', queue.id);
  await openQueue(staff, queue.id);
  await staff.getByLabel('My counter').selectOption({ index: 1 });

  const row = staff.getByTestId('section-waiting').getByTestId('visit').first();
  await row.evaluate((li) => {
    const el = li.firstElementChild!;
    const fire = (type: string, x: number) =>
      el.dispatchEvent(
        new PointerEvent(type, { pointerType: 'touch', clientX: x, clientY: 300, bubbles: true }),
      );
    // The row follows the finger (slice 2), so a swipe needs moves between down and up.
    fire('pointerdown', 20);
    for (const x of [40, 120, 200, 300, 420]) fire('pointermove', x);
    fire('pointerup', 420);
  });
  await expect(staff.getByTestId('section-called').getByTestId('visit').first()).toContainText(
    'Swipe Sam',
  );
  await expect(staff.getByRole('button', { name: 'Undo' })).toBeVisible();
});

// U2 (#212): bottom tabs on a phone; Inbox lists guests who wrote; More holds the settings.
test('phone: tabs switch between Queue, Today, Inbox and More', async ({ devices }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'phone layout'); // #212
  const { staff } = devices;
  await staff.setViewportSize({ width: 390, height: 844 });
  await staff.addInitScript(() =>
    localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
  );
  const queue = await freshQueue();
  await guestJoins('Tabs Tess', queue.id);
  await openQueue(staff, queue.id);

  const tabs = staff.getByRole('navigation', { name: 'Sections' });
  await expect(tabs).toBeVisible();
  await tabs.getByRole('button', { name: 'Inbox' }).click();
  await expect(staff.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  await expect(staff.getByTestId('call-dock')).toBeHidden();

  await tabs.getByRole('button', { name: 'More' }).click();
  await expect(staff.locator('section[data-phone-screen]').getByLabel('My counter')).toBeVisible();
  await expect(staff.getByRole('link', { name: 'Open Admin on the web' })).toBeVisible();
  // P4: the Alerts section is there; without a push key in the test build it says so instead of offering a switch.
  await expect(staff.getByRole('region', { name: 'Alerts', exact: true })).toBeVisible();

  await tabs.getByRole('button', { name: 'Queue' }).click();
  await expect(staff.getByTestId('call-dock')).toBeVisible();
  // The dock rides above the tab bar, not under it.
  const dock = (await staff.getByTestId('call-dock').boundingBox())!;
  const bar = (await tabs.boundingBox())!;
  expect(dock.y + dock.height).toBeLessThanOrEqual(bar.y + 1);
});

// U3 (#214): landscape keeps the selected guest open beside the line; portrait slides it over.
for (const mode of [
  { name: 'landscape', width: 1194, height: 834 },
  { name: 'portrait', width: 834, height: 1194 },
]) {
  test(`ipad ${mode.name}: a guest's name opens the details ${mode.name === 'landscape' ? 'in the pane' : 'as a slide-over'}`, async ({
    devices,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad', 'tablet layout'); // #214
    const { staff } = devices;
    await staff.setViewportSize({ width: mode.width, height: mode.height });
    await staff.addInitScript(() =>
      localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
    );
    const queue = await freshQueue();
    await guestJoins('Pane Pia', queue.id);
    await openQueue(staff, queue.id);

    await staff.getByRole('button', { name: 'Pane Pia', exact: true }).click();
    if (mode.name === 'landscape') {
      const pane = staff.getByTestId('guest-pane');
      await expect(pane.getByRole('region', { name: /Details for/ })).toBeVisible();
      await expect(staff.getByRole('dialog')).toHaveCount(0);
      // The line stays usable beside the pane.
      const row = (await staff.getByTestId('visit').first().boundingBox())!;
      const box = (await pane.boundingBox())!;
      expect(row.x + row.width).toBeLessThanOrEqual(box.x);
    } else {
      const sheet = staff.getByRole('dialog');
      await expect(sheet).toBeVisible();
      const box = (await sheet.boundingBox())!;
      expect(box.x + box.width).toBeGreaterThan(mode.width - 4);
      expect(box.width).toBeLessThan(mode.width * 0.6);
    }
  });
}

// Slice 7: landscape tablets get a sidebar of lines and screens beside the line and the guest pane.
test('ipad landscape: the sidebar switches lines and screens, and the pane keeps the guest', async ({
  devices,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'tablet layout'); // #264
  const { staff } = devices;
  await staff.setViewportSize({ width: 1194, height: 834 });
  await staff.addInitScript(() =>
    localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
  );
  const queue = await freshQueue();
  await guestJoins('Side Sia', queue.id);
  await openQueue(staff, queue.id);

  const sidebar = staff.getByTestId('tablet-sidebar');
  await expect(sidebar).toBeVisible();
  await expect(staff.locator('[data-phone-tabbar]')).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: new RegExp(queue.name) })).toHaveAttribute(
    'aria-current',
    'page',
  );

  // The line, the dock and the pane sit side by side, none over another.
  const row = staff.getByRole('button', { name: 'Side Sia', exact: true });
  await row.click();
  const pane = (await staff.getByTestId('guest-pane').boundingBox())!;
  const dock = (await staff.getByTestId('call-dock').boundingBox())!;
  const side = (await sidebar.boundingBox())!;
  expect(dock.x).toBeGreaterThanOrEqual(side.x + side.width - 1);
  expect(dock.x + dock.width).toBeLessThanOrEqual(pane.x + 1);
  await expect(
    staff.getByTestId('guest-pane').getByRole('region', { name: /Details for/ }),
  ).toBeVisible();

  // The pane is the phone guest sheet: the next step is its one filled button.
  await expect(
    staff.getByTestId('guest-pane').getByRole('button', { name: 'Call Side Sia' }),
  ).toBeVisible();
  await sidebar.getByRole('button', { name: 'Inbox' }).click();
  await expect(staff.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  await expect(staff.getByTestId('call-dock')).toBeHidden();
  await sidebar.getByRole('button', { name: 'More' }).click();
  await expect(staff.locator('section[data-phone-screen]').getByLabel('My counter')).toBeVisible();
  await sidebar.getByRole('button', { name: new RegExp(queue.name) }).click();
  await expect(staff.getByTestId('call-dock')).toBeVisible();
  await expectNoSeriousA11yViolations(staff);
});

// U4 (#216): a failed refresh hides the list while online instead of leaving stale guests to act on.
test('a failed refresh hides the line and offers Retry, which brings it back', async ({
  devices,
}) => {
  test.setTimeout(60_000);
  const { staff } = devices;
  const queue = await freshQueue();
  await guestJoins('Stale Stu', queue.id);
  await openQueue(staff, queue.id);
  await expect(staff.getByRole('button', { name: 'Stale Stu', exact: true })).toBeVisible();

  await staff.route('**/rest/v1/staff_visits*', (route) => route.abort());
  // A new guest pulses the location, so the console refetches and the refetch fails.
  await guestJoins('Pulse Pat', queue.id);
  await expect(staff.getByText("Couldn't load the list")).toBeVisible({ timeout: 30_000 });
  await expect(staff.getByRole('button', { name: 'Stale Stu', exact: true })).toHaveCount(0);

  await staff.unroute('**/rest/v1/staff_visits*');
  await staff.getByRole('button', { name: 'Try again' }).click();
  await expect(staff.getByRole('button', { name: 'Stale Stu', exact: true })).toBeVisible();
});
