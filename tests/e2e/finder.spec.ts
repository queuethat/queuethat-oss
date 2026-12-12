import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type { Page } from '@playwright/test';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { ownerOfNewBusiness } from './support/accounts.ts';
import { supabaseEnv } from './support/env.ts';

// #142/#143 location finder: /find/{org} lists an organization's locations, nearest first when the
// guest shares their position, and hands off to the join and booking pages. The guest's position
// never leaves the browser.

const env = supabaseEnv();
const service = createClient(env.url, env.serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const WINNIPEG = { latitude: 49.8951, longitude: -97.1384 };

/** A business with two listed locations (Winnipeg and Brandon, each with a line) and one hidden. */
async function chain() {
  const { slug: mainSlug } = await ownerOfNewBusiness();
  const { data: main, error } = await service
    .schema('app')
    .from('locations')
    .select('id, org_id, tz')
    .eq('slug', mainSlug)
    .single();
  if (error) throw error;
  const suffix = randomUUID().slice(0, 8);
  const orgSlug = `e2e-chain-${suffix}`;
  const brandonSlug = `e2e-brandon-${suffix}`;
  const hiddenSlug = `e2e-office-${suffix}`;
  const check = (r: { error: unknown }) => {
    if (r.error) throw r.error;
  };
  check(
    await service
      .schema('app')
      .from('locations')
      .update({
        name: 'Downtown Winnipeg',
        city: 'Winnipeg',
        postal_code: 'R3C 4T3',
        country_code: 'CA',
        lat: 49.8955,
        lng: -97.1385,
      })
      .eq('id', main.id),
  );
  check(
    await service
      .schema('app')
      .from('locations')
      .insert([
        {
          org_id: main.org_id,
          name: 'Brandon East',
          slug: brandonSlug,
          tz: main.tz,
          city: 'Brandon',
          postal_code: 'R7A 1B2',
          listed: true,
          country_code: 'CA',
          lat: 49.8485,
          lng: -99.95,
        },
        { org_id: main.org_id, name: 'Back office', slug: hiddenSlug, tz: main.tz, listed: false },
      ]),
  );
  const { data: locs } = await service
    .schema('app')
    .from('locations')
    .select('id, slug')
    .eq('org_id', main.org_id);
  check(
    await service
      .schema('app')
      .from('queues')
      .insert(
        locs!
          .filter((l) => l.slug !== hiddenSlug)
          .map((l) => ({
            org_id: main.org_id,
            location_id: l.id,
            name: 'Walk-ins',
            ticket_prefix: 'W',
          })),
      ),
  );
  check(
    await service
      .schema('app')
      .from('organizations')
      .update({ public_slug: orgSlug })
      .eq('id', main.org_id),
  );
  return { orgSlug, mainSlug, brandonSlug, hiddenSlug, orgId: main.org_id };
}

/** Every request body and URL the page sends, to prove the position stays on the device. */
function recordRequests(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (r) => sent.push(`${r.url()} ${r.postData() ?? ''}`));
  return sent;
}

test.describe('location finder', () => {
  test.use({ staffUser: null });

  test('with location shared: nearest first, live status, join hand-off, position never sent', async ({
    page,
    context,
  }) => {
    const { orgSlug, mainSlug, hiddenSlug } = await chain();
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation(WINNIPEG);
    const sent = recordRequests(page);

    await page.goto(`/find/${orgSlug}`);
    await expect(page.getByRole('status').filter({ hasText: '2 locations' })).toBeVisible();
    await page.getByRole('button', { name: 'Use my location' }).click();
    await expect(page.getByText('2 locations, nearest first')).toBeVisible();

    const cards = page.getByTestId('finder-card');
    await expect(cards.nth(0)).toContainText('Downtown Winnipeg');
    await expect(cards.nth(0)).toContainText(/\d+ m away/);
    await expect(cards.nth(1)).toContainText('Brandon East');
    await expect(cards.nth(1)).toContainText(/2\d\d km away/);
    await expect(page.getByText('Back office')).toHaveCount(0);
    await expect(cards.nth(0).getByTestId('finder-live')).toContainText(/Open|Closed/);
    await expectNoSeriousA11yViolations(page);

    const lat = String(WINNIPEG.latitude);
    const lng = String(WINNIPEG.longitude);
    expect(sent.filter((s) => s.includes(lat) || s.includes(lng))).toEqual([]);
    expect(sent.some((s) => s.includes(hiddenSlug))).toBe(false);

    await page.getByRole('link', { name: 'Join the line at Downtown Winnipeg' }).click();
    await expect(page).toHaveURL(new RegExp(`/q/${mainSlug}$`));
  });

  test('location denied: says so, and a typed postal code filters the list', async ({
    page,
    context,
  }) => {
    const { orgSlug } = await chain();
    await context.clearPermissions();
    await page.goto(`/find/${orgSlug}`);
    await page.getByRole('button', { name: 'Use my location' }).click();
    await expect(page.getByRole('alert')).toHaveText(/We can.t see your location/);
    await page.getByLabel('City, postal code or name').fill('r7a');
    await expect(page.getByText('1 location', { exact: true })).toBeVisible();
    await expect(page.getByTestId('finder-card')).toHaveCount(1);
    await expect(page.getByTestId('finder-card')).toContainText('Brandon East');
    await page.getByLabel('City, postal code or name').fill('calgary');
    await expect(page.getByText(/No locations match/)).toBeVisible();
    await expectNoSeriousA11yViolations(page);
  });

  test('a one-location business goes straight to its join page', async ({ page }) => {
    const { slug } = await ownerOfNewBusiness();
    const { data } = await service
      .schema('app')
      .from('locations')
      .select('org_id')
      .eq('slug', slug)
      .single();
    const orgSlug = `e2e-single-${randomUUID().slice(0, 8)}`;
    await service
      .schema('app')
      .from('organizations')
      .update({ public_slug: orgSlug })
      .eq('id', data!.org_id);
    await page.goto(`/find/${orgSlug}`);
    await expect(page).toHaveURL(new RegExp(`/q/${slug}$`));
  });

  test('an unknown finder address says not found', async ({ page }) => {
    await page.goto('/find/no-such-business-here');
    await expect(page.getByRole('heading', { name: /We couldn.t find this page/ })).toBeVisible();
  });
});
