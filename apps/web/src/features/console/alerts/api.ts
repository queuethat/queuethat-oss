import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../../lib/supabase.ts';

export const ALERT_KINDS = ['joined', 'arrived', 'replied'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export type AlertScope = 'assigned_or_unassigned' | 'all';

export interface AlertPrefs {
  types: AlertKind[];
  scope: AlertScope;
}

/** What the database applies when a member has never chosen. */
export const DEFAULT_PREFS: AlertPrefs = {
  types: [...ALERT_KINDS],
  scope: 'assigned_or_unassigned',
};

/** The caller's own choices (RLS shows nobody else's), or the defaults. */
export function useAlertPrefs(orgId: string) {
  return useQuery({
    queryKey: ['console', 'alert-prefs', orgId],
    queryFn: async (): Promise<AlertPrefs> => {
      const { data, error } = await supabase
        .schema('app')
        .from('staff_alert_prefs')
        .select('types, scope')
        .eq('org_id', orgId)
        .maybeSingle();
      if (error) throw error;
      return data
        ? { types: data.types as AlertKind[], scope: data.scope as AlertScope }
        : DEFAULT_PREFS;
    },
  });
}

export function useSetAlertPrefs(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (prefs: AlertPrefs) => {
      const { error } = await supabase.rpc('set_staff_alert_prefs', {
        p_org_id: orgId,
        p_types: prefs.types,
        p_scope: prefs.scope,
      });
      if (error) throw error;
    },
    onMutate: async (prefs) => {
      queryClient.setQueryData(['console', 'alert-prefs', orgId], prefs);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['console', 'alert-prefs', orgId] }),
  });
}
