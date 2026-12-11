import { errorCode } from '@qm/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../../lib/supabase.ts';

/** What staff should know about the guest on a visit (#279). Never shown to guests or displays. */
export interface GuestRecall {
  /** `linked`: the visit is this guest's. `possible`: the typed phone or email matches; ask first. */
  match: 'linked' | 'possible';
  guestId: string;
  name: string | null;
  pastVisits: number;
  lastVisitAt: string | null;
  lastService: string | null;
  lastProvider: string | null;
  tags: string[];
  notes: string[];
}

type Row = {
  match: string | null;
  guest_id: string | null;
  name: string | null;
  past_visits: number | null;
  last_visit_at: string | null;
  last_service: string | null;
  last_provider: string | null;
  tags: string[] | null;
  notes: string[] | null;
};

function toRecall(rows: Row[] | null): GuestRecall | null {
  const r = rows?.[0];
  if (!r?.guest_id) return null;
  return {
    match: r.match === 'possible' ? 'possible' : 'linked',
    guestId: r.guest_id,
    name: r.name,
    pastVisits: r.past_visits ?? 0,
    lastVisitAt: r.last_visit_at,
    lastService: r.last_service,
    lastProvider: r.last_provider,
    tags: r.tags ?? [],
    notes: r.notes ?? [],
  };
}

const key = (visitId: string) => ['console', 'recall', visitId];

/**
 * `api.guest_recall` for one open visit: null when the guest is new or erased. The database does
 * all matching; a failure just hides the card.
 */
export function useGuestRecall(visitId: string, enabled = true) {
  return useQuery({
    queryKey: key(visitId),
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('guest_recall', { p_visit_id: visitId });
      if (error) throw new Error(errorCode(error));
      return toRecall(data as Row[]);
    },
  });
}

/**
 * `api.link_visit_guest`: staff confirmed in person that a possible match is the guest. The
 * database re-derives the guest from the visit, so this sends only the visit id.
 */
export function useLinkVisitGuest(visitId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('link_visit_guest', { p_visit_id: visitId });
      if (error) throw new Error(errorCode(error));
      return toRecall(data as Row[]);
    },
    onSuccess: (recall) => {
      queryClient.setQueryData(key(visitId), recall);
      void queryClient.invalidateQueries({ queryKey: ['console', 'visits'] });
      void queryClient.invalidateQueries({ queryKey: ['console', 'badges'] });
    },
  });
}
