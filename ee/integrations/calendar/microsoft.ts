// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Microsoft 365 / Outlook calendar client over Microsoft Graph (#282). Busy time comes from
// calendarView with $select limited to start, end, showAs and isCancelled, so titles, attendees and
// places are never received. Microsoft rotates the refresh token on every refresh.
import {
  call,
  CalendarError,
  ensureOk,
  tokenFailure,
  type CalendarClient,
  type Fetch,
  type OAuthApp,
} from './calendar.ts';

export const MICROSOFT_SCOPES = 'offline_access https://graph.microsoft.com/Calendars.ReadWrite';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const LOGIN = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const BUSY = new Set(['busy', 'tentative', 'oof']);
const MAX_PAGES = 20;

/** Graph wants a zone-less local time with a separate zone; we always send UTC. */
export function graphTime(iso: string): { dateTime: string; timeZone: string } {
  return { dateTime: new Date(iso).toISOString().replace('Z', ''), timeZone: 'UTC' };
}

const calendarPath = (id: string) =>
  id === 'primary' ? '/me/calendar' : `/me/calendars/${encodeURIComponent(id)}`;

export function microsoftCalendar(app: OAuthApp, fetchFn: Fetch = fetch): CalendarClient {
  const auth = (token: string) => ({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  });
  const form = (fields: Record<string, string>) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: app.clientId,
      client_secret: app.clientSecret,
      scope: MICROSOFT_SCOPES,
      ...fields,
    }).toString(),
  });

  return {
    provider: 'microsoft',

    authorizeUrl(state, redirectUri, codeChallenge) {
      const q = new URLSearchParams({
        client_id: app.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        response_mode: 'query',
        scope: MICROSOFT_SCOPES,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      });
      return `${LOGIN}/authorize?${q}`;
    },

    async exchangeCode(code, redirectUri, codeVerifier) {
      const r = await call(
        fetchFn,
        `${LOGIN}/token`,
        form({
          grant_type: 'authorization_code',
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
        }),
      );
      const refresh = r.body?.refresh_token;
      if (r.status !== 200 || typeof refresh !== 'string') throw tokenFailure(r.status, r.body);
      return refresh;
    },

    async refresh(refreshToken) {
      const r = await call(
        fetchFn,
        `${LOGIN}/token`,
        form({ grant_type: 'refresh_token', refresh_token: refreshToken }),
      );
      const access = r.body?.access_token;
      if (r.status !== 200 || typeof access !== 'string') throw tokenFailure(r.status, r.body);
      const next = r.body?.refresh_token;
      return { accessToken: access, refreshToken: typeof next === 'string' ? next : undefined };
    },

    async listCalendars(token) {
      const r = await call(
        fetchFn,
        `${GRAPH}/me/calendars?$select=id,name,isDefaultCalendar&$top=100`,
        { headers: auth(token) },
      );
      ensureOk(r.status);
      const items = (r.body?.value as Record<string, unknown>[] | undefined) ?? [];
      return items.map((c) => ({
        id: String(c.id),
        name: String(c.name ?? ''),
        primary: c.isDefaultCalendar === true,
      }));
    },

    async busy(token, calendarIds, from, to) {
      const out: [string, string][] = [];
      for (const id of calendarIds) {
        const q = new URLSearchParams({
          startDateTime: from.toISOString(),
          endDateTime: to.toISOString(),
          $select: 'start,end,showAs,isCancelled',
          $top: '250',
        });
        let url: string | null = `${GRAPH}${calendarPath(id)}/calendarView?${q}`;
        for (let page = 0; url && page < MAX_PAGES; page++) {
          const r: { status: number; body: Record<string, unknown> | null } = await call(
            fetchFn,
            url,
            {
              headers: { ...auth(token), Prefer: 'outlook.timezone="UTC"' },
            },
          );
          // a calendar that was deleted or unshared is skipped, not fatal
          if (r.status === 404) break;
          ensureOk(r.status);
          for (const e of (r.body?.value as Record<string, unknown>[] | undefined) ?? []) {
            if (e.isCancelled === true || !BUSY.has(String(e.showAs))) continue;
            const s = (e.start as { dateTime?: string } | undefined)?.dateTime;
            const t = (e.end as { dateTime?: string } | undefined)?.dateTime;
            if (s && t) out.push([`${s.replace(/Z$/, '')}Z`, `${t.replace(/Z$/, '')}Z`]);
          }
          const next = r.body?.['@odata.nextLink'];
          // follow only Graph's own links
          url = typeof next === 'string' && next.startsWith(`${GRAPH}/`) ? next : null;
        }
      }
      return out;
    },

    async upsertEvent(token, appointmentId, externalId, event) {
      const body = {
        subject: event.title,
        start: graphTime(event.starts_at),
        end: graphTime(event.ends_at),
        showAs: 'busy',
        isReminderOn: false,
      };
      if (externalId) {
        const r = await call(fetchFn, `${GRAPH}/me/events/${encodeURIComponent(externalId)}`, {
          method: 'PATCH',
          headers: auth(token),
          body: JSON.stringify(body),
        });
        if (r.status !== 404) {
          ensureOk(r.status);
          return externalId;
        }
      }
      // transactionId makes a retried create return the first event instead of a second one
      const r = await call(fetchFn, `${GRAPH}/me/events`, {
        method: 'POST',
        headers: auth(token),
        body: JSON.stringify({ ...body, transactionId: appointmentId }),
      });
      ensureOk(r.status);
      if (typeof r.body?.id !== 'string') throw new CalendarError('no_event_id', true);
      return r.body.id;
    },

    async deleteEvent(token, externalId) {
      const r = await call(fetchFn, `${GRAPH}/me/events/${encodeURIComponent(externalId)}`, {
        method: 'DELETE',
        headers: auth(token),
      });
      if (r.status === 404) return;
      ensureOk(r.status);
    },

    async watch(token, calendarId, _channelId, channelToken, address) {
      // event subscriptions may live up to 7 days; 3 leaves room for a missed renewal
      const expires = new Date(Date.now() + 3 * 86_400_000).toISOString();
      const resource =
        calendarId === 'primary'
          ? 'me/events'
          : `me/calendars/${encodeURIComponent(calendarId)}/events`;
      const r = await call(fetchFn, `${GRAPH}/subscriptions`, {
        method: 'POST',
        headers: auth(token),
        body: JSON.stringify({
          changeType: 'created,updated,deleted',
          notificationUrl: address,
          resource,
          expirationDateTime: expires,
          clientState: channelToken,
        }),
      });
      ensureOk(r.status);
      if (typeof r.body?.id !== 'string') throw new CalendarError('no_subscription_id', true);
      return {
        channelId: r.body.id,
        resourceId: null,
        expiresAt: String(r.body.expirationDateTime ?? expires),
      };
    },

    async unwatch(token, channelId) {
      const r = await call(fetchFn, `${GRAPH}/subscriptions/${encodeURIComponent(channelId)}`, {
        method: 'DELETE',
        headers: auth(token),
      });
      if (r.status === 404) return;
      ensureOk(r.status);
    },

    // Microsoft has no endpoint to revoke one refresh token; deleting it is what stops access.
    async revoke() {},
  };
}
