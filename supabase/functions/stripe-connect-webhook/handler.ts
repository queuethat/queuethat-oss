// Connect S2 (#330): stripe-connect-webhook. Stripe posts events from businesses' connected accounts here
// (one Connect endpoint per platform, its own signing secret). The Stripe-Signature is the gate and is
// checked before any database call. An event is tied to a payment by the account that sent it, never by
// anything else in the body (api.apply_connect_event), so an account can only affect payments created on it.
//
// POST  (Stripe-Signature)
//   200 {status:"ok"}       verified; a replayed event, an event with no connected account and an event
//                           type we don't act on are 200s that do no work
//   400 {error:"invalid_signature"}   bad, stale or missing signature; nothing is written
//   405                     anything but POST
//   413 {error:"too_large"}
// A failure while applying is stored on the event (private.webhook_events.error) and still answered 200:
// the retry would be a duplicate and do nothing. Ops reads the error column.
import { verifyStripeSignature } from '@qm/providers';
import { type ParsedPaymentEvent, parseStripePaymentEvent, str } from '../_shared/stripe-payment-events.ts';

const ACCOUNT = /^acct_[A-Za-z0-9]{8,64}$/;
const MAX_BODY = 1024 * 1024;

export interface DisputeArgs {
  account: string;
  disputeId: string;
  intentId: string;
  amountMinor: number;
  reason: string | null;
  status: string | null;
}

export interface ConnectWebhookDeps {
  /** Signing secrets, newest first; every one is tried so a rotation has no gap. */
  secrets: string[];
  now?: () => number;
  /** api.record_webhook_event with provider "stripe_connect". */
  record(eventKey: string, payload: unknown): Promise<{ eventId: number; isDuplicate: boolean }>;
  /** api.mark_webhook_processed */
  markProcessed(eventId: number, error?: string): Promise<void>;
  /** api.apply_connect_event: applied, ignored, unknown_intent or org_mismatch. */
  apply(account: string, event: ParsedPaymentEvent): Promise<string>;
  /** api.disconnect_payment_account */
  disconnect(account: string): Promise<number>;
  /** api.record_payment_dispute */
  dispute(args: DisputeArgs): Promise<string>;
  log?(line: string): void;
  error?(line: string, cause: unknown): void;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export function createConnectWebhookHandler(deps: ConnectWebhookDeps): (req: Request) => Promise<Response> {
  const log = deps.log ?? (() => {});
  const error = deps.error ?? ((line: string, cause: unknown) => log(`${line}: ${String(cause)}`));
  const now = deps.now ?? (() => Date.now());
  return async (req) => {
    if (req.method !== 'POST') return new Response(null, { status: 405 });
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return json(413, { error: 'too_large' });
    const body = await req.text();
    if (body.length > MAX_BODY) return json(413, { error: 'too_large' });
    const header = req.headers.get('stripe-signature') ?? '';
    let verified = false;
    for (const secret of deps.secrets) {
      try {
        await verifyStripeSignature(body, header, secret, now());
        verified = true;
        break;
      } catch {
        // try the next secret
      }
    }
    if (!verified) return json(400, { error: 'invalid_signature' });

    let event: {
      id?: unknown;
      type?: unknown;
      account?: unknown;
      data?: { object?: Record<string, unknown> };
    };
    try {
      event = JSON.parse(body);
    } catch {
      return json(200, { status: 'ok' });
    }
    const id = str(event.id);
    const type = typeof event.type === 'string' ? event.type : '';
    // An event with no connected account is the platform's own, not ours to apply here.
    if (!id || typeof event.account !== 'string' || !ACCOUNT.test(event.account)) return json(200, { status: 'ok' });
    const account = event.account;

    const parsed = parseStripePaymentEvent(event);
    const obj = event.data?.object ?? {};
    const isDispute = type === 'charge.dispute.created';
    if (!parsed && type !== 'account.application.deauthorized' && !isDispute) return json(200, { status: 'ok' });

    try {
      // Only the type and account are kept: the payload carries customers' payment details.
      const recorded = await deps.record(id, { type, account });
      if (recorded.isDuplicate) return json(200, { status: 'ok' });
      let failure: string | undefined;
      try {
        if (parsed) {
          const result = await deps.apply(account, parsed);
          if (result === 'unknown_intent') log(`connect ${type}: no payment for that intent on that account`);
          if (result === 'org_mismatch') log(`connect ${type}: metadata org differs from the payment's org, ignored`);
        } else if (type === 'account.application.deauthorized') {
          await deps.disconnect(account);
        } else {
          const intentId = str(obj.payment_intent);
          const disputeId = str(obj.id);
          if (intentId && disputeId) {
            await deps.dispute({
              account,
              disputeId,
              intentId,
              amountMinor: Number.isInteger(obj.amount) && (obj.amount as number) >= 0 ? (obj.amount as number) : 0,
              reason: str(obj.reason),
              status: str(obj.status),
            });
          }
        }
      } catch (cause) {
        failure = cause instanceof Error ? cause.message.slice(0, 100) : 'unknown';
        error('stripe-connect-webhook handler failed', failure);
      }
      await deps.markProcessed(recorded.eventId, failure);
      return json(200, { status: 'ok' });
    } catch (cause) {
      error('stripe-connect-webhook failed', cause instanceof Error ? cause.name : 'unknown');
      return json(500, { error: 'unknown' });
    }
  };
}
