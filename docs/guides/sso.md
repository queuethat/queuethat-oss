# Single sign-on for staff (OpenID Connect)

Staff sign in with your organisation's identity provider (Microsoft Entra ID, Okta, Google Workspace or any
OpenID Connect provider). Owners set it up under Admin, Single sign-on. Design and limits: ADR 0015.

## Set up

1. **Register the app at your provider.** Create an OpenID Connect web application ("confidential client",
   authorization code flow). Paste the redirect URI shown on the setup page (it ends in
   `/functions/v1/sso-oidc/callback`). Scopes: `openid email`.
2. **Enter the issuer, client ID and client secret** on the setup page and save. The secret is stored
   encrypted and never shown again.
3. **Claim your email domains.** Add each domain, publish the TXT record shown
   (`_queuethat-sso.<domain>` = `queuethat-sso=<token>`) at your DNS host, then press Check now.
   Only addresses on a verified domain can sign in this way.
4. **Test.** Press Test sign-in and sign in as an owner whose email is on a verified domain. The page then
   shows "Tested".
5. **Optional: require it** (below).

| Provider | Issuer URL | Notes |
| --- | --- | --- |
| Microsoft Entra ID | `https://login.microsoftonline.com/<tenant-id>/v2.0` | Add the optional `email` claim to the ID token. Entra does not say whether the email is verified, so turn on "Trust email addresses the provider does not mark as verified", only if you control every account in the tenant. |
| Okta | `https://<your-org>.okta.com` | Use the org authorization server, or `/oauth2/default`. |
| Google Workspace | `https://accounts.google.com` | Restrict the OAuth consent screen to your organisation (Internal). |

## Who gets in

- A person signs in when the provider vouches for an email on one of your verified domains.
- Someone already on your team keeps their role. A new person is added automatically as the role you chose
  (Staff or Manager), if "Add people automatically" is on. Owner and admin are never given this way.
- After the first sign-in the provider's own identifier (issuer and subject) identifies the person, not the
  email, so a renamed mailbox does not change who they are.
- To remove someone, remove them from the team. Their link to the provider goes with the membership.

## Requiring single sign-on

With "Require single sign-on" on, staff and managers whose email is on a verified domain can no longer sign in
with an email code, a recovery link or a password. **Owners always can** (email code), so a broken provider
setup never locks you out. Switching it on signs those people out once; they come back through the provider. A member who has signed in through the provider stays covered if they change their email. It needs the
Test sign-in first and a verified domain.

It works through the Auth hook `private.sso_access_token_hook`. It is enabled in `supabase/config.toml` and on
self-hosted installs by environment variables; on a hosted Supabase project enable it under Authentication,
Hooks (docs/ops/pilot-deploy.md). **Without the hook the switch has no effect**; prove it with a password
sign-in by a non-owner on the domain, which must answer 403 `sso_required`.

## Errors people can see

| Code | Meaning and fix |
| --- | --- |
| `no_sso` | No single sign-on for that address. Use the email code. |
| `invalid_state` | The sign-in expired or started in another browser. Start again. |
| `provider_unavailable`, `provider_denied`, `token_invalid` | The provider did not answer, refused, or sent something unacceptable. Retry; check the issuer and secret. |
| `email_missing` | The provider sent no email. Allow the `email` claim (Entra: optional claim). |
| `email_not_verified` | The provider does not confirm the email. Entra: turn on the trust setting. |
| `domain_not_verified` | The address is not on a verified domain. |
| `not_a_member` | Automatic adding is off and the person was not invited. |
| `not_allowed`, `identity_mismatch` | The account cannot use SSO, or is linked to a different identity. Remove and re-add the member. |
| `org_suspended`, `rate_limited`, `failed` | Suspended organisation, too many tries, or an unexpected error. |

## Known limits

- One provider per organisation. No SAML, SCIM, group-to-role mapping or back-channel logout.
- Someone who controls a verified domain's provider can sign in any existing account on that domain, including
  a person who is also in another organisation. Verify only domains you own.
- Someone who owns any organisation is never required to use SSO, in any organisation they belong to.
- Supabase multi-factor step-up is not available to people SSO is required of.
