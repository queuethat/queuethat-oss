// Wallet channel (W3, #211). A Wallet update is an empty APNs push that makes the guest's phone ask
// the PassKit web service for the new pass (supabase/functions/wallet-pass), which renders it from
// the visit's current state. So the message text is never used: only the registration's push token.
import { defineChannel, failed, type NotificationChannel } from '../channel.ts';
import { sendWalletPush, type WalletPushTransport } from './push.ts';

export interface WalletChannelOptions {
  /** The Pass Type ID, which is also the APNs topic. */
  passTypeId: string;
  transport: WalletPushTransport;
}

/** Sends Wallet update pushes. Free per message; a gone registration is deleted by the database. */
export function walletChannel({
  passTypeId,
  transport,
}: WalletChannelOptions): NotificationChannel {
  return defineChannel({
    kind: 'wallet',
    providerName: 'apns-wallet',
    async deliver(msg) {
      if (msg.to.kind !== 'wallet') {
        return failed(false, 'unsupported_recipient', 'wallet needs a pass registration recipient');
      }
      let result;
      try {
        result = await sendWalletPush(transport, msg.to.push_token, passTypeId);
      } catch {
        // The error text can carry the push token, which identifies the guest's phone.
        return failed(true, 'network_error', 'APNs unreachable');
      }
      if (result.ok) return { status: 'sent', costMicros: 0 };
      if (result.gone)
        return { status: 'gone', code: result.code, message: 'registration is gone' };
      return failed(result.retryable, result.code, 'APNs refused the push');
    },
  });
}
