# ADR 0015: OpenID Connect single sign-on for staff

Status: accepted
Tickets: epic #323; stages #324 (data), #325 (Edge Function), #326 (web), #327 (enforcement).

## Context

Universities, clinics and other larger organisations will not hand every staff member another
password. They want staff to sign in with the organisation's own identity provider (Microsoft Entra
ID, Okta, Google Workspace, Keycloak, any OpenID Connect provider), to have new staff appear
without an invitation, and to switch off password and email-code sign-in for their domain.

Today staff sign in with an email code or password through Supabase Auth, and a signed-in user holds
a row in `app.memberships` per organisation. Guests never sign in (I-7); this ADR is about staff only.

## Decision 1: who speaks OIDC to the provider

**(A) Supabase Auth custom OIDC providers** (`/auth/v1/admin/custom-providers`). Least code. But a
provider is per project, not per organisation, so the dynamic per-tenant registration would be
driven through the admin API with the service key; Auth links an identity to an existing user by
email *before* we can apply any rule about which organisation may vouch for that address; and the
feature needs a recent Auth release on every self-hosted install.

**(B) An ee Edge Function, `sso-oidc`, is the OIDC relying party (chosen).** Per-organisation
configuration lives in our tables; we verify the provider's ID token ourselves (`jose`: discovery,
JWKS, issuer, audience, nonce, expiry), apply the domain and identity rules below, and only then ask
Auth to mint a session. More code is ours, but that code is the security-critical part and it stays
small: authorization-code flow with PKCE, one provider per organisation, no refresh tokens, no
provider API calls after sign-in.

## Rules that make (B) safe

A provider is configured by an organisation admin, so a provider is only trusted to speak for
addresses its organisation can prove it owns.

1. **Verified domains.** An org adds a domain and proves it with a DNS TXT record
   (`_queuethat-sso.<domain>`). A domain can be verified by exactly one org at a time.
2. **An ID token signs in only an address on one of that org's verified domains.** Otherwise it is
   refused, whatever the token says. If `email_verified` is present it must be `true` (Entra omits
   it, so absence is accepted: the org controls both the domain and the provider).
