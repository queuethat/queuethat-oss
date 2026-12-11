import { errorCode } from '@qm/domain';
import { useLiveQuery } from '../../../lib/live.ts';
import { supabase } from '../../../lib/supabase.ts';
import type { AnnounceSettings, VoicePref } from './announce.ts';

const DEFAULTS: AnnounceSettings = { locales: ['en'], voicePrefs: {}, repeat: 1 };

async function fetchAnnounceSettings(locationId: string): Promise<AnnounceSettings> {
  const { data, error } = await supabase
    .schema('app')
    .from('locations')
    .select('announce_locales, announce_voice_prefs, announce_repeat')
    .eq('id', locationId)
    .single();
  if (error) throw new Error(errorCode(error));
  return {
    locales: data.announce_locales.length > 0 ? data.announce_locales : DEFAULTS.locales,
    voicePrefs: data.announce_voice_prefs as Record<string, VoicePref>,
    repeat: data.announce_repeat,
  };
}

/**
 * Which languages and voices the display announces calls in (2B-D6). Paired devices read their
 * location row under RLS; a settings change signals the location's topic, so the display picks it
 * up within seconds. Until it loads (or if it fails) calls are announced in English once.
 */
export function useAnnounceSettings(locationId: string | undefined): AnnounceSettings {
  const query = useLiveQuery({
    queryKey: ['display', 'announce-settings', locationId],
    queryFn: () => fetchAnnounceSettings(locationId ?? ''),
    topic: locationId ? `loc:${locationId}` : null,
    enabled: !!locationId,
    jitterMs: 0,
  });
  return query.data ?? DEFAULTS;
}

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
