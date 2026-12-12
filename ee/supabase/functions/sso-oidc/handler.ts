// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// sso-oidc (#325, ADR 0015): the OpenID Connect relying party for staff single sign-on. It is reached by the
// browser without a JWT (verify_jwt = false), so everything here is written for a hostile caller: the
// database (api.sso_*) decides who may sign in, this file only speaks the protocol and never trusts the
// provider more than one verified ID token.
//
// GET /start?email=<address>   or   /start?org=<org id>
//     302 to the provider's authorization endpoint (code flow, PKCE S256, nonce, one-time state).
//     An address whose domain has no single sign-on, an unknown org and a provider that is down all
//     answer the same way: 302 to <app>/auth/sso?error=<code>.
// GET /callback?code&state
//     verifies the ID token, asks api.sso_complete, then 302 to <app>/auth/sso#token_hash=...&type=magiclink
//     (fragment, never the query; the SPA exchanges it with verifyOtp).
// POST /verify-domain  { org_id, domain }   (Authorization: Bearer <owner's JWT>)
//     200 { verified: boolean }: reads the TXT record _queuethat-sso.<domain> and lets api.sso_verify_domain decide.
//     400 invalid_input | 401 not_authenticated | 403 permission_denied | 404 not_found | 429 rate_limited
// Error codes (the closed list the SPA translates): no_sso invalid_state provider_unavailable
// provider_denied token_invalid email_missing email_not_verified domain_not_verified not_a_member
// not_allowed identity_mismatch org_suspended rate_limited failed.
import { createLocalJWKSet, jwtVerify } from 'jose';

export class DbError extends Error {}

export interface Connection { org_id: string; issuer: string; client_id: string; client_secret: string }
export type Completion =
  | { status: 'create_user' }
  | { status: 'ok'; user_id: string; email: string; role: string; created_membership: boolean };

export interface SsoDeps {
  /** Name of the cookie that binds a sign-in to the browser that started it (__Host- prefixed over https). */
  cookieName: string;
  /** The SPA origin the browser is sent back to, e.g. https://app.example.com (no trailing slash). */
  appUrl: string;
  /** This function's /callback URL, registered with the provider. */
  redirectUri: string;
  /** Server-only secret the PKCE verifier is derived from (HMAC of the state). */
  pkceKey: string;
  /** GET a JSON document from a provider URL, SSRF-guarded (see safe-fetch.ts). Throws on any failure. */
  getJson(url: string): Promise<unknown>;
  /** POST a form to the provider's token endpoint, same guard. Returns the parsed JSON body and status. */
  postForm(url: string, form: URLSearchParams, headers: Record<string, string>): Promise<{ status: number; body: unknown }>;
  /** api.sso_find. Null when there is no active connection. */
  find(domain: string | null, orgId: string | null): Promise<Connection | null>;
  /** api.sso_begin. */
  begin(orgId: string, binding: string): Promise<{ state: string; nonce: string }>;
  /** api.sso_take_state: consumes the state. */
  takeState(state: string, binding: string): Promise<{ org_id: string; nonce: string | null } | null>;
  /** api.sso_complete. Throws DbError with the SQL error text. */
  complete(a: { orgId: string; issuer: string; subject: string; email: string; emailVerified: boolean | null; newUserId: string | null }): Promise<Completion>;
  /** auth.admin.createUser with a confirmed email. Returns the new user id. */
  createUser(email: string): Promise<string>;
  /** auth.admin.generateLink (magiclink, no email sent): the hashed one-time token. */
  magicToken(email: string): Promise<string>;
  /** api.hit_rate_limit: true while within the limit. */
  hit(key: string, limit: number, windowSeconds: number): Promise<boolean>;
  /** api.add_sso_domain as the caller (owners only, idempotent): proves the caller may act for the org. Throws DbError. */
  ownerClaims(jwt: string, orgId: string, domain: string): Promise<void>;
  /** TXT strings published at a name (chunks of one record joined); empty when there are none. */
  lookupTxt(name: string): Promise<string[]>;
  /** api.sso_verify_domain (service role). */
  verifyDomain(orgId: string, domain: string, values: string[]): Promise<boolean>;
  /** Hash of the caller's network address, for rate-limit keys. */
  clientKey(req: Request): Promise<string>;
  log?(line: string, cause?: unknown): void;
}

