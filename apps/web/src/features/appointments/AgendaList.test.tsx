import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadNamespaces } from '../../lib/i18n.ts';
import type { AppointmentRow } from './api.ts';
import { AgendaList } from './AgendaList.tsx';

afterEach(cleanup);
beforeAll(() => loadNamespaces('appointments'));

const row: AppointmentRow = {
  id: 'a1',
  location_id: 'l',
  service_id: 's',
  staff_user_id: null,
  starts_at: '2030-01-07T15:00:00Z',
  ends_at: '2030-01-07T15:20:00Z',
  status: 'booked',
  guest_name: 'Eve',
  visit_id: 'v1',
  version: 0,
};

function show(checkIn: Parameters<typeof AgendaList>[0]['checkIn']) {
  return render(
    <AgendaList rows={[row]} serviceNames={new Map([['s', 'Cut']])} tz="UTC" checkIn={checkIn} />,
  );
}

describe('AgendaList front-desk check-in (audit K-1)', () => {
  it('checks the guest in when the database offers it', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    show({ offered: () => true, run });
    await userEvent.click(screen.getByRole('button', { name: 'Check in Eve' }));
    expect(run).toHaveBeenCalledWith(row);
  });

  it('offers nothing when check_in is not allowed', () => {
    show({ offered: () => false, run: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Check in Eve' })).toBeNull();
  });

  it('says so when the check-in fails', async () => {
    show({ offered: () => true, run: () => Promise.reject(new Error('stale_visit')) });
    await userEvent.click(screen.getByRole('button', { name: 'Check in Eve' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Couldn't check/));
  });
});
