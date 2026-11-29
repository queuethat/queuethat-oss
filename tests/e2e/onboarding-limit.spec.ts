import postgres from 'postgres';
import { expect, test } from './fixtures.ts';
import { confirmedAccount, NEW_ACCOUNT_PASSWORD, readAs } from './support/accounts.ts';

// #172: a plan's queue limit never dead-ends the wizard. The owner is told the limit by name, the
// count fits it, and coming back later resumes at the last step instead of an empty console.
test.use({ staffUser: null });

const ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:55322/postgres';

const BARBER = {
  key: 'e2e_limit_barber',
  version: 1,
  name: { en: 'Limit barber shop' },
  description: { en: 'Barbers with their own lines' },
  providers: { noun: { en: 'barber' }, default_count: 2, pool: true },
  queues: [
    {
      name: { en: 'Chairs' },
      prefix: 'C',
      show_eta: true,
      services: [{ name: { en: 'Haircut' }, minutes: 30 }],
    },
  ],
  resources: [],
  form: null,
};

test.beforeAll(async () => {
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql`insert into app.template_catalog (key, version, payload, tier, mode)
      values (${BARBER.key}, 1, ${sql.json(BARBER)}, 3, 'walk_in') on conflict do nothing`;
  } finally {
    await sql.end();
  }
});

test('a limit of 2: refused by name, resumed at the last step with the count fitted', async ({
  devices,
}) => {
  const { staff } = devices;
  const email = await confirmedAccount();
  await staff.goto('/auth/sign-in?next=%2Fonboarding');
  await staff.getByLabel('Email').fill(email);
  await staff.getByLabel('Password').fill(NEW_ACCOUNT_PASSWORD);
  await staff.getByRole('button', { name: 'Sign in', exact: true }).click();
  // clock-ok: Date.now() only makes the business name unique.
  await staff.getByLabel('Business name').fill(`Barbers ${Date.now()}`);
  await staff.getByRole('button', { name: 'Next' }).click();
  await staff.getByLabel('Location name').fill('Main Street');
  await staff.getByLabel('Time zone').fill('America/Winnipeg');
  await staff.getByRole('button', { name: 'Next' }).click();
  await staff.getByLabel('Search templates').fill('limit barber');

  // The business does not exist yet, so the first attempt learns the limit from the refusal.
  let refused = false;
  await staff.route('**/rpc/apply_industry_template', async (route) => {
    if (refused) return route.continue();
    refused = true;
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      json: { code: 'P0001', message: 'plan_limit_reached', details: '2', hint: null },
    });
  });
  await staff.getByLabel('How many? (one line per barber)').fill('2');
  await staff.getByLabel('Name of barber 1').fill('Sam');
  await staff.getByLabel('Name of barber 2').fill('Alex');
  await staff.getByRole('button', { name: 'Create my business' }).click();
  await expect(
    staff.getByText('This location has all the queues its plan allows: 2.'),
  ).toBeVisible();
  await expect(staff.getByText(/Choose fewer people/)).toBeVisible();
  await expect(staff.getByText(/Something went wrong/)).toHaveCount(0);

  // The plan now really has a limit of 2. Leaving and coming back lands on the last step, not an empty console.
  const [orgs] = (await readAs(email, ['organizations?select=id'])) as { id: string }[][];
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql`insert into app.org_entitlements (org_id, key, value, reason)
      values (${orgs![0]!.id}, 'limit.queues', '2', 'e2e')`;
  } finally {
    await sql.end();
  }
  await staff.goto('/staff');
  await expect(staff).toHaveURL(/\/onboarding/);
  await expect(staff.getByText(/Your business is created/)).toBeVisible();
  await staff.getByLabel('Search templates').fill('limit barber');
  await expect(staff.getByText(/Your plan allows 2 lines at one location/)).toBeVisible();
  // Two barbers plus the shared line would be 3 lines: the shared line is off and cannot be added.
  await expect(staff.getByLabel('Add an “Anyone available” line')).not.toBeChecked();
  await expect(staff.getByLabel('Add an “Anyone available” line')).toBeDisabled();
  await staff.getByRole('button', { name: 'Create my business' }).click();
  await expect(staff.getByText('Your line is live')).toBeVisible();
  const [queues] = await readAs(email, ['queues?select=name,kind&order=name']);
  expect(queues).toEqual([
    { name: 'Alex', kind: 'provider' },
    { name: 'Sam', kind: 'provider' },
  ]);
});

test('no template matches: "Start blank instead" is a button, and a blank start is offered up front', async ({
  devices,
}) => {
  const { staff } = devices;
  const email = await confirmedAccount();
  await staff.goto('/auth/sign-in?next=%2Fonboarding');
  await staff.getByLabel('Email').fill(email);
  await staff.getByLabel('Password').fill(NEW_ACCOUNT_PASSWORD);
  await staff.getByRole('button', { name: 'Sign in', exact: true }).click();
  // clock-ok: Date.now() only makes the business name unique.
  await staff.getByLabel('Business name').fill(`Odd shop ${Date.now()}`);
  await staff.getByRole('button', { name: 'Next' }).click();
  await staff.getByLabel('Location name').fill('Main Street');
  await staff.getByLabel('Time zone').fill('America/Winnipeg');
  await staff.getByRole('button', { name: 'Next' }).click();
  await expect(staff.getByRole('button', { name: /Can't find your business type/ })).toBeVisible();
  await staff.getByLabel('Search templates').fill('zzqxj');
  await expect(staff.getByText('No template matches')).toBeVisible();
  await staff.getByRole('button', { name: 'Start blank instead' }).first().click();
  await staff.getByLabel('Queue name').fill('Counter');
  await staff.getByRole('button', { name: 'Create my business' }).click();
  await expect(staff.getByText('Your line is live')).toBeVisible();
  const [queues] = await readAs(email, ['queues?select=name']);
  expect(queues).toEqual([{ name: 'Counter' }]);
});
