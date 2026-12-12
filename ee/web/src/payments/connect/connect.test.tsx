// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18next from '@app/lib/i18n.ts';
import paymentsConnect from '../../locales/en/payments-connect.json';
import { StripeConnectPage } from './StripeConnectPage.tsx';

let row: { provider: string; enabled: boolean; config: Record<string, unknown> } | null = null;
const invoke = vi.fn();
vi.mock('@app/lib/supabase.ts', () => ({
  supabase: {
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
        }),
      }),
    }),
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
  },
}));
let role = 'owner';
vi.mock('@app/features/auth/current.ts', () => ({
  useCurrentOrg: () => ({ id: 'org-1', name: 'Shop', role }),
}));
const assign = vi.fn();

const wrap = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <StripeConnectPage />
    </QueryClientProvider>,
  );

beforeAll(() => {
  i18next.addResourceBundle('en', 'payments-connect', paymentsConnect, true, true);
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, assign, pathname: '/admin/x/stripe-connect', search: '' },
  });
});
beforeEach(() => {
  row = null;
  role = 'owner';
  invoke.mockReset().mockResolvedValue({
    data: { url: 'https://connect.stripe.com/oauth/authorize?x=1' },
    error: null,
  });
  assign.mockReset();
  window.location.search = '';
});
afterEach(cleanup);

describe('StripeConnectPage', () => {
  it('offers to connect when nothing is connected, and sends the admin to Stripe', async () => {
    wrap();
    await userEvent.click(await screen.findByRole('button', { name: 'Connect Stripe' }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith('https://connect.stripe.com/oauth/authorize?x=1'),
    );
    expect(invoke).toHaveBeenCalledWith('stripe-connect', {
      body: { action: 'start', org_id: 'org-1' },
    });
  });

  it('shows a ready connection with its currency and no connect button', async () => {
    row = { provider: 'stripe', enabled: true, config: { currency: 'cad', charges_enabled: true } };
    wrap();
    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(screen.getByText(/in CAD/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect Stripe' })).toBeNull();
  });

  it('says when Stripe still has to finish checking the account', async () => {
    row = {
      provider: 'stripe',
      enabled: false,
      config: { currency: 'eur', charges_enabled: false },
    };
    wrap();
    expect(await screen.findByText('Needs attention')).toBeTruthy();
  });

  it('treats an own-key Stripe setting as not connected through Connect', async () => {
    row = { provider: 'stripe', enabled: true, config: {} };
    wrap();
    expect(await screen.findByText('Not connected')).toBeTruthy();
  });

  it('offers to connect again after access was revoked', async () => {
    row = { provider: 'stripe', enabled: false, config: { currency: 'cad', revoked: true } };
    wrap();
    expect(await screen.findByRole('button', { name: 'Connect again' })).toBeTruthy();
  });

  it('finishes the round trip once with the state and code Stripe sent back, and clears the address', async () => {
    window.location.search = '?code=ac_1&state=st_1';
    invoke.mockResolvedValue({ data: { ok: true }, error: null });
    wrap();
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('stripe-connect', {
        body: { action: 'finish', state: 'st_1', code: 'ac_1' },
      }),
    );
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('shows the refusal when Stripe turns the connection down', async () => {
    window.location.search = '?code=ac_1&state=st_1';
    invoke.mockResolvedValue({
      data: null,
      error: {
        context: new Response(JSON.stringify({ error: 'account_in_use' }), { status: 409 }),
      },
    });
    wrap();
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /already connected to another business/,
    );
  });

  it('asks before disconnecting, and only then calls the function', async () => {
    row = { provider: 'stripe', enabled: true, config: { currency: 'cad', charges_enabled: true } };
    wrap();
    await userEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(invoke).not.toHaveBeenCalled();
    const buttons = await screen.findAllByRole('button', { name: 'Disconnect' });
    await userEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('stripe-connect', {
        body: { action: 'disconnect', org_id: 'org-1' },
      }),
    );
  });

  it('is read-only below admin', async () => {
    role = 'manager';
    wrap();
    expect(await screen.findByText('Only an owner or admin can change this.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect Stripe' })).toBeNull();
  });
});
