// APNs alert push for the staff app (lane P3). The channel decides what to send and what Apple's
// answer means; the HTTP/2 call and the provider token (ES256 JWT from the .p8 key) sit behind
// ApnsTransport, which the Edge Function implements, so this package stays dependency-free.
import { defineChannel, failed, type NotificationChannel } from '../channel.ts';

export interface ApnsRequest {
  /** The app's bundle id: the apns-topic. */
  topic: string;
  /** JSON body (aps dictionary plus our `url`). */
  body: string;
  /** A newer alert with the same id replaces one the phone has not shown yet. */
  collapseId: string;
  /** Unix seconds after which Apple stops trying to deliver. */
  expiration: number;
}

export type ApnsTransport = (
  token: string,
  request: ApnsRequest,
) => Promise<{ status: number; reason?: string }>;

/** Largest APNs payload for alerts. */
export const MAX_APNS_PAYLOAD_BYTES = 4096;

/** Ten minutes: a "new guest" alert that arrives later than that is stale. */
export const APNS_TTL_SECONDS = 600;

/** A device token is hex; anything else never reaches Apple. */
export const isApnsToken = (token: string): boolean => /^[0-9a-f]{64,200}$/i.test(token);

export interface ApnsChannelOptions {
  bundleId: string;
  transport: ApnsTransport;
  /** Injected for tests. */
  now?: () => number;
}

/** What the app reads when the notification is opened. */
export interface ApnsPayload {
  aps: {
    alert: { title?: string; body: string };
    badge?: number;
    sound: 'default';
    'thread-id': 'staff';
  };
  url: '/staff';
}

// Apple's answers that mean the token is dead for good.
const GONE_REASONS = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic']);

/** Sends staff alerts to iPhones. Free per message; a gone token is deactivated by the database. */
export function apnsChannel({
  bundleId,
  transport,
  now = Date.now,
}: ApnsChannelOptions): NotificationChannel {
  return defineChannel({
    kind: 'apns',
    providerName: 'apns',
    async deliver(msg) {
      if (msg.to.kind !== 'apns') {
        return failed(false, 'unsupported_recipient', 'apns needs a device token recipient');
      }
      const token = msg.to.token;
      if (!isApnsToken(token))
        return { status: 'gone', code: 'bad_token', message: 'not a device token' };
      const payload: ApnsPayload = {
        aps: {
          alert: { ...(msg.subject ? { title: msg.subject } : {}), body: msg.text },
          ...(Number.isInteger(msg.badge) && msg.badge! >= 0 ? { badge: msg.badge } : {}),
          sound: 'default',
          'thread-id': 'staff',
        },
        url: '/staff',
      };
      const body = JSON.stringify(payload);
      if (new TextEncoder().encode(body).byteLength > MAX_APNS_PAYLOAD_BYTES) {
        return failed(
          false,
          'payload_too_large',
          `apns payload over ${MAX_APNS_PAYLOAD_BYTES} bytes`,
        );
      }
      let res: { status: number; reason?: string };
      try {
        res = await transport(token, {
          topic: bundleId,
          body,
          collapseId: String(msg.trigger).slice(0, 64),
          expiration: Math.floor(now() / 1000) + APNS_TTL_SECONDS,
        });
      } catch {
        // The error text can carry the token, which identifies the phone.
        return failed(true, 'network_error', 'APNs unreachable');
      }
      if (res.status === 200) return { status: 'sent', costMicros: 0 };
      const code = res.reason ?? `http_${res.status}`;
      if (res.status === 410 || (res.reason && GONE_REASONS.has(res.reason))) {
        return { status: 'gone', code, message: 'device token is gone' };
      }
      // 429 and 5xx are worth retrying; a refusal (403 bad provider token, 400, 413) is not.
      return failed(res.status === 429 || res.status >= 500, code, 'APNs refused the push');
    },
  });
}
