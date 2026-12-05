# Apple Wallet pass spike (W0, #208)

**Verdict: go.** A pass can be built and signed inside an Edge Function with WebCrypto only. No new dependency enters the licence gate.

## What was proven

| Question                                              | Result                                                                                                                            | Evidence                                                                    |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Can Deno sign the manifest without a CMS library?      | Yes. `packages/providers/src/wallet/pkcs7.ts` builds a detached CMS SignedData (SHA-256, RSA PKCS#1 v1.5) with signed attributes. | `pkpass.test.ts`: `openssl smime -verify` accepts it; a changed manifest fails |
| Does the zip need compression?                         | No. `zip.ts` writes a stored zip.                                                                                                  | `unzip` extracts it in the test                                             |
| Which key formats work?                                | PKCS#8 and PKCS#1 (`BEGIN RSA PRIVATE KEY`, what Apple-exported keys usually are).                                                 | Both cases in `pkpass.test.ts`                                              |
| Can the update push be interpreted correctly?          | Yes. `push.ts` maps 200, 410, `BadDeviceToken`, 429 and 5xx to sent, gone or retry.                                                | `push.test.ts`                                                              |
| Can an Edge Function send a certificate-auth APNs push? | Code is written (`_shared/wallet-apns.ts`, `Deno.createHttpClient({cert,key})`, HTTP/2 by ALPN). Not exercised against Apple.      | Needs the Pass Type ID certificate                                          |

## What is not proven (needs Apple certificates and an iPhone)

1. That Wallet accepts a pass signed by the real Pass Type ID certificate and the Apple WWDR intermediate. The test CA only proves the CMS structure. Checklist: `docs/ops/wallet-pass.md` (W5).
2. That `api.push.apple.com` accepts the client-certificate push from Deno and the device then refreshes the pass.
3. Lock-screen timing. Apple documents update pushes as best effort, so SMS stays the guaranteed channel.

## Decisions made here

- **Pass auth token is the guest's visit token, not an HMAC of the serial.** The ticket proposed an HMAC. It cannot work with I-7: the server never stores the token, yet every pass refresh must rebuild the pass with its `/v/:token` link. Wallet sends the pass's `authenticationToken` with each fetch, so using the token there lets the server verify it by hash and rebuild the link without storing it. The token is already inside the pass as its link, so the pass holder gains no capability they did not have. Alternative rejected: HMAC token plus a stored token (breaks I-7). Revisit in the W2 security review.
- **Serial number is the visit id.** One pass per visit; it is only an identifier, the token is the secret.
- **Signer env (W2):** `WALLET_PASS_CERT`, `WALLET_PASS_KEY`, `WALLET_WWDR_CERT`, `WALLET_PASS_TYPE_ID`, `WALLET_TEAM_ID`. Dormant (button hidden, function answers 404) when unset.
