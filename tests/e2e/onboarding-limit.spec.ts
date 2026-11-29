import postgres from 'postgres';
import { expect, test } from './fixtures.ts';
import { confirmedAccount, NEW_ACCOUNT_PASSWORD, readAs } from './support/accounts.ts';

// #172: a plan's queue limit never dead-ends the wizard. The owner is told the limit by name, the
// count fits it, and coming back later resumes at the last step instead of an empty console.
test.use({ staffUser: null });

const ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:55322/postgres';

const BARBER = {
  key: 'e2e_limit_stylist',
  version: 1,
  name: { en: 'Stylist studio' },
  description: { en: 'Stylists with their own lines' },
  providers: { noun: { en: 'stylist' }, default_count: 2, pool: true },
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

async function startWizard(staff: import('@playwright/test').Page, email: string) {
  await staff.goto('/auth/sign-in?next=%2Fonboarding');
  await staff.getByLabel('Email').fill(email);
  await staff.getByLabel('Password').fill(NEW_ACCOUNT_PASSWORD);
  await staff.getByRole('button', { name: 'Sign in', exact: true }).click();
  // clock-ok: Date.now() only makes the business name unique.
  await staff.getByLabel('Business name').fill(`Studio ${Date.now()}`);
  await staff.getByRole('button', { name: 'Next' }).click();
  await staff.getByLabel('Location name').fill('Main Street');
  await staff.getByLabel('Time zone').fill('America/Winnipeg');
}

test('a limit of 2: the count is fitted before the owner presses Create, so nothing is refused', async ({
  devices,
}) => {
  const { staff } = devices;
  const email = await confirmedAccount();
  // The business is created at the end of step 2, so step 3 reads its plan's limit up front.
  await staff.route('**/rpc/org_entitlements', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as Record<string, Record<string, unknown>>;
    for (const org of Object.values(body)) org['limit.queues'] = 2;
    await route.fulfill({ response: res, json: body });
  });
  let applyCalls = 0;
  await staff.route('**/rpc/apply_industry_template', (route) => {
    applyCalls++;
    return route.continue();
  });
  await startWizard(staff, email);
  await staff.getByRole('button', { name: 'Next' }).click();
  await staff.getByLabel('Search templates').fill('stylist studio');
  await expect(staff.getByText(/Your plan allows 2 lines at one location/)).toBeVisible();
  await staff.getByLabel('How many? (one line per stylist)').fill('2');
  await staff.getByLabel('Name of stylist 1').fill('Sam');
  await staff.getByLabel('Name of stylist 2').fill('Alex');
  // Two barbers plus the shared line would be 3 lines: the shared line is off and cannot be added.
  await expect(staff.getByLabel('Add an “Anyone available” line')).not.toBeChecked();
  await expect(staff.getByLabel('Add an “Anyone available” line')).toBeDisabled();
  // The locked option says why, instead of just greying out.
  await expect(staff.getByText(/“Anyone available” is not on your plan/)).toBeVisible();
  await staff.getByRole('button', { name: 'Create my business' }).click();
  await expect(staff.getByText('Your line is live')).toBeVisible();
  expect(applyCalls).toBe(1);
  const [queues] = await readAs(email, ['queues?select=name,kind&order=name']);
  expect(queues).toEqual([
    { name: 'Alex', kind: 'provider' },
    { name: 'Sam', kind: 'provider' },
  ]);
});

test('closing the tab after step 2 resumes at the last step, not an empty console', async ({
  devices,
}) => {
  const { staff } = devices;
  const email = await confirmedAccount();
  await startWizard(staff, email);
  await staff.getByRole('button', { name: 'Next' }).click();
  await expect(staff.getByText(/Your business is created/)).toBeVisible();
  await staff.goto('/staff');
  await expect(staff).toHaveURL(/\/onboarding/);
  await expect(staff.getByText(/Your business is created/)).toBeVisible();
  await staff.getByRole('button', { name: /Can't find your business type/ }).click();
  await staff.getByLabel('Queue name').fill('Counter');
  await staff.getByRole('button', { name: 'Create my business' }).click();
  await expect(staff.getByText('Your line is live')).toBeVisible();
});

test('Back after step 2 edits the business that exists; the join address stays fixed', async ({
  devices,
}) => {
  const { staff } = devices;
  const email = await confirmedAccount();
  await startWizard(staff, email);
  await staff.getByRole('button', { name: 'Next' }).click();
  await expect(staff.getByText(/Your business is created/)).toBeVisible();
  await staff.getByRole('button', { name: 'Back' }).click();
  const slug = await staff.getByLabel('Join page address').inputValue();
  await expect(staff.getByLabel('Join page address')).toHaveAttribute('readonly', '');
  await staff.getByLabel('Location name').fill('Harbour Road');
  await staff.getByRole('button', { name: 'Back' }).click();
  await staff.getByLabel('Business name').fill('Renamed Studio');
  await staff.getByRole('button', { name: 'Next' }).click();
  await staff.getByRole('button', { name: 'Next' }).click();
  await staff.getByRole('button', { name: /Can't find your business type/ }).click();
  await staff.getByLabel('Queue name').fill('Counter');
  await staff.getByRole('button', { name: 'Create my business' }).click();
  await expect(staff.getByText('Your line is live')).toBeVisible();
  const [orgs, locations] = await readAs(email, [
    'organizations?select=name',
    'locations?select=name,slug',
  ]);
  expect(orgs).toEqual([{ name: 'Renamed Studio' }]);
  expect(locations).toEqual([{ name: 'Harbour Road', slug }]);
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
