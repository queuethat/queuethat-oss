import type { Database } from '@qm/db-types';
import { queryOptions } from '@tanstack/react-query';
import { appConfig } from '../../lib/config.ts';
import { storagePath } from '../branding/api.ts';
import { guestRpc } from '../guest/client.ts';

export type Directory = Database['api']['CompositeTypes']['org_directory'];
export type DirectoryLocation = Database['api']['CompositeTypes']['directory_location'];
export type LocationLive = Database['api']['CompositeTypes']['location_live'];

/** A directory location with the fields the page relies on narrowed from the generated nullables. */
export interface FinderLocation extends DirectoryLocation {
  id: string;
  slug: string;
  name: string;
  tz: string;
  lat: number | null;
  lng: number | null;
}

/** The org's public directory (api.get_org_directory). Static for a visit: no polling. */
export const directoryQuery = (orgSlug: string) =>
  queryOptions({
    queryKey: ['finder', 'directory', orgSlug],
    queryFn: async () => {
      // Guests only: plain fetch (guestRpc), no supabase-js in this route's bundle.
      const data = await guestRpc('get_org_directory', { p_org_slug: orgSlug });
      return {
        ...data,
        logo_url: storagePath(data.logo_url) ? appConfig().supabaseUrl + data.logo_url : null,
        locations: (data.locations ?? []) as FinderLocation[],
      };
    },
    staleTime: 5 * 60_000,
    retry: (count, error) => error.message !== 'not_found' && count < 2,
  });

/** At most this many cards ask for live status at once (the RPC's cap is 20). */
export const LIVE_IDS = 20;
/** Live status refreshes about every 45 s while the page is visible; react-query pauses it when hidden. */
export const LIVE_POLL_MS = 45_000;

/** Live status of the visible cards (api.get_org_live), keyed by location id. */
export async function fetchLive(orgSlug: string, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, LocationLive>();
  // Only location ids go to the server, never the guest's position.
  const data = await guestRpc('get_org_live', {
    p_org_slug: orgSlug,
    p_location_ids: ids.slice(0, LIVE_IDS),
  });
  return new Map((data ?? []).map((row) => [row.location_id!, row]));
}
