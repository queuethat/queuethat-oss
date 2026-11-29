import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { newCode, pair, servePairDevice } from './support/pairing.ts';

// #180: under Screens, each TV's board settings sit beside a live preview of the real board with
// sample guests. A change shows in the preview at once and reaches the TV itself.

test.use({ staffUser: 'owner' });

test('board settings show live in the preview and reach the TV', async ({ devices }) => {
  const { staff, display } = devices;
  const name = `E2E preview TV ${crypto.randomUUID()}`;
  await servePairDevice(display);
  await display.goto('/display');
  await pair(display, await newCode('display', name));
  await expect(display.getByRole('heading', { name: 'Now serving' })).toBeVisible();

  await staff.setViewportSize({ width: 1280, height: 900 });
  await staff.goto('/admin/devices');
  const row = staff.getByTestId('device').filter({ hasText: name });
  await row.getByRole('button', { name: 'Board settings and preview' }).click();
  const frame = row.frameLocator('iframe[title="Preview of this screen\'s board"]');
  const board = frame.getByTestId('board');
  await expect(board).toHaveAttribute('data-layout', 'focus');
  await expect(frame.locator('.qb-body')).toHaveAttribute('data-arrange', 'columns');
  await expectNoSeriousA11yViolations(staff);

  // Each toggle shows in the preview straight away; the theme stays inside the frame.
  await row.getByText('Spotlight', { exact: true }).click();
  await expect(board).toHaveAttribute('data-layout', 'spotlight');
  await row.getByText('Dark', { exact: true }).click();
  await expect(frame.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(staff.locator('html')).not.toHaveAttribute('data-theme', 'dark');
  await row.getByLabel('Show queue names').click();
  await expect(row.getByLabel('Show queue names')).not.toBeChecked();
  await expect(frame.getByRole('heading', { name: 'Walk-ins' })).toHaveCount(0);

  // The sample switches: a call takes the big spot, one queue sits on its own, portrait stands.
  await row.getByText('Calling', { exact: true }).click();
  await expect(frame.getByTestId('call-hero')).toBeVisible();
  await expect(frame.locator('.qb-body')).toHaveAttribute('data-arrange', 'spotlight-call');
  await row.screenshot({ path: test.info().outputPath('preview-calling.png') });
  await row.getByText('One', { exact: true }).click();
  await expect(frame.locator('.qb-body')).toHaveAttribute('data-arrange', 'solo');
  await row.getByText('Portrait', { exact: true }).click();
  const box = await row.locator('iframe').boundingBox();
  expect(box!.height).toBeGreaterThan(box!.width);
  await row.screenshot({ path: test.info().outputPath('preview-portrait.png') });

  // The TV itself follows on its next read of the settings.
  await display.reload();
  await expect(display.getByTestId('board')).toHaveAttribute('data-layout', 'spotlight');
  await expect(display.locator('html')).toHaveAttribute('data-theme', 'dark');
});
