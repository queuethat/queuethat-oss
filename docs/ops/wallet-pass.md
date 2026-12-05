# Apple Wallet pass for guests

A guest on an iPhone can add their place in line to Apple Wallet from the status page. The pass shows the ticket, the state (waiting, your turn, being served, finished), the line, the place, people ahead and the wait while waiting, and the counter once called. When the state changes the lock screen shows it, even if the guest closed the page. It is best effort: Apple decides when a push arrives, so **SMS stays the guaranteed channel**. The pass holds no name, phone or email.

How it fits together: `POST wallet-pass/issue` (button on `/v/:token`) returns a signed pass; Wallet registers the device with the function's PassKit web service; when a visit alert is queued the outbox sends an empty APNs push (channel `wallet`); the device then asks the function for the new pass, which is rebuilt from `api.get_visit_status`.

## Turn it on (hosted deployments)

You need an Apple Developer account, a **Pass Type ID** and its certificate.

1. Apple Developer, Certificates, Identifiers & Profiles: create a Pass Type ID (for example `pass.com.example.queue`), then create its certificate from a CSR. Export the certificate and private key.
2. Convert to PEM: `openssl pkcs12 -in pass.p12 -clcerts -nokeys -out pass-cert.pem` and `openssl pkcs12 -in pass.p12 -nocerts -nodes -out pass-key.pem`. Download the Apple WWDR intermediate certificate (G4) and convert it: `openssl x509 -inform der -in AppleWWDRCAG4.cer -out wwdr.pem`. Both `BEGIN PRIVATE KEY` and `BEGIN RSA PRIVATE KEY` keys work.
3. Set these secrets on the project's Edge Functions (`supabase secrets set`):

| Secret | Used by | Value |
| --- | --- | --- |
| `WALLET_PASS_TYPE_ID` | wallet-pass, dispatch-notifications | the Pass Type ID |
| `WALLET_TEAM_ID` | wallet-pass | the 10-character Apple team id |
| `WALLET_PASS_CERT` | both | pass-cert.pem contents |
| `WALLET_PASS_KEY` | both | pass-key.pem contents |
| `WALLET_WWDR_CERT` | wallet-pass | wwdr.pem contents |
| `PUBLIC_URL` | wallet-pass | the web app origin (already set for email links) |

4. Build the web app with `VITE_WALLET_PASS_URL=https://<project-ref>.supabase.co/functions/v1/wallet-pass` (or `WALLET_PASS_URL` in `config.js`). Without it the button is hidden. The function answers 404 to everything until the five wallet secrets are set, and the dispatcher leaves the wallet channel off until the type id, certificate and key are set (rows then dead-letter as `no_channel`).

Self-hosted installs do not offer the pass: `entrypoint.sh` does not pass `WALLET_PASS_URL` through, and the Apple certificate is the operator's own. The Caddyfile `form-action` already allows the API origin if you add it.

## Rotating

The Pass Type ID certificate expires after one year. Create a new certificate for the same Pass Type ID, replace `WALLET_PASS_CERT` and `WALLET_PASS_KEY`, and redeploy `wallet-pass` and `dispatch-notifications`. Existing passes keep working: Wallet matches on the Pass Type ID, not the certificate. The WWDR intermediate rotates on Apple's schedule; replace `WALLET_WWDR_CERT` when Apple publishes a new one.

## Real-device test checklist (not covered by automated tests)

The automated tests prove the signature structure with openssl, the web service protocol, the outbox and the button request. They cannot prove that Wallet accepts the pass or that APNs delivers. Run once with the real certificate on an iPhone:

1. Join a line on `/q/<slug>` from Safari on the iPhone, then tap **Add to Apple Wallet**. Wallet shows the pass with the ticket and "Waiting". If Safari shows an error instead of the sheet, check the signature and `WALLET_TEAM_ID`.
2. Add it, then check `wallet-pass` logs: a registration `POST` arrived and `app.pass_registrations` has one row for the visit.
3. Call the guest from the staff console. Within about a minute the lock screen shows "Queue update: Your turn", and opening the pass shows the counter.
4. Switch the iPhone language to Spanish, German and French and check the pass labels.
5. Finish the visit: the pass turns void and shows "Finished".
6. Remove the pass from Wallet: a `DELETE` registration arrives and the row is gone.
7. Add the pass, switch Wallet off for the app (Settings, Wallet, the pass, Allow Notifications) and confirm nothing breaks; push failures with 410 delete the registration.

Record the result in the release notes. Until this passes, keep `VITE_WALLET_PASS_URL` unset in production.

## Limits and behaviour worth knowing

- Up to five devices per visit; the oldest registration drops when a sixth arrives. Registrations are deleted 13 hours after the visit ends.
- Pushes follow the guest's alert choices (called, almost up, position and estimate changes, removed, served). An announcement never updates the pass. Quiet hours hold wallet pushes like texts, except urgent alerts.
- The pass cannot be shared from Wallet (`sharingProhibited`): it carries the visit's link token.
- The function limits each token to 30 requests a minute and each client address to 120.
- Design and security notes: `docs/ops/wallet-spike.md`.
