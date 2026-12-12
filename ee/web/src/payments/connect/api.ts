// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@app/lib/supabase.ts';

// Connecting a business's own Stripe account. The stripe-connect function and the database own every
// rule; these hooks call them. The account id itself is never readable by the browser.

export type ConnectStatus = 'none' | 'ready' | 'needs_action' | 'revoked';
export interface ConnectState {
  status: ConnectStatus;
  currency: string | null;
}

const key = (orgId: string) => ['payments', 'connect', orgId];

/** The org's payments setting as the connect card shows it. A setting that is not a Stripe connection counts as none. */
export function useConnectState(orgId: string | undefined) {
  return useQuery({
    queryKey: key(orgId ?? ''),
    enabled: !!orgId,
    queryFn: async (): Promise<ConnectState> => {
      const { data, error } = await supabase
        .schema('app')
        .from('provider_settings')
        .select('provider, enabled, config')
        .eq('org_id', orgId!)
        .eq('channel', 'payments')
        .maybeSingle();
      if (error) throw new Error('failed');
      const config = (data?.config ?? {}) as Record<string, unknown>;
      // Only a connection made through Connect stores the account's currency.
      if (!data || data.provider !== 'stripe' || typeof config.currency !== 'string')
        return { status: 'none', currency: null };
      const status: ConnectStatus =
        config.revoked === true
          ? 'revoked'
          : data.enabled && config.charges_enabled === true
            ? 'ready'
            : 'needs_action';
      return { status, currency: config.currency };
    },
  });
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('stripe-connect', { body });
  if (error) {
    const ctx = (error as { context?: Response }).context;
    const parsed = ctx
      ? ((await ctx
          .clone()
          .json()
          .catch(() => null)) as { error?: string } | null)
      : null;
    throw new Error(parsed?.error ?? 'failed');
  }
  return data as T;
}

/** Sends the admin to Stripe. Resolves with the URL; the caller navigates. */
export function useStartConnect(orgId: string) {
  return useMutation({
    mutationFn: async () => (await call<{ url: string }>({ action: 'start', org_id: orgId })).url,
  });
}

/** Completes the round trip with the `state` and `code` Stripe sent the admin back with. */
export function useFinishConnect(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { state: string; code: string }) => call({ action: 'finish', ...v }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key(orgId) }),
  });
}

export function useDisconnect(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => call({ action: 'disconnect', org_id: orgId }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key(orgId) }),
  });
}
