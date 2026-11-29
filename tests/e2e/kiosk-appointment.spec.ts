import postgres from 'postgres';
import { randomUUID } from 'node:crypto';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { openKiosk, service, shop } from './support/kiosk.ts';

// #173 (audit K-1): a booked guest checks in at the kiosk with their first name and the last four digits of the
// phone they booked with, and gets the ticket; the kiosk never learns the booking or a link. The rules and the
// rate limit are pgTAP (rpc/kiosk_check_in.test.sql).
test.use({ staffUser: null });
test.skip(process.env.E2E_PILOT === '1', 'needs the service role to set up an appointment'); // #173

const ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ??
  'postgresql://supabase_admin:postgres@127.0.0.1:55322/postgres';

async function bookedFor(
  orgId: string,
  queueId: string,
  name: string,
  phone: string,
  minutes: number,
) {
  const { data: queue } = await service
    .schema('app')
    .from('queues')
    .select('location_id')
    .eq('id', queueId)
    .single();
  const locationId = queue!.location_id as string;
  const { data: svc, error } = await service
    .schema('app')
    .from('services')
    .insert({ org_id: orgId, location_id: locationId, name: 'Cut', expected_minutes: 20 })
    .select('id')
    .single();
  if (error) throw error;
  await service
    .schema('app')
    .from('queue_services')
    .insert({ org_id: orgId, location_id: locationId, queue_id: queueId, service_id: svc.id });
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      await tx`select private.set_actor('system', null, 'test', 'test')`;
      await tx`insert into app.appointments (org_id, location_id, service_id, queue_id, starts_at, ends_at, local_date,
                                             guest_name, guest_phone_e164, source, idempotency_key, guest_token_hash)
               values (${orgId}, ${locationId}, ${svc.id}, ${queueId},
                       now() + ${minutes} * interval '1 minute', now() + (${minutes} + 20) * interval '1 minute',
                       private.service_day(${locationId}), ${name}, ${phone}, 'guest', ${randomUUID()},
                       private.token_hash(${randomUUID()}))`;
    });
  } finally {
    await sql.end();
  }
}

test('a booked guest checks in at the kiosk and gets a ticket, without a link @core', async ({
  devices,
}) => {
  const { staff: kiosk } = devices;
  const { queueId, orgId, code } = await shop();
  await bookedFor(orgId, queueId, 'Dana Fox', '+15551230042', 10);
  await openKiosk(kiosk, code);

  await kiosk.getByRole('button', { name: 'I have an appointment' }).click();
  await expectNoSeriousA11yViolations(kiosk);
  await kiosk.getByLabel('First name').fill('dana');
  await kiosk.getByLabel(/Last 4 digits/).fill('9999');
  await kiosk.getByRole('button', { name: 'Check me in' }).click();
  await expect(kiosk.getByRole('alert')).toContainText("couldn't find an appointment");

  await kiosk.getByLabel(/Last 4 digits/).fill('0042');
  await kiosk.getByRole('button', { name: 'Check me in' }).click();
  await expect(kiosk.getByTestId('kiosk-ticket')).toHaveText(/^K\d+$/);
  await expect(kiosk.getByRole('img', { name: /QR code/ })).toHaveCount(0);
});

test('before the window opens the kiosk says to come back', async ({ devices }) => {
  const { staff: kiosk } = devices;
  const { queueId, orgId, code } = await shop();
  await bookedFor(orgId, queueId, 'Eli Park', '+15551230077', 150);
  await openKiosk(kiosk, code);
  await kiosk.getByRole('button', { name: 'I have an appointment' }).click();
  await kiosk.getByLabel('First name').fill('Eli');
  await kiosk.getByLabel(/Last 4 digits/).fill('0077');
  await kiosk.getByRole('button', { name: 'Check me in' }).click();
  await expect(kiosk.getByRole('alert')).toContainText('opens 30 minutes before');
});
