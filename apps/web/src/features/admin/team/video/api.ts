import { errorCode } from '@qm/domain';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../../../lib/supabase.ts';

const key = (orgId: string) => ['admin', 'team', orgId, 'video-links'];

/** Each membership's meeting link (#277), by membership id. RLS shows owners and admins every row. */
export const memberVideoLinksQuery = (orgId: string) =>
  queryOptions({
    queryKey: key(orgId),
    queryFn: async (): Promise<Record<string, string>> => {
      const { data, error } = await supabase
        .schema('app')
        .from('memberships')
        .select('id, video_link')
        .eq('org_id', orgId);
      if (error) throw new Error(errorCode(error));
      return Object.fromEntries(data.map((m) => [m.id, m.video_link ?? '']));
    },
  });

/**
 * Sets one member's meeting link (empty clears it). Only owners may (`memberships_update`); the
 * database refuses a link that is not a known meeting link as `video_link_invalid`. A row RLS hides
 * fails as `permission_denied`.
 */
export function useSetMemberVideoLink(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ membershipId, link }: { membershipId: string; link: string }) => {
      const { data, error } = await supabase
        .schema('app')
        .from('memberships')
        .update({ video_link: link.trim() || null })
        .eq('id', membershipId)
        .select('id');
      if (error) throw new Error(errorCode(error));
      if (data.length === 0) throw new Error('permission_denied');
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key(orgId) }),
  });
}
