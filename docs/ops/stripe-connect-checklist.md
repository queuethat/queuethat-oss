# Stripe Connect sandbox checklist

Use Stripe **test mode** with a platform set up per [stripe-connect.md](stripe-connect.md) and a
test Standard account to connect. Tick each item and note anything unexpected.

- [ ] **Connect.** As owner, Admin > Stripe payments > Connect Stripe, approve in Stripe. The card shows *Connected* and the currency; the URL no longer has `code=`.
- [ ] **Wrong role.** A staff member sees the card read-only, without a Connect button.
- [ ] **Deposit.** Give a service a deposit policy in the account's currency, book as a guest, pay with `4242...`. The appointment becomes booked; the charge appears on the *connected* account, not the platform.
- [ ] **Hold then release.** Book a service with a card-hold policy, then cancel in time. The authorization is released on the connected account.
- [ ] **Hold then capture.** Same policy; mark the guest a no-show. The hold is captured on the connected account.
- [ ] **Refund.** Refund a deposit from the app. The refund shows on the connected account.
- [ ] **No-show fee.** Save a card, mark a no-show, and see the off-session fee charged on the connected account.
- [ ] **Currency rule.** Try a policy in a different currency. Saving is refused.
- [ ] **Dispute.** In Stripe, create a dispute with test card `4000 0000 0000 0259`. A row appears in `app.payment_disputes`.
- [ ] **Deauthorize.** In the Stripe dashboard, revoke the platform's access. The card shows *Disconnected* and booking stops asking for payment.
- [ ] **Reconnect.** Connect again; payments resume.
- [ ] **Replay.** Resend a webhook event from Stripe. Nothing changes twice.
