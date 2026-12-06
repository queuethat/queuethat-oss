import type { Page } from '@playwright/test';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { guestJoins, openQueue } from './support/console.ts';
import { freshQueue } from './support/queues.ts';

// Staff app redesign, slice 4 (#248): on a phone, pulling down from the top reveals search and a
// longer pull refreshes the lists. The Search icon and the title menu's Refresh do the same.

test.beforeEach(async ({ devices }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'phone layout'); // #248
  await devices.staff.setViewportSize({ width: 390, height: 844 });
  await devices.staff.addInitScript(() =>
    localStorage.setItem('qm.console.hints', JSON.stringify(['callNext', 'undo', 'shortcuts'])),
  );
});

/**
 * A finger on the header moving `travel` px down. Synthetic touch events, built the same way in
 * every engine (WebKit has no CDP touch input). `release: false` leaves the finger down.
 */
async function pull(page: Page, travel: number, { release = true } = {}) {
  await page.evaluate(
    ({ travel, release }) => {
      const at = document.querySelector('[data-testid="phone-header"]')!;
      const fire = (type: string, y: number | null) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        const touches = y === null ? [] : [{ clientX: 200, clientY: y }];
        Object.defineProperty(event, 'touches', { value: touches });
        at.dispatchEvent(event);
      };
      fire('touchstart', 150);
      for (let y = 150; y <= 150 + travel; y += 15) fire('touchmove', y);
      fire('touchmove', 150 + travel);
      if (release) fire('touchend', null);
    },
    { travel, release },
  );
}

const release = (page: Page) =>
  page.evaluate(() => {
    const event = new Event('touchend', { bubbles: true });
    Object.defineProperty(event, 'touches', { value: [] });
    window.dispatchEvent(event);
  });

/** Counts reads of the live visit list from now on. */
function countListReads(page: Page) {
  const seen = { n: 0 };
  page.on('request', (r) => {
    if (r.url().includes('/rest/v1/staff_visits')) seen.n += 1;
  });
  return seen;
}

test('a short pull does nothing, a medium pull reveals search and it stays', async ({
  devices,
}) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await guestJoins('Pull Pia', queue.id);
  await openQueue(staff, queue.id);
  const field = staff.getByRole('searchbox', { name: 'Search guests' });
  await expect(field).toHaveCount(0);

  await pull(staff, 50);
  await expect(field).toHaveCount(0);

  await pull(staff, 130, { release: false });
  await expect(staff.getByTestId('pull')).toHaveAttribute('data-phase', 'search');
  await expect(staff.getByTestId('pull')).toContainText('Pull further to refresh');
  await release(staff);
  await expect(field).toBeVisible();
  // It sits under the title, above the list.
  const fieldY = (await field.boundingBox())!.y;
  expect(fieldY).toBeLessThan((await staff.getByTestId('section-waiting').boundingBox())!.y);
  await field.fill('Pull Pia');
  await expect(staff.getByTestId('search-hit')).toContainText('Pull Pia');
  // Filters moved behind one button and open in a sheet.
  await staff.getByRole('button', { name: 'Filters' }).click();
  await expect(staff.getByRole('dialog', { name: 'Filters' })).toBeVisible();
  await expectNoSeriousA11yViolations(staff);
});

test('a long pull refetches the list and says Updating until it settles', async ({ devices }) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await guestJoins('Pull Quin', queue.id);
  await openQueue(staff, queue.id);
  const reads = countListReads(staff);

  await pull(staff, 260, { release: false });
  await expect(staff.getByTestId('pull')).toHaveAttribute('data-phase', 'refresh');
  await expect(staff.getByTestId('pull')).toContainText('Release to refresh');
  const read = staff.waitForRequest((r) => r.url().includes('/rest/v1/staff_visits'));
  await release(staff);
  await read;
  await expect(staff.getByRole('status').filter({ hasText: 'Updating' })).toBeAttached();
  await expect(staff.getByTestId('pull')).not.toContainText('Updating');
  expect(reads.n).toBeGreaterThanOrEqual(1);
  // A long pull passes the search point, so search is out too.
  await expect(staff.getByRole('searchbox', { name: 'Search guests' })).toBeVisible();
  await expect(staff.getByTestId('section-waiting')).toContainText('Pull Quin');
});

