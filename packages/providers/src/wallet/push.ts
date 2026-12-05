// Wallet update push: an empty APNs notification whose topic is the Pass Type ID. It carries no
// content; the device then asks the PassKit web service what changed. The HTTP call (client
// certificate, HTTP/2) sits behind WalletPushTransport so the rules here are testable.

export type WalletPushTransport = (
  pushToken: string,
  topic: string,
) => Promise<{ status: number; reason?: string }>;

export type WalletPushResult =
  | { ok: true }
  // gone: the registration is dead for good and must be deleted, never retried.
  | { ok: false; gone: boolean; retryable: boolean; code: string };

/** A push token is hex; anything else never reaches Apple. */
export const isWalletPushToken = (token: string): boolean => /^[0-9a-f]{32,200}$/i.test(token);

/** Interprets APNs's answer: 410 and a bad token mean the registration is gone; 429 and 5xx retry. */
export async function sendWalletPush(
  transport: WalletPushTransport,
  pushToken: string,
  passTypeId: string,
): Promise<WalletPushResult> {
  if (!isWalletPushToken(pushToken))
    return { ok: false, gone: true, retryable: false, code: 'bad_token' };
  const { status, reason } = await transport(pushToken, passTypeId);
  if (status === 200) return { ok: true };
  const code = reason ?? `http_${status}`;
  if (
    status === 410 ||
    reason === 'BadDeviceToken' ||
    reason === 'Unregistered' ||
    reason === 'DeviceTokenNotForTopic'
  ) {
    return { ok: false, gone: true, retryable: false, code };
  }
  return { ok: false, gone: false, retryable: status === 429 || status >= 500, code };
}