3. **Identity is the provider's `sub`, not the email.** `app.sso_identities (org_id, issuer,
   subject) -> user_id`. The first sign-in links by verified-domain email (an existing user keeps
   their account, memberships and history); after that a changed email at the provider changes
   nothing.
4. **Just-in-time membership.** If the user has no membership in the org and the org has JIT on,
   one is created with the org's default role. The default is `staff`; `manager` is selectable;
   `owner` and `admin` can never be granted by SSO. Existing members keep their role. A removed
   member loses their identity rows; if JIT is on they return at the next sign-in, so removing
   someone for good means removing them at the provider (documented in the guide).
5. **A deployment can refuse chosen accounts** through the no-op extension point
   `private.ext_sso_user_allowed` (a hosted service uses it to keep its operators out of SSO).
6. **State is one-time and short-lived**: `app.sso_states` holds sha256(state), nonce, expiry
   (10 minutes), consumed on callback. The PKCE verifier is derived by HMAC from the state, never
   stored (same approach as ADR 0014).
7. **Only owners configure SSO** (connection, domains, enforcement); admins can read the settings.
   Who may sign in to an org is its most sensitive setting.
8. **A successful sign-in by an owner is the test**: it sets `tested_at`, which enforcement needs.
9. **The client secret lives in Vault**; tables hold its id only. The browser never sees it.

## Hardening from the security review

- **The sign-in is bound to the browser** that started it: `/start` sets an HttpOnly, SameSite=Lax cookie whose hash is stored
  with the state, so a callback link forwarded to someone else is refused (login CSRF).
- **`email_verified` must be true.** Providers that never send it (Microsoft Entra) need the owner to tick "trust this
  provider's email addresses". Only the `email` claim names a user (never `preferred_username`), ASCII only.
- **An unconfirmed account on the address is deleted, not linked**, so a password chosen by someone who registered the
  address first never survives the real person's first SSO sign-in.
- **The authorization endpoint must be https on the issuer's own domain**, so a provider document cannot redirect people
  to another site from our domain.
- **Domain proof is decided in the database**: the function reports the TXT values it saw, `api.sso_verify_domain` compares.

Residual risks, accepted and documented for admins: (1) DNS rebinding between our address check and `fetch()` can still
reach a private address with a blind request; the answer is never shown. Deployments should also deny private ranges at
the network edge. (2) A verified-domain owner's provider can sign in any existing account on that domain, including a
person who also belongs to other orgs with that address; this follows from "the domain owner vouches for its addresses".

## Session hand-off

```mermaid
sequenceDiagram
  participant B as Browser (SPA)
  participant F as sso-oidc (Edge Function)
  participant P as Identity provider
  participant A as Supabase Auth
  B->>F: GET /start?email=a@uni.edu
  F->>F: domain -> org connection (service role)
  F-->>B: 302 provider authorize (state, nonce, PKCE)
  B->>P: sign in (MFA, policies are the provider's)
  P-->>B: 302 /callback?code&state
  B->>F: GET /callback
  F->>P: token request (code + verifier + secret)
  F->>F: verify ID token, domain, identity, JIT membership
  F->>A: admin.generateLink(magiclink, email)
  F-->>B: 302 /auth/sso#token_hash=...
  B->>A: verifyOtp(token_hash)
  A-->>B: session (normal Supabase session)
```

The session is an ordinary Supabase session, so RLS, `private.has_role` and every `api.*` function
work unchanged. No anon RPC is added (I-4): lookup by email happens inside the Edge Function, which
answers with a redirect or a generic "no single sign-on for this address", and is rate limited per IP.

## Enforcement and break-glass

An owner can switch on "require SSO". Then password, emailed-code and recovery sign-in are refused for
non-owner members whose email is on a verified domain of that org. **Owners (of any org) are exempt**: they keep their
email-code sign-in, so a broken provider never locks an org out. It can only be switched on after an owner's
successful SSO sign-in (`tested_at`) and with a verified domain.

Mechanism (spike result, checked against the local Auth server): the Auth `custom_access_token` hook
`private.sso_access_token_hook` runs on every new session. It returns a 403 `sso_required` for a user
`private.sso_enforced_for` names, unless `api.sso_complete` accepted that user in the last 30 seconds
(`app.sso_sessions` marker, consumed once) and the grant is `magiclink` or `otp` (the hand-off token). Observed
`authentication_method` values: `password`, `otp` (emailed code), `magiclink`, `token_refresh`; refresh always
passes, so a refresh never needs the provider. Switching enforcement on ends the existing sessions of the members it covers once. The hook must be enabled: `config.toml` does it
locally and for self-hosting; hosted projects set it under Authentication, Hooks (see `docs/ops/pilot-deploy.md`).
Without the hook, enforcement is not applied, so the setup page cannot be trusted alone: the guide says so.

## Plan gating

Creating a connection is guarded by the entitlement `feature.sso`, default `true` (self-hosted
installs unchanged), through `private.enforce_feature`, like the other ee features. Existing rows
keep working after a downgrade. Code lives in `ee/` (function, admin page); the tables and RPCs are
core migrations because `ee/` ships no migrations (as ADR 0014).

## Out of scope

SAML (#375), SCIM provisioning, group-to-role mapping, multiple providers per org, SSO for guests,
IdP-initiated sign-in, back-channel logout.

## Stages

1. Data model, admin RPCs, domain verification (core migration).
2. `sso-oidc` Edge Function: start, callback, session hand-off, JIT (ee, anon-reachable, security review).
3. Web: "Continue with single sign-on" on sign-in, `/auth/sso` callback, admin setup page (ee).
4. Enforcement, break-glass, and the setup guide for Entra, Okta and Google Workspace.
