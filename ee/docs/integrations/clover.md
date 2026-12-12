# Clover integration

A served visit finds or creates a Clover customer (matched by phone or email) and appends a visit line to the
customer's note. Only guests whose contact holds a **granted marketing consent** are synced, and a consent withdrawn
after the visit stops the sync; transactional consent never covers it. Each org brings its own Clover app, so there is
no platform-wide Clover credential; self-hosters and hosted orgs set it up the same way. North America (US and Canada)
Clover hosts only.

## Set up

1. In the Clover Developer Dashboard create a web app. Note the **App ID** and **App Secret**, grant it the
   **Customers: read and write** permission, and set the Site URL and OAuth redirect to the SPA return page.
2. Save the connection with `api.set_provider_settings(org, 'pos', 'clover', 'own', {"application_id": "<App ID>", "environment": "production"}, {"application_secret": "<App Secret>"}, key)`.
   Use `"environment": "sandbox"` to test.
3. The return page calls the `clover-oauth` function with `{action: "start", org_id}` to get the Clover URL, then with
   `{action: "finish", state, code, merchant_id}` when Clover redirects back (Clover sends `code` and `merchant_id`).
   A successful finish stores the tokens in Vault and marks the connection verified.
4. An owner switches it on with `api.set_channel_enabled(org, 'pos', true, key)`.

## Operating it

- Same worker as Square: `integration-sync` with `DISPATCH_SECRET`, retries after 1, 3, 9 ... 240 minutes, dead letter
  after the sixth attempt (`app.integration_jobs`). Errors are short codes (`unauthorized`, `http_503`), never Clover
  response bodies.
- Clover access tokens expire and refresh tokens are single use: the adapter refreshes when less than 24 hours remain
  and stores the new pair. If Clover refuses the refresh, the job retries; remove and reconnect the app to recover.
- There is no revocation webhook: an uninstalled app shows up as a refused refresh or `unauthorized`.

## Limits

- Matching uses the phone number exactly as QueueThat holds it (E.164). A Clover customer typed in another format
  (for example without the country code) is not found, so a second customer may be created.
- The adapter writes the visit line to the customer's `metadata.note` and sets `marketingAllowed`.
- Deleting or anonymising a guest here does **not** remove their Clover customer; the seller does that in Clover.
- Request and response shapes come from Clover's reference and are not yet checked against a live sandbox account.
