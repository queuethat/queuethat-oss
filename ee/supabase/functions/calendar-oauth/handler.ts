// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// calendar-oauth (#282, ADR 0014): a member connects, lists and disconnects their own Google or
// Microsoft calendar. The provider redirects back to the signed-in SPA (not here), which posts code
// and state with the member's JWT, so the one-time state is checked against the member who started
// the flow (no login CSRF). The refresh token goes straight to Vault (api.finish_calendar_connect) and
// never reaches the browser. An Edge Function because only it may hold the OAuth app secrets.
//
// POST (Authorization: Bearer <user JWT>)
//   { action: "providers" }                         -> 200 { providers: ["google", ...] }  apps this deployment set up
//   { action: "start", org_id, provider }           -> 200 { url }   send the member to the provider
//   { action: "finish", state, code }               -> 200 { id }    connected; tokens are in Vault
//   { action: "calendars", connection_id }          -> 200 { calendars: [{ id, name, primary }] }  names are not stored
//   { action: "disconnect", connection_id }         -> 200 { ok: true }  revoked where possible, then deleted
//   400 invalid_input | 401 not_authenticated | 403 feature_not_in_plan | 404 not_found | 409 reauth_required
//   | 502 provider_refused | 503 not_configured
import { ReauthError, type CalendarProviderName } from '../../../integrations/index.ts';
import type { CalendarClients } from '../_shared/calendar-clients.ts';

export class DbError extends Error {}

export interface CalendarOAuthDeps {
  clients: CalendarClients;
  /** The SPA page the provider sends the member back to (registered with both OAuth apps). */
  redirectUri: string;
  /** Server-only secret the PKCE verifier is derived from (HMAC of the state), so nothing extra is stored. */
  pkceKey: string;
  userId(jwt: string): Promise<string | null>;
  /** api.begin_calendar_connect as the caller. Throws DbError with the SQL error. */
  begin(jwt: string, orgId: string, provider: CalendarProviderName): Promise<string>;
  /** api.finish_calendar_connect (service role). Throws DbError. */
  finish(state: string, userId: string, refreshToken: string): Promise<string>;
  /** api.calendar_credentials (service role): null for someone else's or an unknown connection. */
  credentials(id: string, userId: string): Promise<{ provider: CalendarProviderName; refresh_token: string | null; shared: boolean; watches: { channel_id: string; resource_id: string | null }[] } | null>;
  /** api.disconnect_calendar as the caller. */
  disconnect(jwt: string, id: string): Promise<void>;
  log?(line: string): void;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const STATUS: Record<string, number> = {
  invalid_input: 400, not_authenticated: 401, feature_not_in_plan: 403, permission_denied: 403, not_found: 404,
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATE = /^(google|microsoft)\.[0-9a-f]{48}$/;
const isProvider = (p: unknown): p is CalendarProviderName => p === 'google' || p === 'microsoft';

const b64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** PKCE (RFC 7636): verifier = base64url(HMAC-SHA256(key, state)), challenge = base64url(SHA-256(verifier)). */
export async function pkce(key: string, state: string): Promise<{ verifier: string; challenge: string }> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const verifier = b64url(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(state)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

export function createCalendarOAuthHandler(deps: CalendarOAuthDeps): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer /i, '');
    const uid = jwt ? await deps.userId(jwt) : null;
    if (!uid) return json(401, { error: 'not_authenticated' });

    let body: Record<string, unknown> | null = null;
    try {
      body = await req.json();
    } catch { /* falls through to invalid_input */ }
    const action = body?.action;

    try {
      if (action === 'providers') {
        return json(200, { providers: (['google', 'microsoft'] as const).filter((p) => deps.clients[p]) });
      }
      if (action === 'start' && typeof body?.org_id === 'string' && UUID.test(body.org_id) && isProvider(body.provider)) {
        const client = deps.clients[body.provider];
        if (!client) return json(503, { error: 'not_configured' });
        const state = await deps.begin(jwt, body.org_id, body.provider);
        const { challenge } = await pkce(deps.pkceKey, state);
        return json(200, { url: client.authorizeUrl(state, deps.redirectUri, challenge) });
      }
      if (action === 'finish' && typeof body?.state === 'string' && STATE.test(body.state)
          && typeof body.code === 'string' && body.code.length >= 1 && body.code.length <= 2048) {
        const client = deps.clients[body.state.split('.')[0] as CalendarProviderName];
        if (!client) return json(503, { error: 'not_configured' });
        let refresh: string;
        try {
          refresh = await client.exchangeCode(body.code, deps.redirectUri, (await pkce(deps.pkceKey, body.state)).verifier);
        } catch {
          return json(502, { error: 'provider_refused' });
        }
        // The state is checked (and spent) here; a tampered provider prefix fails its hash.
        return json(200, { id: await deps.finish(body.state, uid, refresh) });
      }
      if ((action === 'calendars' || action === 'disconnect') && typeof body?.connection_id === 'string' && UUID.test(body.connection_id)) {
        const c = await deps.credentials(body.connection_id, uid);
        if (!c) return json(404, { error: 'not_found' });
        const client = deps.clients[c.provider];
        if (action === 'calendars') {
          if (!client || !c.refresh_token) return json(503, { error: 'not_configured' });
          try {
            const { accessToken } = await client.refresh(c.refresh_token);
            return json(200, { calendars: await client.listCalendars(accessToken) });
          } catch (e) {
            return e instanceof ReauthError ? json(409, { error: 'reauth_required' }) : json(502, { error: 'provider_refused' });
          }
        }
        // Disconnect: stop push channels and revoke where the provider allows, then delete whatever happened.
        if (client && c.refresh_token) {
          try {
            const { accessToken } = await client.refresh(c.refresh_token);
            for (const w of c.watches) await client.unwatch(accessToken, w.channel_id, w.resource_id).catch(() => undefined);
          } catch { /* a dead token has nothing left to stop */ }
          // Google hands the same grant to every connection of one account: revoking it would cut off
          // this member's connection in another organisation too.
          if (!c.shared) await client.revoke(c.refresh_token).catch(() => undefined);
        }
        await deps.disconnect(jwt, body.connection_id);
        return json(200, { ok: true });
      }
      return json(400, { error: 'invalid_input' });
    } catch (e) {
      const code = e instanceof DbError ? Object.keys(STATUS).find((k) => e.message.includes(k)) : undefined;
      if (!code) deps.log?.('calendar-oauth failed');
      return json(code ? STATUS[code] : 500, { error: code ?? 'internal' });
    }
  };
}
