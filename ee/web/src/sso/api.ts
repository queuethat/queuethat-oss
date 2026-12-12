// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { errorCode } from '@qm/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { appConfig } from '@app/lib/config.ts';
import { supabase } from '@app/lib/supabase.ts';

// Single sign-on (#326, ADR 0015). The database owns every rule; these hooks only call it. The client
// secret is write-only: it goes up on save and never comes back (`hasSecret` says one is stored).

export interface SsoConnection {
  issuer: string;
  client_id: string;
  has_secret: boolean;
  status: 'active' | 'disabled';
  jit_enabled: boolean;
  default_role: 'staff' | 'manager';
  enforced: boolean;
  tested_at: string | null;
  allow_unverified_email: boolean;
}
export interface SsoDomain {
  domain: string;
  verified: boolean;
  txt_name: string;
  txt_value: string;
}
export interface SsoSettings {
  connection: SsoConnection | null;
  domains: SsoDomain[];
}

const key = (orgId: string) => ['sso', 'settings', orgId];

/** Owners and admins: the connection (never its secret) and the claimed domains with their TXT records. */
export function useSsoSettings(orgId: string | undefined) {
  return useQuery({
    queryKey: key(orgId ?? ''),
    enabled: !!orgId,
    queryFn: async (): Promise<SsoSettings> => {
      const { data, error } = await supabase.rpc('sso_settings', { p_org_id: orgId! });
      if (error) throw new Error(errorCode(error));
      return data as unknown as SsoSettings;
    },
  });
}

function useSettingsMutation<V>(orgId: string, run: (v: V) => Promise<SsoSettings | undefined>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (settings) => {
      if (settings) queryClient.setQueryData(key(orgId), settings);
      else void queryClient.invalidateQueries({ queryKey: key(orgId) });
    },
  });
}

export interface SaveInput {
  issuer: string;
  clientId: string;
  /** Empty keeps the stored secret. */
  clientSecret: string;
  jitEnabled: boolean;
  defaultRole: 'staff' | 'manager';
  allowUnverifiedEmail: boolean;
}

export function useSaveSso(orgId: string) {
  return useSettingsMutation(orgId, async (v: SaveInput) => {
    const { data, error } = await supabase.rpc('save_sso_connection', {
      p_org_id: orgId,
      p_issuer: v.issuer,
      p_client_id: v.clientId,
      p_client_secret: v.clientSecret === '' ? (null as never) : v.clientSecret,
      p_jit_enabled: v.jitEnabled,
      p_default_role: v.defaultRole,
      p_allow_unverified_email: v.allowUnverifiedEmail,
    });
    if (error) throw new Error(errorCode(error));
    return data as unknown as SsoSettings;
  });
}

export function useDeleteSso(orgId: string) {
  return useSettingsMutation(orgId, async (_: void) => {
    const { data, error } = await supabase.rpc('delete_sso_connection', { p_org_id: orgId });
    if (error) throw new Error(errorCode(error));
    return data as unknown as SsoSettings;
  });
}

/** Owners: require (or stop requiring) single sign-on for members on the verified domains. */
export function useSetEnforced(orgId: string) {
  return useSettingsMutation(orgId, async (enforced: boolean) => {
    const { data, error } = await supabase.rpc('set_sso_enforced', {
      p_org_id: orgId,
      p_enforced: enforced,
    });
    if (error) throw new Error(errorCode(error));
    return data as unknown as SsoSettings;
  });
}

export function useAddDomain(orgId: string) {
  return useSettingsMutation(orgId, async (domain: string) => {
    const { data, error } = await supabase.rpc('add_sso_domain', {
      p_org_id: orgId,
      p_domain: domain,
    });
    if (error) throw new Error(errorCode(error));
    return data as unknown as SsoSettings;
  });
}

export function useRemoveDomain(orgId: string) {
  return useSettingsMutation(orgId, async (domain: string) => {
    const { data, error } = await supabase.rpc('remove_sso_domain', {
      p_org_id: orgId,
      p_domain: domain,
    });
    if (error) throw new Error(errorCode(error));
    return data as unknown as SsoSettings;
  });
}

/** Asks the sso-oidc function to read the domain's TXT record. Resolves to whether it is now verified. */
export function useVerifyDomain(orgId: string) {
  return useSettingsMutation(orgId, async (domain: string) => {
    const { data, error } = await supabase.functions.invoke('sso-oidc/verify-domain', {
      body: { org_id: orgId, domain },
    });
    if (error) {
      const ctx = (error as { context?: Response }).context;
      const body = ctx
        ? ((await ctx
            .clone()
            .json()
            .catch(() => ({}))) as { error?: string })
        : {};
      throw new Error(body.error ?? 'failed');
    }
    if (!(data as { verified?: boolean }).verified) throw new Error('not_verified_yet');
    return undefined;
  });
}

/** Where the browser goes to start a sign-in: the sso-oidc function, by email (the sign-in page) or by org. */
export function ssoStartUrl(by: { email: string } | { orgId: string }): string {
  const url = new URL(`${appConfig().supabaseUrl}/functions/v1/sso-oidc/start`);
  if ('email' in by) url.searchParams.set('email', by.email);
  else url.searchParams.set('org', by.orgId);
  return url.toString();
}

/** The address to register with the provider as the redirect (callback) URI. */
export const ssoRedirectUri = () => `${appConfig().supabaseUrl}/functions/v1/sso-oidc/callback`;
