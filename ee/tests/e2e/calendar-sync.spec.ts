// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { createClient } from '@supabase/supabase-js';
import { demo, demoUsers } from '../../../tests/fixtures/demo.ts';
import { expect, expectNoSeriousA11yViolations, test } from '../../../tests/e2e/fixtures.ts';
import { supabaseEnv } from '../../../tests/e2e/support/env.ts';

// #282: a staff member's own calendar connection on Account > Calendar. Google and Microsoft are
// never contacted: the calendar-oauth function is answered by the test (as if the deployment set up
// both apps), and the connection row is written with the service role. Token handling, busy time,
// write-back and disconnect are covered by pgTAP (integrations/calendar_sync) and the function tests.

const { url, serviceRoleKey } = supabaseEnv();
const db = createClient(url, serviceRoleKey, { auth: { persistSession: false } }).schema('app');

test('AC5: a calendar that needs reconnecting shows a prompt on the page and a banner on the console', async ({
  devices,
}, testInfo) => {
  const { staff } = devices;
  // each project owns one provider's row, so projects running at once never share a row
  const provider = testInfo.project.name === 'desktop-chrome' ? 'google' : 'microsoft';
  const label = provider === 'google' ? 'Google Calendar' : 'Outlook calendar';
  await staff.route('**/functions/v1/calendar-oauth', (route) =>
    route.fulfill({ json: { providers: ['google', 'microsoft'] } }),
  );
  await db
    .from('calendar_connections')
    .delete()
    .eq('org_id', demo.orgId)
    .eq('user_id', demoUsers.e2eStaff.id)
    .eq('provider', provider);
  const { error } = await db.from('calendar_connections').insert({
    org_id: demo.orgId,
    user_id: demoUsers.e2eStaff.id,
    provider,
    status: 'reauth_required',
    error_code: 'invalid_grant',
  });
  expect(error).toBeNull();
  try {
    await staff.goto('/admin/account/calendar');
    const card = staff.getByTestId('calendar-sync');
    await expect(card.getByRole('heading', { name: 'Block my busy time' })).toBeVisible();
    const row = card.getByTestId(`calendar-${provider}`);
    await expect(row.getByText(label)).toBeVisible();
    await expect(row.getByRole('alert')).toContainText('stopped answering');
    await expect(row.getByRole('button', { name: 'Reconnect' })).toBeVisible();
    await expectNoSeriousA11yViolations(staff);

    await staff.goto('/staff');
    const banner = staff.getByTestId('calendar-reauth-banner');
    await expect(banner).toContainText('needs reconnecting');
    await banner.getByRole('link', { name: 'Reconnect calendar' }).click();
    await expect(staff).toHaveURL(/\/admin\/account\/calendar$/);
  } finally {
    await db
      .from('calendar_connections')
      .delete()
      .eq('org_id', demo.orgId)
      .eq('user_id', demoUsers.e2eStaff.id)
      .eq('provider', provider);
  }
});

test('a deployment without calendar apps shows no calendar connection at all', async ({
  devices,
}) => {
  const { staff } = devices;
  await staff.route('**/functions/v1/calendar-oauth', (route) =>
    route.fulfill({ json: { providers: [] } }),
  );
  await staff.goto('/admin/account/calendar');
  await expect(staff.getByRole('button', { name: 'Create a calendar link' })).toBeVisible();
  await expect(staff.getByTestId('calendar-sync')).toHaveCount(0);
});
