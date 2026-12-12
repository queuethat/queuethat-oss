// 3-PAY4 (#365): Stripe events become payment state. Registered under `stripe` in index.ts. The
// signature check and event-id de-duplication already happened in provider-webhook; the monotonic
// ordering and the org cross-check live in api.apply_payment_event (one owner for the rule).
import { parseStripePaymentEvent, type PaymentEventType } from '../../_shared/stripe-payment-events.ts';
import type { WebhookHandler } from '../handler.ts';

export type { PaymentEventType };

export interface PaymentEventArgs {
  orgId: string;
  type: PaymentEventType;
  objectId: string;
  metaOrg: string | null;
  amountMinor: number | null;
  customerId: string | null;
  paymentMethodId: string | null;
}

/** api.apply_payment_event: applied, ignored, unknown_intent or org_mismatch. */
export type ApplyPaymentEvent = (args: PaymentEventArgs) => Promise<string>;

export function stripePaymentHandler(
  apply: ApplyPaymentEvent,
  log: (line: string) => void = () => {},
): WebhookHandler {
  return async ({ orgId, rawBody }) => {
    if (!orgId) return;
    let event: { type?: unknown; data?: { object?: Record<string, unknown> } };
    try {
      event = JSON.parse(new TextDecoder().decode(rawBody));
    } catch {
      return;
    }
    const parsed = parseStripePaymentEvent(event); // events we don't act on are acknowledged
    if (!parsed) return;
    const result = await apply({ orgId, ...parsed });
    if (result === 'unknown_intent') log(`stripe ${event.type}: no payment for that intent in this org`);
    if (result === 'org_mismatch') log(`stripe ${event.type}: metadata org differs from the endpoint org, ignored`);
  };
}
