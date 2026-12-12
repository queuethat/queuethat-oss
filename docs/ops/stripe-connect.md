# Stripe Connect: guests pay the business's own Stripe account

Each business connects its **own** Stripe account (a Standard account, via OAuth). Guest deposits,
card holds and no-show fees are direct charges on that account: the business owns the money,
refunds and disputes. The platform takes no fee and never holds funds.

## How it works
1. An owner or admin opens **Admin > Integrations > Stripe payments** and presses *Connect Stripe*.
2. The `stripe-connect` function (`ee/supabase/functions/stripe-connect`) stores a one-time state
   and returns Stripe's authorize URL. Stripe sends the admin back to `/admin/x/stripe-connect?code=&state=`.
3. The page calls the function again with the code. The function exchanges it, asks Stripe whether
   charges are enabled and what the default currency is, and saves the account id.
4. From then on every payment row is stamped with the connected account when it is created
   (immutable). Capture, release and refund use the stamped account, so reconnecting a different
   account never moves old payments. The `Stripe-Account` header is sent on each Stripe call and
   Stripe.js loads with `{stripeAccount}`.
5. The `stripe-connect-webhook` function receives events for connected accounts, finds the payment
   by `(account, payment intent)` and never trusts ids in the event body.

## Platform setup (once per deployment)
1. In the Stripe dashboard enable **Connect** and create a **Standard** platform. Copy the client id (`ca_...`).
2. Add the redirect URI `PUBLIC_URL/admin/x/stripe-connect` (exactly, per environment).
3. Add a **Connect** webhook endpoint (events from connected accounts) pointing at
   `<supabase>/functions/v1/stripe-connect-webhook` with the events `payment_intent.*`,
   `charge.refunded`, `charge.dispute.created`, `account.updated`,
   `account.application.deauthorized`. Copy its signing secret.
4. Set Edge Function secrets: `STRIPE_SECRET_KEY` (platform key), `STRIPE_CONNECT_CLIENT_ID`,
   `STRIPE_CONNECT_WEBHOOK_SECRET` (comma-separate two secrets while rotating), `PUBLIC_URL`,
   `STRIPE_PUBLISHABLE_KEY`. Live keys also need `PAYMENTS_LIVE=true`.
5. Without `STRIPE_CONNECT_CLIENT_ID` the function answers 503 and the card says setup is unavailable.

## Self-hosting
The same steps apply with your own Stripe platform. A deployment that does not use Connect keeps the
single-account behaviour from [stripe-test-mode.md](stripe-test-mode.md): payments then use the
platform key and the stored account is empty.

## Rules to know
- **Currency:** a payment policy must use the connected account's default currency; saving another currency fails with `currency_mismatch`.
- **Disconnect** (from the card, or when the business revokes access in Stripe): booking stops asking
  for payment. Holds already placed stay on the business's Stripe account; release or capture them
  there. Reconnecting the same account turns payments back on.
- An account id can be connected to one organization at a time (`account_in_use`).
- Disputes are recorded in `app.payment_disputes` and managed in the Stripe dashboard. Notifying
  managers is tracked in #340.
- Stripe test card numbers: `4242 4242 4242 4242` succeeds, `4000 0000 0000 9995` declines.

Verify a sandbox with [stripe-connect-checklist.md](stripe-connect-checklist.md).
