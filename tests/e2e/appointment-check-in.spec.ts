import postgres from 'postgres';
import { randomUUID } from 'node:crypto';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { bookAsGuest, bookableLocation, firstSlot } from './support/booking.ts';

// Audit B-3 (#173): a booked guest checks in from the appointment link, whether they hold the booking
// link or the one-off link in their email, and lands on the live status.
test.skip(process.env.E2E_PILOT === '1', 'needs the service role to set up a bookable location'); // #173

const ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ??
  'postgresql://supabase_admin:postgres@127.0.0.1:55322/postgres';

// clock-ok: books the first slot of the next three local days, whatever the hour
function dateIn(tz: string, offsetDays: number) {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
}

/** A booking for today, `minutes` from now: moved there as the clock would reach it, then turned into its visit. */
async function dueBooking(minutes: number) {
  const { slug, serviceId } = await bookableLocation('Europe/Berlin');
  const slot = await firstSlot(
    slug,
    serviceId,
    dateIn('Europe/Berlin', 1),
    dateIn('Europe/Berlin', 3),
  );
  const { token } = await bookAsGuest(slug, serviceId, slot, 'Dana');
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    return await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update app.appointments a
               set starts_at = now() + ${minutes} * interval '1 minute',
                   ends_at = now() + (${minutes} + 20) * interval '1 minute',
                   local_date = private.service_day(a.location_id)
               where a.guest_token_hash = private.token_hash(${token})`;
      await tx`set local session_replication_role = origin`;
      await tx`select private.materialize_due(now())`;
      const [row] = await tx<{ path: string }[]>`
        select private.mint_manage_path(a.id, ${randomUUID()}::uuid) as path
        from app.appointments a where a.guest_token_hash = private.token_hash(${token})`;
      return { token, manage: row!.path };
    });
  } finally {
    await sql.end();
  }
}

test('the appointment page offers check-in once the window opens, and moves to the live status', async ({
  devices,
}) => {
  const { guest } = devices;
  const far = await dueBooking(180);
  await guest.goto(`/a/${far.token}`);
  await expect(guest.getByTestId('appointment')).toBeVisible();
  await expect(guest.getByRole('button', { name: "I'm here, check me in" })).toHaveCount(0);

  const soon = await dueBooking(10);
  await guest.goto(`/a/${soon.token}`);
  await expectNoSeriousA11yViolations(guest);
  await guest.getByRole('button', { name: "I'm here, check me in" }).click();
  await expect(guest).toHaveURL(new RegExp(`/v/${soon.token}`));
  await expect(guest.getByTestId('position')).toBeVisible();
});

test('the link in the confirmation email checks in too', async ({ devices }) => {
  const { guest } = devices;
  const soon = await dueBooking(10);
  expect(soon.manage).not.toContain(soon.token);
  await guest.goto(soon.manage);
  await guest.getByRole('button', { name: "I'm here, check me in" }).click();
  await expect(guest).toHaveURL(new RegExp(`/v/${soon.manage.replace('/a/', '')}`));
  await expect(guest.getByTestId('position')).toBeVisible();
});
