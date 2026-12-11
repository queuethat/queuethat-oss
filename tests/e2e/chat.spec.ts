import postgres from 'postgres';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { guestJoins, openQueue, pickRowAction } from './support/console.ts';
import { freshQueue } from './support/queues.ts';

// 2B-G4 (#250): a guest message badges the staff row within 3 s and the reply reaches the guest.

const ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:55322/postgres';

async function enableChat(queueId: string) {
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql`update app.queues set chat_enabled = true where id = ${queueId}`;
  } finally {
    await sql.end();
  }
}

test('AC1: a guest message badges the row and the staff reply reaches the guest', async ({
  devices,
}) => {
  const queue = await freshQueue();
  await enableChat(queue.id);
  const { token } = await guestJoins('Chat Cleo', queue.id);
  const { guest, staff } = devices;
  await openQueue(staff, queue.id);
  await guest.goto(`/v/${token}`);

  await guest.getByRole('button', { name: 'Message the staff' }).click();
  await guest.getByLabel('Your message').fill('Running 5 min late');
  await expectNoSeriousA11yViolations(guest);
  await guest.getByRole('button', { name: 'Send' }).click();
  await expect(guest.getByRole('list').getByText('Running 5 min late')).toBeVisible();

  const row = staff.getByTestId('section-waiting').getByTestId('visit');
  await expect(row.getByTestId('chat-badge')).toBeVisible({ timeout: 3_000 });

  await pickRowAction(staff, 'Details');
  await staff.getByRole('button', { name: 'On our way' }).click();
  await expect(guest.getByText('On our way')).toBeVisible({ timeout: 3_000 });
});

test('#275: a texted reply reaches the staff chat and the answer goes back by text', async ({
  devices,
}) => {
  // Web chat stays off: a guest who texts is still heard.
  const queue = await freshQueue();
  const { token } = await guestJoins('Text Tara', queue.id);
  const { staff } = devices;
  const phone = `+1415555${1000 + Math.floor(Math.random() * 9000)}`;
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    const visit = await sql.begin(async (tx) => {
      await tx`select private.set_actor('system', null)`;
      const [row] = await tx<{ id: string; org_id: string }[]>`
        update app.visits set guest_phone_e164 = ${phone}
        where guest_token_hash = private.token_hash(${token}) returning id, org_id`;
      return row;
    });
    await openQueue(staff, queue.id);
    const [result] = await sql<{ handled_as: string }[]>`
      select (api.process_inbound_message(${visit!.org_id}, 'sms', ${phone}, '+14155550000',
        'Can I bring my son?', 'twilio', ${`e2e-${crypto.randomUUID()}`})).handled_as`;
    expect(result!.handled_as).toBe('chat');

    const row = staff.getByTestId('section-waiting').getByTestId('visit');
    await expect(row.getByTestId('chat-badge')).toBeVisible({ timeout: 3_000 });
    await pickRowAction(staff, 'Details');
    await expect(staff.getByText('Can I bring my son?')).toBeVisible();
    await expect(staff.getByText(/^\s*\(?By text\)?$/).first()).toBeVisible();
    await expect(staff.getByText('your reply goes to them by text too')).toBeVisible();
    await staff.getByRole('button', { name: 'On our way' }).click();
    await expect
      .poll(
        async () =>
          (
            await sql<{ n: number }[]>`
            select count(*)::int as n from app.notifications
            where visit_id = ${visit!.id} and template_key = 'reply_staff' and channel = 'sms'`
          )[0]!.n,
      )
      .toBe(1);
  } finally {
    await sql.end();
  }
});
