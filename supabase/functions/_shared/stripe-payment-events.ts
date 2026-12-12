// What a Stripe event means for a payment, in one place: provider-webhook (per-org endpoints) and
// stripe-connect-webhook (connected accounts) both read events through it. The state rules themselves
// live in api.apply_payment_event.

export type PaymentEventType =
  | 'authorized'
  | 'succeeded'
  | 'canceled'
  | 'failed'
  | 'setup_succeeded'
  | 'refunded';

export interface ParsedPaymentEvent {
  type: PaymentEventType;
  /** The intent id, or the setup intent id for `setup_succeeded`. */
  objectId: string;
  /** org_id written into the object's metadata at creation, or the nil uuid when it is not a uuid. */
  metaOrg: string | null;
  amountMinor: number | null;
  customerId: string | null;
  paymentMethodId: string | null;
}

const TYPES: Record<string, PaymentEventType> = {
  'payment_intent.amount_capturable_updated': 'authorized',
  'payment_intent.succeeded': 'succeeded',
  'payment_intent.canceled': 'canceled',
  'payment_intent.payment_failed': 'failed',
  'setup_intent.succeeded': 'setup_succeeded',
  'charge.refunded': 'refunded',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const str = (v: unknown) => (typeof v === 'string' && v !== '' && v.length <= 200 ? v : null);

/** Null for an event type we don't act on or an object without the id we need. */
export function parseStripePaymentEvent(event: {
  type?: unknown;
  data?: { object?: Record<string, unknown> };
}): ParsedPaymentEvent | null {
  const type = typeof event.type === 'string' ? TYPES[event.type] : undefined;
  const obj = event.data?.object;
  if (!type || !obj) return null;
  const objectId = str(type === 'refunded' ? obj.payment_intent : obj.id);
  if (!objectId) return null;
  const meta = (obj.metadata ?? {}) as Record<string, unknown>;
  const rawMeta = str(meta.org_id);
  // A metadata org that isn't even a uuid can't match the endpoint's: pass the nil uuid so it mismatches.
  const metaOrg =
    rawMeta === null ? null : UUID.test(rawMeta) ? rawMeta : '00000000-0000-0000-0000-000000000000';
  return {
    type,
    objectId,
    metaOrg,
    amountMinor:
      type === 'refunded' && Number.isInteger(obj.amount_refunded) ? (obj.amount_refunded as number) : null,
    customerId: str(obj.customer),
    paymentMethodId: str(obj.payment_method),
  };
}
