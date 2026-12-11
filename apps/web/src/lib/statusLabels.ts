import { errorCode } from '@qm/domain';
import { useLiveQuery } from './live.ts';
import { supabase } from './supabase.ts';

async function fetchStatusLabels(locationId: string): Promise<unknown> {
  const { data, error } = await supabase
    .schema('app')
    .from('locations')
    .select('status_labels')
    .eq('id', locationId)
    .single();
  if (error) throw new Error(errorCode(error));
  return data.status_labels;
}

/**
 * The location's own words for visit states (#273), read like the announce settings: paired
 * devices read their location row, and a change signals the location's topic. Until it loads the
 * board shows the default words.
 */
export function useStatusLabels(locationId: string | undefined): unknown {
  const query = useLiveQuery({
    queryKey: ['display', 'status-labels', locationId],
    queryFn: () => fetchStatusLabels(locationId ?? ''),
    topic: locationId ? `loc:${locationId}` : null,
    enabled: !!locationId,
    jitterMs: 0,
  });
  return query.data;
}
