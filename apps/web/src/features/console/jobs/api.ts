import type { Database } from '@qm/db-types';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from '../../../lib/live.ts';
import { supabase } from '../../../lib/supabase.ts';

export type VisitAction = Database['api']['Enums']['visit_action'];

/** The three states of a job, in the order a job moves through them. */
export const JOB_STATES = ['dropped_off', 'in_progress', 'ready'] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface JobVisit {
  id: string;
  queueId: string;
  ticket: string;
  status: JobState;
  name: string | null;
  service: string | null;
  joinedAt: string;
  version: number;
  /** What staff may do next. The database decides (rule 2); the board only renders it. */
  actions: VisitAction[];
}

/**
 * The location's open jobs (dropped off, in progress or ready), oldest first, read from
 * `app.staff_visits` under RLS and kept live by the location signal. They are not in the walk-in
 * list: jobs have no place in line.
 */
export function useJobVisits(locationId: string | undefined) {
  return useLiveQuery({
    topic: locationId ? `loc:${locationId}` : null,
    queryKey: ['console', 'jobs', locationId],
    queryFn: async (): Promise<JobVisit[]> => {
      const { data, error } = await supabase
        .schema('app')
        .from('staff_visits')
        .select(
          'id, queue_id, display_ticket, status, guest_name, joined_at, version, allowed_actions, services(name)',
        )
        .eq('location_id', locationId!)
        .in('status', [...JOB_STATES])
        .order('joined_at');
      if (error) throw error;
      return data.map((v) => ({
        id: v.id,
        queueId: v.queue_id,
        ticket: v.display_ticket,
        status: v.status as JobState,
        name: v.guest_name,
        service: v.services?.name ?? null,
        joinedAt: v.joined_at,
        version: v.version,
        actions: v.allowed_actions ?? [],
      }));
    },
    jitterMs: 0,
    enabled: !!locationId,
  });
}

/** One job action (`transition_visit`). A repeated tap reuses nothing: the version check refuses a stale one. */
export function useJobAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      job,
      action,
      reason,
    }: {
      job: JobVisit;
      action: VisitAction;
      reason?: string;
    }) => {
      const { data, error } = await supabase.rpc('transition_visit', {
        p_visit_id: job.id,
        p_action: action,
        p_expected_version: job.version,
        p_idempotency_key: crypto.randomUUID(),
        ...(reason ? { p_reason: reason } : {}),
      });
      if (error) throw error;
      return data;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['console', 'jobs'] }),
  });
}