test('a sideways drag is a row swipe, not a pull', async ({ devices }) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await openQueue(staff, queue.id);
  await staff.evaluate(() => {
    const at = document.querySelector('[data-testid="phone-header"]')!;
    const fire = (type: string, x: number, y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: [{ clientX: x, clientY: y }] });
      at.dispatchEvent(event);
    };
    fire('touchstart', 100, 150);
    fire('touchmove', 140, 155);
    fire('touchmove', 140, 400);
  });
  await expect(staff.getByTestId('pull')).not.toHaveAttribute('data-phase');
  await release(staff);
  await expect(staff.getByRole('searchbox', { name: 'Search guests' })).toHaveCount(0);
});

test('without the gesture: the Search icon focuses search, the title menu refreshes', async ({
  devices,
}) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await openQueue(staff, queue.id);

  await staff.getByRole('button', { name: 'Find a guest' }).click();
  await expect(staff.getByRole('searchbox', { name: 'Search guests' })).toBeFocused();

  const read = staff.waitForRequest((r) => r.url().includes('/rest/v1/staff_visits'));
  await staff.getByRole('button', { name: /switch line or view/ }).click();
  await staff.getByRole('menuitem', { name: 'Refresh' }).click();
  await read;
  await expect(staff.getByRole('status').filter({ hasText: 'Updating' })).toBeAttached();
});

test('on Today a pull refreshes but reveals no search', async ({ devices }) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await openQueue(staff, queue.id);
  await staff
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('button', { name: 'Today' })
    .click();

  const read = staff.waitForRequest((r) => r.url().includes('/rest/v1/'));
  await staff.evaluate(() => {
    const fire = (type: string, y: number | null) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', {
        value: y === null ? [] : [{ clientX: 200, clientY: y }],
      });
      document.body.dispatchEvent(event);
    };
    fire('touchstart', 150);
    for (let y = 150; y <= 410; y += 15) fire('touchmove', y);
    fire('touchend', null);
  });
  await read;
  await expect(staff.getByRole('status').filter({ hasText: 'Updating' })).toBeAttached();
  await expect(staff.getByRole('searchbox', { name: 'Search guests' })).toHaveCount(0);
});

test('Cancel clears and closes search; idle search closes itself on scroll or tab change', async ({
  devices,
}) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await guestJoins('Pull Rae', queue.id);
  await openQueue(staff, queue.id);
  const field = staff.getByRole('searchbox', { name: 'Search guests' });
  const scroll = () => staff.evaluate(() => window.dispatchEvent(new Event('scroll')));

  // The label is for screen readers only on the phone.
  await pull(staff, 130);
  await expect(field).toBeVisible();
  const label = await staff.getByText('Search guests', { exact: true }).boundingBox();
  expect(label!.width).toBeLessThanOrEqual(1);

  // In use (text typed, focus or not): scrolling never closes it. Cancel clears and closes.
  await field.fill('Rae');
  await field.blur();
  await scroll();
  await expect(field).toHaveValue('Rae');
  await staff.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(field).toHaveCount(0);
  await pull(staff, 130);
  await expect(field).toHaveValue('');

  // Empty and unfocused: a scroll closes it.
  await scroll();
  await expect(field).toHaveCount(0);

  // Empty and unfocused: leaving the tab closes it.
  await pull(staff, 130);
  const tabs = staff.getByRole('navigation', { name: 'Sections' });
  await tabs.getByRole('button', { name: 'Today' }).click();
  await tabs.getByRole('button', { name: 'Queue' }).click();
  await expect(field).toHaveCount(0);
});

test('a filter keeps search open and the Filters button counts it', async ({ devices }) => {
  const { staff } = devices;
  const queue = await freshQueue();
  await guestJoins('Pull Sol', queue.id);
  await openQueue(staff, queue.id);
  const field = staff.getByRole('searchbox', { name: 'Search guests' });

  await pull(staff, 130);
  await staff.getByRole('button', { name: 'Filters' }).click();
  const sheet = staff.getByRole('dialog', { name: 'Filters' });
  await sheet.getByRole('button', { name: 'Waiting', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(staff.getByRole('button', { name: /^Filters/ })).toContainText('1');
  await expect(staff.getByLabel('1 filter on')).toBeVisible();

  await staff.evaluate(() => window.dispatchEvent(new Event('scroll')));
  const tabs = staff.getByRole('navigation', { name: 'Sections' });
  await tabs.getByRole('button', { name: 'Today' }).click();
  await tabs.getByRole('button', { name: 'Queue' }).click();
  await expect(field).toBeVisible();
  // Cancel turns the filter off too, so nothing filters the list unseen.
  await staff.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(field).toHaveCount(0);
  await expect(staff.getByTestId('section-waiting')).toContainText('Pull Sol');
});
