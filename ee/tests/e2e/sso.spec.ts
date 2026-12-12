// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { createClient } from '@supabase/supabase-js';
import { demo, demoUsers } from '../../../tests/fixtures/demo.ts';
import { expect, expectNoSeriousA11yViolations, test } from '../../../tests/e2e/fixtures.ts';
import { supabaseEnv } from '../../../tests/e2e/support/env.ts';

// #326: single sign-on in the browser. The identity provider and the sso-oidc function are never
// contacted: the function's /start answer is played by the test, which sends the browser to /auth/sso
// with a real one-time token (minted with the service role, as the function does after verifying the
// ID token). The token exchange, the session and the redirect are the real app. The protocol and the
// sign-in decision are covered by the function's Deno tests and pgTAP (sso/sso_oidc).

const { url, serviceRoleKey } = supabaseEnv();
const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false } });

test.describe('sign in', () => {
  test.use({ staffUser: null });

  test('AC1: "Continue with single sign-on" signs a member in through /auth/sso', async ({
    devices,
  }) => {
    const { staff: page } = devices;
    const { data, error } = await admin.auth.admin.generateLink({
      type: 'magiclink',
      email: demoUsers.e2eStaff.email,
    });
    expect(error).toBeNull();
    const token = data.properties!.hashed_token;
    let asked = '';
    await page.route('**/functions/v1/sso-oidc/start**', (route) => {
      asked = new URL(route.request().url()).searchParams.get('email') ?? '';
      // WebKit cannot fulfil a 302, so the same hop is made by a page that replaces itself
      const target = `${new URL(page.url()).origin}/auth/sso#token_hash=${token}&type=magiclink`;
      return route.fulfill({
        contentType: 'text/html',
        body: `<script>location.replace(${JSON.stringify(target)})</script>`,
      });
    });
    await page.goto('/auth/sign-in');
    await page.getByLabel('Email').fill(demoUsers.e2eStaff.email);
    await expectNoSeriousA11yViolations(page);
    await page.getByRole('button', { name: 'Continue with single sign-on' }).click();
    await expect(page).toHaveURL(/\/staff/);
    expect(asked).toBe(demoUsers.e2eStaff.email);
    expect(page.url()).not.toContain('token_hash');
  });

  test('a failed sign-in explains itself and offers the way back', async ({ devices }) => {
    const { staff: page } = devices;
    await page.goto('/auth/sso?error=domain_not_verified');
    await expect(page.getByRole('alert')).toContainText(
      'not on a domain your organisation has verified',
    );
    await expectNoSeriousA11yViolations(page);
    await page.getByRole('link', { name: 'Back to sign in' }).click();
    await expect(page).toHaveURL(/\/auth\/sign-in/);
  });
});

test.describe('setup', () => {
  test.use({ staffUser: 'owner' });

  test('AC3: an owner connects a provider, claims a domain and sees the record to publish', async ({
    devices,
  }, testInfo) => {
    const { staff: page } = devices;
    const domain = `e2e-${testInfo.project.name}.sso.test`;
    await admin.schema('app').from('sso_connections').delete().eq('org_id', demo.orgId);
    await admin.schema('app').from('sso_domains').delete().eq('org_id', demo.orgId);
    try {
      await page.goto('/admin/x/sso');
      await expect(page.getByRole('heading', { name: 'Single sign-on', level: 1 })).toBeVisible();
      await page.getByLabel('Issuer URL').fill('https://idp.example.test');
      await page.getByLabel('Client ID').fill('e2e-client');
      await page.getByLabel('Client secret').fill('e2e-secret-value');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByText('A secret is saved')).toBeVisible();
      await expect(page.getByLabel('Client secret')).toHaveValue('');
      await page.getByLabel('Domain', { exact: true }).fill(domain);
      await page.getByRole('button', { name: 'Add domain' }).click();
      const row = page.getByTestId('sso-domain').filter({ hasText: domain });
      await expect(row).toContainText(`_queuethat-sso.${domain} TXT queuethat-sso=`);
      await expect(row).toContainText('Not verified');
      await expect(page.getByTestId('sso-redirect')).toContainText(
        '/functions/v1/sso-oidc/callback',
      );
      await expectNoSeriousA11yViolations(page);
      // the secret is in Vault and was never sent back
      const { data } = await admin
        .schema('app')
        .from('sso_connections')
        .select('client_secret_id')
        .eq('org_id', demo.orgId)
        .single();
      expect(data?.client_secret_id).toBeTruthy();
    } finally {
      await admin.schema('app').from('sso_connections').delete().eq('org_id', demo.orgId);
      await admin.schema('app').from('sso_domains').delete().eq('org_id', demo.orgId);
    }
  });
});
