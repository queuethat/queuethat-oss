import { randomUUID } from 'node:crypto';
import { demo } from '../fixtures/demo.ts';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { ownerOfNewBusiness, readAs, signInTo } from './support/accounts.ts';

// #139 location finder admin: address parts on the location, the finder address and listed toggle.

test.describe('as an owner', () => {
  test.use({ staffUser: null });

  test('address parts save and survive a reload', async ({ devices }) => {
    const { staff } = devices;
    const { email } = await ownerOfNewBusiness();
    await signInTo(staff, email, '/admin/location');

    await staff.getByLabel('City or town').fill('Winnipeg');
    await staff.getByLabel('Province or state').fill('MB');
    await staff.getByLabel('Postal code').fill('R3C 4T3');
    await expect(staff.getByLabel('Show on the location finder')).toBeChecked();
    await staff.getByRole('button', { name: 'Save settings' }).click();
    await expect(staff.getByRole('status')).toHaveText('Settings saved.');

    await staff.reload();
    await expect(staff.getByLabel('City or town')).toHaveValue('Winnipeg');
    await expect(staff.getByLabel('Province or state')).toHaveValue('MB');
    await expect(staff.getByLabel('Postal code')).toHaveValue('R3C 4T3');
    const [locations] = await readAs(email, ['locations?select=city,region,postal_code,listed']);
    expect(locations).toEqual([
      { city: 'Winnipeg', region: 'MB', postal_code: 'R3C 4T3', listed: true },
    ]);
  });

  test('turns the finder on, hides a location and turns it off', async ({ devices }) => {
    const { staff } = devices;
    const { email } = await ownerOfNewBusiness();
    await signInTo(staff, email, '/admin/finder');
    await expect(staff.getByRole('heading', { name: 'Location finder' })).toBeVisible();
    await expect(
      staff.getByText('The finder is off. Choose an address to turn it on.'),
    ).toBeVisible();

    const slug = `e2e-finder-${randomUUID().slice(0, 8)}`;
    await staff.getByLabel('Address', { exact: true }).fill(slug);
    await staff.getByRole('button', { name: 'Turn on the finder' }).click();
    await expect(staff.getByRole('link', { name: new RegExp(`/find/${slug}$`) })).toBeVisible();
    await expect(staff.getByText('The finder is on and shows 1 location.')).toBeVisible();
    await expectNoSeriousA11yViolations(staff);

    await staff.reload();
    await expect(staff.getByLabel('Address', { exact: true })).toHaveValue(slug);

    const location = staff.getByTestId('finder-locations').getByRole('checkbox');
    await expect(location).toBeChecked();
    await location.uncheck();
    await expect(staff.getByText('The finder is on and shows 0 locations.')).toBeVisible();
    const [rows] = await readAs(email, ['locations?select=listed']);
    expect(rows).toEqual([{ listed: false }]);

    await staff.getByRole('button', { name: 'Turn off' }).click();
    await staff.getByRole('button', { name: 'Turn off the finder' }).click();
    await expect(
      staff.getByText('The finder is off. Choose an address to turn it on.'),
    ).toBeVisible();
    const [orgs] = await readAs(email, ['organizations?select=public_slug']);
    expect(orgs).toEqual([{ public_slug: null }]);
  });
});

test.describe('CSV import', () => {
  test.use({ staffUser: null });

  test("dry run, then apply: updates by slug, adds new, refuses another org's slug", async ({
    devices,
  }) => {
    const { staff } = devices;
    const { email, slug: ownSlug } = await ownerOfNewBusiness();
    const added = `e2e-import-${randomUUID().slice(0, 8)}`;
    const csv = [
      'name,slug,tz,city,postal_code,lat,lng,listed',
      `Main renamed,${ownSlug},,Winnipeg,R3C,49.9,-97.1,yes`,
      `Second shop,${added},America/Winnipeg,Brandon,R7A,49.8,-99.9,no`,
      `Not ours,${demo.locationSlug},America/Winnipeg,,,,,`,
      'No zone,,,,,,,',
    ].join('\n');
    await signInTo(staff, email, '/admin/finder');
    await staff.getByLabel('CSV file').setInputFiles({
      name: 'locations.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csv),
    });
    await expect(
      staff.getByText('2 to add, 1 to update, 1 with problems (skipped).'),
    ).toBeVisible();
    await expect(staff.getByTestId('import-plan')).toContainText(
      'A new location needs a time zone',
    );
    await expectNoSeriousA11yViolations(staff);
    // Dry run: nothing changed yet.
    const [before] = await readAs(email, ['locations?select=slug']);
    expect(before).toHaveLength(1);

    await staff.getByRole('button', { name: 'Apply 3 rows' }).click();
    await expect(staff.getByText('Done: 2 saved, 1 not saved.')).toBeVisible();
    await expect(
      staff.getByText(/Line 4 not saved: that slug belongs to a location of another organization/),
    ).toBeVisible();

    const [after] = await readAs(email, [
      'locations?select=name,slug,city,postal_code,lat,lng,listed&order=name',
    ]);
    expect(after).toEqual([
      {
        name: 'Main renamed',
        slug: ownSlug,
        city: 'Winnipeg',
        postal_code: 'R3C',
        lat: 49.9,
        lng: -97.1,
        listed: true,
      },
      {
        name: 'Second shop',
        slug: added,
        city: 'Brandon',
        postal_code: 'R7A',
        lat: 49.8,
        lng: -99.9,
        listed: false,
      },
    ]);
  });
});
