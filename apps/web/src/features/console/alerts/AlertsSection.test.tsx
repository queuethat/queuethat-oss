import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadNamespaces } from '../../../lib/i18n.ts';

const m = vi.hoisted(() => ({
  rpc: vi.fn(async () => ({ error: null })),
  prefs: { types: ['joined', 'arrived', 'replied'], scope: 'assigned_or_unassigned' } as unknown,
  support: 'available' as string,
  subscribe: vi.fn(async () => ({
    endpoint: 'https://fcm.googleapis.com/x',
    p256dh: 'p',
    auth: 'a',
  })),
}));
vi.mock('../../../lib/supabase.ts', () => ({
  supabase: {
    rpc: m.rpc,
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: m.prefs, error: null }) }),
        }),
      }),
    }),
  },
}));
vi.mock('../../guest/push.ts', () => ({
  pushSupport: () => m.support,
  subscribeToPush: m.subscribe,
}));

import { AlertsSection } from './AlertsSection.tsx';

const wrap = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AlertsSection orgId="org-1" locationId="loc-1" />
    </QueryClientProvider>,
  );

beforeAll(() => loadNamespaces('staff'));
beforeEach(() => {
  localStorage.clear();
  m.rpc.mockClear();
  m.support = 'available';
  m.prefs = { types: ['joined', 'arrived', 'replied'], scope: 'assigned_or_unassigned' };
});
afterEach(cleanup);

describe('AlertsSection', () => {
  it('registers this browser when switched on, and shows the kinds', async () => {
    wrap();
    fireEvent.click(await screen.findByRole('switch', { name: 'Alerts on this device' }));
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'A guest joins the line' })).toBeTruthy(),
    );
    expect(m.rpc).toHaveBeenCalledWith('register_staff_device', {
      p_org_id: 'org-1',
      p_platform: 'web',
      p_endpoint: 'https://fcm.googleapis.com/x',
      p_p256dh: 'p',
      p_auth: 'a',
      p_location_id: 'loc-1',
    });
  });

  it('saves a changed kind and the scope, and unregisters when switched off', async () => {
    wrap();
    const device = await screen.findByRole('switch', { name: 'Alerts on this device' });
    fireEvent.click(device);
    fireEvent.click(await screen.findByRole('switch', { name: 'A guest joins the line' }));
    await waitFor(() =>
      expect(m.rpc).toHaveBeenCalledWith('set_staff_alert_prefs', {
        p_org_id: 'org-1',
        p_types: ['arrived', 'replied'],
        p_scope: 'assigned_or_unassigned',
      }),
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Alert me for' }), {
      target: { value: 'all' },
    });
    await waitFor(() =>
      expect(m.rpc).toHaveBeenCalledWith(
        'set_staff_alert_prefs',
        expect.objectContaining({ p_scope: 'all' }),
      ),
    );
    fireEvent.click(device);
    await waitFor(() =>
      expect(m.rpc).toHaveBeenCalledWith('unregister_staff_device', {
        p_platform: 'web',
        p_key: 'https://fcm.googleapis.com/x',
      }),
    );
  });

  it('shows a banner and no switch while notifications are blocked', async () => {
    m.support = 'blocked';
    wrap();
    expect((await screen.findByRole('status')).textContent).toContain('Notifications are blocked');
    expect(screen.queryByRole('switch', { name: 'Alerts on this device' })).toBeNull();
  });

  it('explains the Home Screen step on iPhone, and says so when push is unavailable', async () => {
    m.support = 'needs_home_screen';
    wrap();
    expect(await screen.findByText(/add this page to the Home Screen/)).toBeTruthy();
    cleanup();
    m.support = 'unavailable';
    wrap();
    expect(await screen.findByText(/cannot receive alerts/)).toBeTruthy();
  });

  it('turns the switch back off and says why when permission is refused', async () => {
    m.subscribe.mockRejectedValueOnce(new Error('denied'));
    wrap();
    fireEvent.click(await screen.findByRole('switch', { name: 'Alerts on this device' }));
    expect(await screen.findByText(/Notifications are blocked/)).toBeTruthy();
    expect(m.rpc).not.toHaveBeenCalledWith('register_staff_device', expect.anything());
  });
});
