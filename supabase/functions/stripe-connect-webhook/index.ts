// stripe-connect-webhook entry point. The logic and its contract are in handler.ts.
import { createClient } from '@supabase/supabase-js';
import { createObserver } from '../_shared/observe.ts';
import { createConnectWebhookHandler } from './handler.ts';

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const api = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
}).schema('api');
const observe = createObserver('stripe-connect-webhook', Deno.env.get('SENTRY_DSN'));
// STRIPE_CONNECT_WEBHOOK_SECRET may list several secrets, comma separated, newest first (a rotation).
const secrets = env('STRIPE_CONNECT_WEBHOOK_SECRET').split(',').map((s) => s.trim()).filter(Boolean);

Deno.serve(
  observe.serve(createConnectWebhookHandler({
    secrets,
    async record(eventKey, payload) {
      const { data, error } = await api.rpc('record_webhook_event', {
        p_provider: 'stripe_connect', p_event_key: eventKey, p_org_id: null, p_payload: payload,
      });
      if (error) throw new Error('record_webhook_event');
      const row = Array.isArray(data) ? data[0] : data;
      return { eventId: Number(row.event_id), isDuplicate: row.is_duplicate === true };
    },
    async markProcessed(eventId, failure) {
      const { error } = await api.rpc('mark_webhook_processed', { p_event_id: eventId, p_error: failure ?? null });
      if (error) throw new Error('mark_webhook_processed');
    },
    async apply(account, e) {
      const { data, error } = await api.rpc('apply_connect_event', {
        p_account: account, p_type: e.type, p_object_id: e.objectId, p_meta_org: e.metaOrg,
        p_amount_minor: e.amountMinor, p_customer_id: e.customerId, p_payment_method_id: e.paymentMethodId,
      });
      if (error) throw new Error('apply_connect_event');
      return String(data);
    },
    async disconnect(account) {
      const { data, error } = await api.rpc('disconnect_payment_account', { p_account: account });
      if (error) throw new Error('disconnect_payment_account');
      return Number(data);
    },
    async refresh(account, chargesEnabled, currency) {
      const { data, error } = await api.rpc('refresh_payment_account', {
        p_account: account, p_charges_enabled: chargesEnabled, p_currency: currency,
      });
      if (error) throw new Error('refresh_payment_account');
      return Number(data);
    },
    async dispute(d) {
      const { data, error } = await api.rpc('record_payment_dispute', {
        p_account: d.account, p_dispute_id: d.disputeId, p_intent_id: d.intentId,
        p_amount_minor: d.amountMinor, p_reason: d.reason, p_status: d.status,
      });
      if (error) throw new Error('record_payment_dispute');
      return String(data);
    },
    log: observe.log,
    error: observe.error,
  })),
);
