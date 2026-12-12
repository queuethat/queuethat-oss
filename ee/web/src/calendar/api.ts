// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@app/lib/supabase.ts';

// #282: the signed-in member's own Google / Microsoft calendar connections. Tokens never reach the
// browser: connecting, listing calendars and disconnecting go through the calendar-oauth function,
// which keeps them in Vault; the table read here has no token column granted.

export type CalendarProvider = 'google' | 'microsoft';

export interface CalendarConnection {
  id: string;
  provider: CalendarProvider;
  status: 'active' | 'reauth_required';
  busyCalendarIds: string[];
  writeEvents: boolean;
  lastSyncedAt: string | null;
}

export interface CalendarChoice {
  id: string;
  name: string;
  primary: boolean;
}

const connectionsKey = (orgId: string) => ['calendar-sync', 'connections', orgId];

/** The error code a calendar-oauth or RPC failure carries (`not_found`, `reauth_required` ...). */
export async function calendarErrorCode(error: unknown): Promise<string> {
  const ctx = (error as { context?: Response } | null)?.context;
  if (ctx && typeof ctx.json === 'function') {
    try {
      const body = (await ctx.clone().json()) as { error?: unknown };
      if (typeof body.error === 'string') return body.error;
    } catch {
      /* not JSON */
    }
  }
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && /^[a-z_]+$/.test(message) ? message : 'unknown';
}

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('calendar-oauth', { body });
  if (error) throw new Error(await calendarErrorCode(error));
  return data as T;
}

export function useCalendarConnections(orgId: string | undefined) {
  return useQuery({
    queryKey: connectionsKey(orgId ?? ''),
    enabled: !!orgId,
    queryFn: async (): Promise<CalendarConnection[]> => {
      const { data, error } = await supabase
        .schema('app')
        .from('calendar_connections')
        .select('id, provider, status, busy_calendar_ids, write_events, last_synced_at')
        .eq('org_id', orgId!)
        .order('created_at');
      if (error) throw error;
      return data.map((c) => ({
        id: c.id,
        provider: c.provider,
        status: c.status as CalendarConnection['status'],
        busyCalendarIds: c.busy_calendar_ids,
        writeEvents: c.write_events,
        lastSyncedAt: c.last_synced_at,
      }));
    },
  });
}

/** The providers this deployment set up an OAuth app for; none means the feature is not offered. */
export function useCalendarProviders() {
  return useQuery({
    queryKey: ['calendar-sync', 'providers'],
    staleTime: Infinity,
    retry: false,
    queryFn: async () =>
      (await invoke<{ providers: CalendarProvider[] }>({ action: 'providers' })).providers,
  });
}

/** Starts connecting: the browser leaves for the provider and comes back with `code` and `state`. */
export function useStartCalendarConnect(orgId: string | undefined) {
  return useMutation({
    mutationFn: async (provider: CalendarProvider) => {
      const { url } = await invoke<{ url: string }>({ action: 'start', org_id: orgId, provider });
      window.location.assign(url);
    },
  });
}

export function useFinishCalendarConnect(orgId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { state: string; code: string }) =>
      invoke<{ id: string }>({ action: 'finish', ...input }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: connectionsKey(orgId ?? '') }),
  });
}

/** The account's calendars to choose from. Names are shown, never stored. */
export function useCalendarChoices(connectionId: string | null) {
  return useQuery({
    queryKey: ['calendar-sync', 'calendars', connectionId],
    enabled: !!connectionId,
    retry: false,
    queryFn: async () =>
      (
        await invoke<{ calendars: CalendarChoice[] }>({
          action: 'calendars',
          connection_id: connectionId,
        })
      ).calendars,
  });
}

export function useUpdateCalendarConnection(orgId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: string; busyCalendarIds: string[]; writeEvents: boolean }) => {
      const { error } = await supabase.rpc('update_calendar_connection', {
        p_id: input.id,
        p_busy_calendar_ids: input.busyCalendarIds,
        p_write_events: input.writeEvents,
      });
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: connectionsKey(orgId ?? '') }),
  });
}

export function useDisconnectCalendar(orgId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      invoke<{ ok: true }>({ action: 'disconnect', connection_id: id }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: connectionsKey(orgId ?? '') }),
  });
}
