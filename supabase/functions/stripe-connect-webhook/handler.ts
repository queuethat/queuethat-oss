// Connect S2 (#330): stripe-connect-webhook. Stripe posts events from businesses' connected accounts here
// (one Connect endpoint per platform, its own signing secret). The Stripe-Signature is the gate and is
// checked before any database call. An event is tied to a payment by the account that sent it, never by
// anything else in the body (api.apply_connect_event), so an account can only affect payments created on it.
//
// POST  (Stripe-Signature)
//   200 {status:"ok"}       verified and applied (replays apply to nothing new); an event with no connected
//                           account and an event type we don't act on are 200s that do no work
//   400 {error:"invalid_signature"}   bad, stale or missing signature; nothing is written
//   405                     anything but POST
//   413 {error:"too_large"}
//   500 {error:"unknown"}   applying failed; Stripe retries, and applying is idempotent. The event row (audit)
//                           is written after a successful apply, so a retry is never mistaken for a replay.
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
  /** api.refresh_payment_account */
  refresh(account: string, chargesEnabled: boolean, currency: string): Promise<number>;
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

/** The body as text, or null when it passes MAX_BODY bytes (counted as it streams, so a chunked body can't skip the cap). */
async function readCapped(req: Request): Promise<string | null> {
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

export function createConnectWebhookHandler(deps: ConnectWebhookDeps): (req: Request) => Promise<Response> {
  const log = deps.log ?? (() => {});
  const error = deps.error ?? ((line: string, cause: unknown) => log(`${line}: ${String(cause)}`));
  const now = deps.now ?? (() => Date.now());
  return async (req) => {
    if (req.method !== 'POST') return new Response(null, { status: 405 });
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return json(413, { error: 'too_large' });
    const body = await readCapped(req);
    if (body === null) return json(413, { error: 'too_large' });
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
    const isUpdate = type === 'account.updated';
    if (!parsed && type !== 'account.application.deauthorized' && !isDispute && !isUpdate) return json(200, { status: 'ok' });

    try {
      // Apply first. Every step is idempotent (forward-only payment states, one dispute row per id, a
      // repeated disconnect changes nothing), so Stripe's retry after a failure is safe and a transient
      // database error never drops an event. The event row is the audit trail and is written after.
      if (parsed) {
        const result = await deps.apply(account, parsed);
        if (result === 'unknown_intent') log(`connect ${type}: no payment for that intent on that account`);
        if (result === 'org_mismatch') log(`connect ${type}: metadata org differs from the payment's org, ignored`);
      } else if (type === 'account.application.deauthorized') {
        await deps.disconnect(account);
      } else if (isUpdate) {
        // Only for the account that sent it: the event's own id, not the object's, names the account.
        const currency = typeof obj.default_currency === 'string' ? obj.default_currency.toLowerCase() : '';
        if (/^[a-z]{3}$/.test(currency)) await deps.refresh(account, obj.charges_enabled === true, currency);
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
      // 500 so Stripe retries; the message is a code of ours, never the event's content.
      error('stripe-connect-webhook failed', cause instanceof Error ? cause.message.slice(0, 100) : 'unknown');
      return json(500, { error: 'unknown' });
    }
    try {
      // Only the type and account are kept: the payload carries customers' payment details.
      const recorded = await deps.record(id, { type, account });
      if (!recorded.isDuplicate) await deps.markProcessed(recorded.eventId);
    } catch (cause) {
      // The event was applied; losing its audit row must not make Stripe resend it forever.
      error('stripe-connect-webhook audit failed', cause instanceof Error ? cause.name : 'unknown');
    }
    return json(200, { status: 'ok' });
  };
}
