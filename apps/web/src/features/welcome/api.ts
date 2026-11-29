import { errorCode } from '@qm/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase.ts';
import { useSession } from '../auth/api.ts';

/** The signed-in person's own membership of `orgId`: the name their team sees. */
export function useMyMembership(orgId: string | undefined) {
  const userId = useSession().data?.user.id;
  return useQuery({
    queryKey: ['welcome', 'membership', orgId, userId],
    enabled: !!orgId && !!userId,
    queryFn: async () => {
      const { data, error } = await supabase
        .schema('app')
        .from('memberships')
        .select('display_name')
        .eq('org_id', orgId!)
        .eq('user_id', userId!)
        .maybeSingle();
      if (error) throw error;
      return { displayName: data?.display_name ?? null };
    },
  });
}

/** `api.set_my_name`. Errors: `invalid_input` for a blank or over-long name, `not_a_member`. */
export function useSetMyName(orgId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) => {
      const { error } = await supabase.rpc('set_my_name', { p_org_id: orgId!, p_name: name });
      if (error) throw new Error(errorCode(error));
    },
    onSuccess: () => queryClient.invalidateQueries(),
  });
}

/**
 * Sets a first password for someone who arrived by an email link and has none yet. The link's
 * session is fresh, which Auth requires; changing an existing password stays on the change page.
 */
export function useSetFirstPassword() {
  return useMutation({
    mutationFn: async (password: string) => {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
    },
  });
}
