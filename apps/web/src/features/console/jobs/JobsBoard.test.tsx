import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@qm/ui';
import { loadNamespaces } from '../../../lib/i18n.ts';
import type { JobVisit } from './api.ts';
import { JobsBoard, ageOf } from './JobsBoard.tsx';

const rpc = vi.fn(() => Promise.resolve({ data: {}, error: null }));
vi.mock('../../../lib/supabase.ts', () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...(a as [])) },
}));

beforeAll(() => loadNamespaces('staff'));
afterEach(() => {
  cleanup();
  rpc.mockClear();
});

const job = (over: Partial<JobVisit>): JobVisit => ({
  id: crypto.randomUUID(),
  queueId: 'q',
  ticket: 'R001',
  status: 'dropped_off',
  name: 'Dana',
  service: 'Screen repair',
  joinedAt: new Date(Date.now() - 3 * 24 * 3600_000).toISOString(),
  version: 4,
  actions: ['work', 'ready', 'cancel', 'remove'],
  ...over,
});

function view(jobs: JobVisit[], labels: unknown = undefined) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider regionLabel="Notifications" dismissLabel="Dismiss" undoLabel="Undo">
        <JobsBoard jobs={jobs} statusLabels={labels} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('JobsBoard', () => {
  it('groups jobs by state and offers only what the database allows', () => {
    view([
      job({ ticket: 'R001' }),
      job({ ticket: 'R002', status: 'in_progress', actions: ['ready', 'cancel'] }),
      job({ ticket: 'R003', status: 'ready', actions: ['reopen', 'pickup', 'cancel'] }),
    ]);
    expect(screen.getByRole('heading', { name: 'Dropped off (1)' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'In progress (1)' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Ready (1)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start work, R001' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start work, R002' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Picked up, R003' })).toBeTruthy();
  });

  it('shows a business-renamed state', () => {
    view([job({ status: 'ready', actions: ['pickup'] })], { ready: { en: 'Car ready' } });
    expect(screen.getByRole('heading', { name: 'Car ready (1)' })).toBeTruthy();
  });

  it('sends the action with the visit version', async () => {
    const j = job({});
    view([j]);
    await userEvent.click(screen.getByRole('button', { name: 'Mark ready, R001' }));
    expect(rpc).toHaveBeenCalledWith(
      'transition_visit',
      expect.objectContaining({ p_visit_id: j.id, p_action: 'ready', p_expected_version: 4 }),
    );
  });

  it('asks before picking up or cancelling', async () => {
    view([job({ status: 'ready', actions: ['pickup', 'reopen', 'cancel'] })]);
    await userEvent.click(screen.getByRole('button', { name: 'Picked up, R001' }));
    expect(rpc).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Picked up' }));
    expect(rpc).toHaveBeenCalledWith(
      'transition_visit',
      expect.objectContaining({ p_action: 'pickup' }),
    );
  });

  it('says so when there are no jobs', () => {
    view([]);
    expect(screen.getByText(/No open jobs/)).toBeTruthy();
  });
});

describe('ageOf', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  it('picks the shortest whole unit', () => {
    expect(ageOf('2026-12-11T11:30:00Z', now)).toEqual({ unit: 'minutes', count: 30 });
    expect(ageOf('2026-12-11T09:00:00Z', now)).toEqual({ unit: 'hours', count: 3 });
    expect(ageOf('2026-12-08T12:00:00Z', now)).toEqual({ unit: 'days', count: 3 });
  });
});
