// Wallet update push over HTTP/2 with the Pass Type ID certificate as client certificate
// (Wallet pushes use certificate auth, unlike token-auth app pushes). Deno only: the client
// certificate needs Deno.createHttpClient. Logic and result mapping: @qm/providers wallet/push.ts.
import type { WalletPushTransport } from '@qm/providers';

const APNS_HOST = 'https://api.push.apple.com';

/** `certPem` and `keyPem` are the Pass Type ID certificate and its private key. */
export function walletApnsTransport(certPem: string, keyPem: string, host = APNS_HOST): WalletPushTransport {
  const client = Deno.createHttpClient({ cert: certPem, key: keyPem });
  return async (pushToken, topic) => {
    const response = await fetch(`${host}/3/device/${pushToken}`, {
      method: 'POST',
      client,
      headers: { 'apns-topic': topic, 'apns-push-type': 'background', 'apns-priority': '5' },
      body: '{}',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    } as RequestInit);
    const body = await response.json().catch(() => null);
    return { status: response.status, reason: typeof body?.reason === 'string' ? body.reason : undefined };
  };
}