const ALG = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'];
const STATE = /^[0-9a-f]{48}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// ASCII only: a lookalike letter must not fold into a verified domain
const EMAIL = /^[A-Za-z0-9._%+-]{1,128}@[A-Za-z0-9.-]{1,253}$/;
const DB_ERRORS: Record<string, string> = {
  sso_not_available: 'no_sso', org_suspended: 'org_suspended', invalid_input: 'failed', email_not_verified: 'email_not_verified',
  domain_not_verified: 'domain_not_verified', user_disabled: 'not_allowed', operator_forbidden: 'not_allowed',
  identity_mismatch: 'identity_mismatch', not_a_member: 'not_a_member',
};

const b64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** PKCE (RFC 7636): verifier = base64url(HMAC-SHA256(key, state)), challenge = base64url(SHA-256(verifier)). */
export async function pkce(key: string, state: string): Promise<{ verifier: string; challenge: string }> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const verifier = b64url(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(state)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

interface Discovery { authorization_endpoint: string; token_endpoint: string; jwks_uri: string; basic: boolean }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isUrl = (v: unknown): v is string => typeof v === 'string' && v.length <= 2048 && /^https?:\/\//.test(v);

async function discover(deps: SsoDeps, issuer: string): Promise<Discovery> {
  const doc = await deps.getJson(`${issuer}/.well-known/openid-configuration`);
  if (!isObj(doc) || doc.issuer !== issuer) throw new Error('issuer_mismatch');
  if (!isUrl(doc.authorization_endpoint) || !isUrl(doc.token_endpoint) || !isUrl(doc.jwks_uri)) throw new Error('bad_discovery');
  const pk = doc.code_challenge_methods_supported;
  if (Array.isArray(pk) && !pk.includes('S256')) throw new Error('no_pkce');
  const methods = doc.token_endpoint_auth_methods_supported;
  const basic = !Array.isArray(methods) || methods.includes('client_secret_basic') || !methods.includes('client_secret_post');
  // The browser is sent to authorization_endpoint: it must be https and on the issuer's own domain, so a provider
  // document cannot turn this function into a redirect to someone else's login page.
  const auth = new URL(doc.authorization_endpoint);
  const tail = (h: string) => h.split('.').slice(-2).join('.');
  const local = /^(localhost|127\.0\.0\.1)$/.test(auth.hostname);
  if ((auth.protocol !== 'https:' && !local) || tail(auth.hostname) !== tail(new URL(issuer).hostname)) throw new Error('foreign_authorization_endpoint');
  return { authorization_endpoint: doc.authorization_endpoint, token_endpoint: doc.token_endpoint, jwks_uri: doc.jwks_uri, basic };
}

function back(deps: SsoDeps, error?: string, fragment?: string, clearCookie = false): Response {
  const target = error ? `${deps.appUrl}/auth/sso?error=${error}` : `${deps.appUrl}/auth/sso#${fragment}`;
  const headers = new Headers({ Location: target, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  if (clearCookie) headers.append('Set-Cookie', `${deps.cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
  return new Response(null, { status: 302, headers });
}

function claimEmail(c: Record<string, unknown>): string | null {
  // Only the email claim: preferred_username is a login name some providers let people choose.
  const email = typeof c.email === 'string' ? c.email.trim() : null;
  return email && EMAIL.test(email) ? email : null;
}

/** The request handler. */
export function createSsoHandler(deps: SsoDeps): (req: Request) => Promise<Response> {
  async function start(url: URL, req: Request): Promise<Response> {
    if (!(await deps.hit(`sso:${await deps.clientKey(req)}`, 20, 600))) return back(deps, 'rate_limited');
    const email = url.searchParams.get('email');
    const org = url.searchParams.get('org');
    let conn: Connection | null = null;
    if (org !== null) {
      if (!UUID.test(org)) return back(deps, 'no_sso');
      conn = await deps.find(null, org.toLowerCase());
    } else if (email !== null && EMAIL.test(email.trim())) {
      conn = await deps.find(email.trim().split('@').pop()!.toLowerCase(), null);
    }
    if (!conn) return back(deps, 'no_sso');
    let disc: Discovery;
    try {
      disc = await discover(deps, conn.issuer);
    } catch (e) {
      deps.log?.('sso discovery failed', e);
      return back(deps, 'provider_unavailable');
    }
    const binding = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
    const { state, nonce } = await deps.begin(conn.org_id, binding);
    const { challenge } = await pkce(deps.pkceKey, state);
    const auth = new URL(disc.authorization_endpoint);
    auth.searchParams.set('response_type', 'code');
    auth.searchParams.set('client_id', conn.client_id);
    auth.searchParams.set('redirect_uri', deps.redirectUri);
    auth.searchParams.set('scope', 'openid email profile');
    auth.searchParams.set('state', state);
    auth.searchParams.set('nonce', nonce);
    auth.searchParams.set('code_challenge', challenge);
    auth.searchParams.set('code_challenge_method', 'S256');
    if (email !== null && org === null && EMAIL.test(email.trim())) auth.searchParams.set('login_hint', email.trim());
    const secure = deps.redirectUri.startsWith('https:') ? '; Secure' : '';
    const headers = new Headers({ Location: auth.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    headers.append('Set-Cookie', `${deps.cookieName}=${binding}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax${secure}`);
    return new Response(null, { status: 302, headers });
  }

  async function callback(url: URL, req: Request): Promise<Response> {
    if (!(await deps.hit(`sso:${await deps.clientKey(req)}`, 20, 600))) return back(deps, 'rate_limited');
    const state = url.searchParams.get('state') ?? '';
    // consume the state first: whatever happens next, this attempt cannot be replayed
    const binding = req.headers.get('cookie')?.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${deps.cookieName}=`))?.slice(deps.cookieName.length + 1) ?? '';
    const taken = STATE.test(state) ? await deps.takeState(state, binding) : null;
    // a state that is unknown, used, expired or started in another browser looks the same
    if (!taken || taken.nonce === null) return back(deps, 'invalid_state');
    const nonce = taken.nonce;
    if (url.searchParams.has('error')) return back(deps, 'provider_denied');
    const code = url.searchParams.get('code') ?? '';
    if (code === '' || code.length > 2048) return back(deps, 'token_invalid');
    const conn = await deps.find(null, taken.org_id);
    if (!conn) return back(deps, 'no_sso');

    let claims: Record<string, unknown>;
    try {
      const disc = await discover(deps, conn.issuer);
      const { verifier } = await pkce(deps.pkceKey, state);
      const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: deps.redirectUri, code_verifier: verifier });
      const headers: Record<string, string> = {};
      if (disc.basic) {
        headers.Authorization = `Basic ${btoa(`${encodeURIComponent(conn.client_id)}:${encodeURIComponent(conn.client_secret)}`)}`;
      } else {
        form.set('client_id', conn.client_id);
        form.set('client_secret', conn.client_secret);
      }
      const res = await deps.postForm(disc.token_endpoint, form, headers);
      if (res.status !== 200 || !isObj(res.body) || typeof res.body.id_token !== 'string') return back(deps, 'token_invalid');
      const jwks = await deps.getJson(disc.jwks_uri);
      if (!isObj(jwks) || !Array.isArray(jwks.keys)) return back(deps, 'provider_unavailable');
      const { payload } = await jwtVerify(res.body.id_token, createLocalJWKSet(jwks as never), {
        issuer: conn.issuer, audience: conn.client_id, algorithms: ALG, requiredClaims: ['sub', 'exp', 'iat'],
      });
      if (payload.nonce !== nonce) return back(deps, 'token_invalid');
      if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== conn.client_id) return back(deps, 'token_invalid');
      if (typeof payload.sub !== 'string' || payload.sub.length > 255) return back(deps, 'token_invalid');
      claims = payload as Record<string, unknown>;
    } catch (e) {
      deps.log?.('sso token rejected', e);
      return back(deps, 'token_invalid');
    }

    const email = claimEmail(claims);
    if (!email) return back(deps, 'email_missing');
    const ev = claims.email_verified;
    const emailVerified = ev === true || ev === 'true' ? true : ev === false || ev === 'false' ? false : null;
    const ask = (newUserId: string | null) => deps.complete({
      orgId: conn.org_id, issuer: conn.issuer, subject: claims.sub as string, email, emailVerified, newUserId,
    });
    try {
      let done = await ask(null);
      if (done.status === 'create_user') done = await ask(await deps.createUser(email.toLowerCase()));
      if (done.status !== 'ok') return back(deps, 'failed');
      const token = await deps.magicToken(done.email);
      return back(deps, undefined, `token_hash=${encodeURIComponent(token)}&type=magiclink`);
    } catch (e) {
      const sql = e instanceof DbError ? Object.keys(DB_ERRORS).find((k) => e.message.includes(k)) : undefined;
      if (!sql) deps.log?.('sso sign-in failed', e);
      return back(deps, sql ? DB_ERRORS[sql] : 'failed');
    }
  }

  const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

  async function verifyDomain(req: Request): Promise<Response> {
    const jwt = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
    if (!jwt) return json(401, { error: 'not_authenticated' });
    let body: { org_id?: unknown; domain?: unknown };
    try {
      body = await req.json();
    } catch {
      return json(400, { error: 'invalid_input' });
    }
    const domain = typeof body.domain === 'string' ? body.domain.trim().toLowerCase() : '';
    if (typeof body.org_id !== 'string' || !UUID.test(body.org_id) || domain.length > 253 || !DOMAIN.test(domain)) return json(400, { error: 'invalid_input' });
    if (!(await deps.hit(`sso-verify:${await deps.clientKey(req)}`, 30, 600))) return json(429, { error: 'rate_limited' });
    try {
      await deps.ownerClaims(jwt, body.org_id.toLowerCase(), domain);
    } catch (e) {
      const known = ['not_authenticated', 'not_found', 'permission_denied', 'forbidden_role', 'invalid_input', 'domain_taken'].find((k) => e instanceof DbError && e.message.includes(k));
      if (!known) deps.log?.('sso verify-domain failed', e);
      return json(known === 'not_authenticated' ? 401 : known === 'not_found' ? 404 : known === 'invalid_input' || known === 'domain_taken' ? 400 : 403, { error: known === 'forbidden_role' ? 'permission_denied' : known ?? 'failed' });
    }
    let values: string[] = [];
    try {
      values = await deps.lookupTxt(`_queuethat-sso.${domain}`);
    } catch {
      // no record, or the resolver is down: both read as "not verified yet"
    }
    return json(200, { verified: await deps.verifyDomain(body.org_id.toLowerCase(), domain, values) });
  }

  return async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (req.method === 'POST' && new URL(req.url).pathname.replace(/\/+$/, '').endsWith('/verify-domain')) {
      try {
        return await verifyDomain(req);
      } catch (e) {
        deps.log?.('sso error', e);
        return json(500, { error: 'failed' });
      }
    }
    if (req.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
    const url = new URL(req.url);
    const route = url.pathname.replace(/\/+$/, '').split('/').pop();
    try {
      if (route === 'start') return await start(url, req);
      if (route === 'callback') return await callback(url, req);
    } catch (e) {
      deps.log?.('sso error', e);
      return back(deps, 'failed');
    }
    return new Response(null, { status: 404 });
  };
}
