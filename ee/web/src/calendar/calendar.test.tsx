// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18next from '@app/lib/i18n.ts';
import calendarSync from '../locales/en/calendar-sync.json';
import { CalendarSync } from './CalendarSync.tsx';

const invoke = vi.fn();
const rpc = vi.fn();
let rows: Record<string, unknown>[] = [];
vi.mock('@app/lib/supabase.ts', () => ({
  supabase: {
    rpc: (...a: unknown[]) => rpc(...a),
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
    schema: () => ({
      from: () => ({
        select: () => ({ eq: () => ({ order: async () => ({ data: rows, error: null }) }) }),
      }),
    }),
  },
}));
vi.mock('@app/features/auth/current.ts', () => ({
  useCurrentOrg: () => ({ id: 'org-1', name: 'Shop', role: 'staff' }),
}));
const wrap = (node: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
const conn = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  provider: 'google',
  status: 'active',
  busy_calendar_ids: ['primary'],
  write_events: true,
  last_synced_at: null,
  ...over,
});
const providers = (list: string[]) =>
  invoke.mockImplementation(async (_fn: string, { body }: { body: { action: string } }) =>
    body.action === 'providers'
      ? { data: { providers: list }, error: null }
      : { data: { url: 'https://accounts.google.test/x', id: 'c1' }, error: null },
  );

beforeAll(() => {
  i18next.addResourceBundle('en', 'calendar-sync', calendarSync, true, true);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});
beforeEach(() => {
  invoke.mockReset();
  rpc.mockReset().mockResolvedValue({ data: null, error: null });
  rows = [];
});

describe('calendar sync on the Calendar page', () => {
  it('shows nothing when the deployment set up no provider', async () => {
    providers([]);
    const { container } = wrap(<CalendarSync />);
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('offers only the configured providers and sends the member to the provider', async () => {
    providers(['google']);
    const assign = vi.fn();
    vi.stubGlobal('location', {
      ...window.location,
      assign,
      search: '',
      pathname: '/admin/account/calendar',
    });
    wrap(<CalendarSync />);
    await userEvent.click(await screen.findByRole('button', { name: 'Connect Google Calendar' }));
    expect(screen.queryByRole('button', { name: /outlook/i })).toBeNull();
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.test/x'));
    expect(invoke).toHaveBeenCalledWith('calendar-oauth', {
      body: { action: 'start', org_id: 'org-1', provider: 'google' },
    });
    vi.unstubAllGlobals();
  });

  it('finishes a provider return once and removes code and state from the address', async () => {
    providers(['google']);
    const state = `google.${'a'.repeat(48)}`;
    window.history.replaceState(null, '', `/admin/account/calendar?code=abc&state=${state}`);
    wrap(<CalendarSync />);
    expect(await screen.findByText(/your calendar is connected/i)).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('calendar-oauth', {
      body: { action: 'finish', state, code: 'abc' },
    });
    expect(invoke.mock.calls.filter(([, { body }]) => body.action === 'finish')).toHaveLength(1);
    expect(window.location.search).toBe('');
  });

  it('a cancelled return says so and saves nothing', async () => {
    providers(['google']);
    window.history.replaceState(null, '', '/admin/account/calendar?error=access_denied&state=x');
    wrap(<CalendarSync />);
    expect(await screen.findByText(/connecting was cancelled/i)).toBeTruthy();
    expect(invoke.mock.calls.some(([, { body }]) => body.action === 'finish')).toBe(false);
  });

  it('AC5: a connection that needs reconnecting says so and offers Reconnect', async () => {
    providers(['google']);
    rows = [conn({ status: 'reauth_required' })];
    wrap(<CalendarSync />);
    expect(await screen.findByText(/stopped answering/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
  });

  it('turning writing off keeps the chosen calendars', async () => {
    providers(['google', 'microsoft']);
    rows = [conn()];
    wrap(<CalendarSync />);
    await userEvent.click(await screen.findByLabelText('Add my bookings to this calendar'));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('update_calendar_connection', {
        p_id: 'c1',
        p_busy_calendar_ids: ['primary'],
        p_write_events: false,
      }),
    );
    // the connected provider is not offered again; the other one is
    expect(screen.queryByRole('button', { name: 'Connect Google Calendar' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Connect Outlook calendar' })).toBeTruthy();
  });
});
