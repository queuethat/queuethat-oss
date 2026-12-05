// The Supabase side of the wallet pass, built from whichever supabase-js the runtime has (see
// unsubscribe/deps.ts). Every call is a service-role RPC; not_found means "bad token".
import type { WalletDeps } from './handler.ts';
import type { PassStatus } from './pass.ts';

// deno-lint-ignore no-explicit-any
type CreateClient = (url: string, key: string, options: any) => any;

export function supabaseDeps(
  createClient: CreateClient,
  env: { url: string; serviceRoleKey: string },
): Pick<WalletDeps, 'serial' | 'status' | 'register' | 'unregister' | 'updated'> {
  const api = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).schema('api');

  // deno-lint-ignore no-explicit-any
  function check(error: any): boolean {
    if (!error) return true;
    if (error.message === 'not_found') return false;
    throw new Error(error.message);
  }

  return {
    async serial(token) {
      const { data, error } = await api.rpc('wallet_pass_serial', { p_token: token });
      return check(error) ? (data as string) : null;
    },
    async status(token) {
      const { data, error } = await api.rpc('get_visit_status', { p_token: token });
      return check(error) ? (data as PassStatus) : null;
    },
    async register(token, device, pushToken) {
      const { error } = await api.rpc('wallet_register', {
        p_token: token,
        p_device_library_id: device,
        p_push_token: pushToken,
      });
      return check(error);
    },
    async unregister(token, device) {
      const { error } = await api.rpc('wallet_unregister', { p_token: token, p_device_library_id: device });
      return check(error);
    },
    async updated(device, since) {
      const { data, error } = await api.rpc('wallet_updated_serials', {
        p_device_library_id: device,
        p_since: since,
      });
      if (error) throw new Error(error.message);
      return (data ?? []) as { serial: string; updated_at: string }[];
    },
  };
}
