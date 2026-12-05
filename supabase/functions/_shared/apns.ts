// APNs alert push over HTTP/2 with token authentication (ES256 JWT from the .p8 key). Unlike
// Wallet update pushes (wallet-apns.ts, certificate auth), this carries the staff app's alerts.
// Deno's fetch negotiates HTTP/2 for api.push.apple.com. Logic and result mapping: @qm/providers
// apns/channel.ts; the token: apns/jwt.ts.
import { apnsTokenSource, importApnsKey, type ApnsTransport } from '@qm/providers';

const PRODUCTION = 'https://api.push.apple.com';
const SANDBOX = 'https://api.sandbox.push.apple.com';

export interface ApnsConfig {
  /** The contents of AuthKey_<id>.p8. */
  key: string;
  keyId: string;
  teamId: string;
  /** `sandbox` for Xcode and TestFlight-less development builds; anything else is production. */
  environment?: string;
}

export async function apnsTransport(config: ApnsConfig, fetcher: typeof fetch = fetch): Promise<ApnsTransport> {
  const token = apnsTokenSource(await importApnsKey(config.key), config.keyId, config.teamId);
  const host = config.environment === 'sandbox' ? SANDBOX : PRODUCTION;
  return async (deviceToken, request) => {
    const response = await fetcher(`${host}/3/device/${deviceToken}`, {
      method: 'POST',
      headers: {
        authorization: `bearer ${await token()}`,
        'apns-topic': request.topic,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-collapse-id': request.collapseId,
        'apns-expiration': String(request.expiration),
        'content-type': 'application/json',
      },
      body: request.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    const body = await response.json().catch(() => null);
    return { status: response.status, reason: typeof body?.reason === 'string' ? body.reason : undefined };
  };
}

/** Reads APNS_KEY, APNS_KEY_ID, APNS_TEAM_ID (and APNS_ENV); null unless the first three are set. */
export function apnsConfigFromEnv(get: (name: string) => string | undefined): ApnsConfig | null {
  const key = get('APNS_KEY');
  const keyId = get('APNS_KEY_ID');
  const teamId = get('APNS_TEAM_ID');
  if (!key || !keyId || !teamId) return null;
  return { key, keyId, teamId, environment: get('APNS_ENV') };
}
