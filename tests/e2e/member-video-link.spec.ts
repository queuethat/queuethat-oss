import { expect, test } from './fixtures.ts';

// #277 part 2: an owner sets a team member's meeting link in Team settings; a bad link is refused.
test.use({ staffUser: 'owner' });

test('an owner sets a video link for a team member', async ({ devices }) => {
  const page = devices.staff;
  await page.goto('/admin/team');
  const trigger = page.getByRole('button', { name: /^Video link for / }).first();
  await trigger.click();
  const field = page.getByLabel('Meeting link');
  await field.fill('https://evil.example/j/1');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert')).toContainText('Use the meeting link itself');
  await field.fill('https://meet.google.com/abc-defg-hij');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(trigger).toHaveText('Video link set');

  // It reads back, and clearing it removes it.
  await trigger.click();
  await expect(field).toHaveValue('https://meet.google.com/abc-defg-hij');
  await field.fill('');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(trigger).toHaveText('Video link');
});
