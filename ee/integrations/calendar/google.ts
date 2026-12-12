// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Google Calendar client (#282). Scopes are the narrowest that do the job: the calendar list (names
// to choose from), free/busy (start and end only, never titles) and events on calendars the member
// owns (write-back and push channels).
import {
  call,
  CalendarError,
  ensureOk,
  tokenFailure,
  windows,
  type CalendarClient,
  type Fetch,
  type OAuthApp,
} from './calendar.ts';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.freebusy',
  'https://www.googleapis.com/auth/calendar.events.owned',
].join(' ');

const API = 'https://www.googleapis.com/calendar/v3';
const TOKEN = 'https://oauth2.googleapis.com/token';

/** The event id for a booking: Google accepts client ids in base32hex (0-9, a-v), which hex is. */
export function googleEventId(appointmentId: string): string {
  return `qt${appointmentId.replace(/-/g, '').toLowerCase()}`;
}

export function googleCalendar(app: OAuthApp, fetchFn: Fetch = fetch): CalendarClient {
  const auth = (token: string) => ({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  });
  const form = (fields: Record<string, string>) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });

  return {
    provider: 'google',

    authorizeUrl(state, redirectUri, codeChallenge) {
      const q = new URLSearchParams({
        client_id: app.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: GOOGLE_SCOPES,
        access_type: 'offline',
        // a refresh token comes back only on consent, so ask every time
        prompt: 'consent',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
    },

    async exchangeCode(code, redirectUri, codeVerifier) {
      const r = await call(
        fetchFn,
        TOKEN,
        form({
          grant_type: 'authorization_code',
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
          client_id: app.clientId,
          client_secret: app.clientSecret,
        }),
      );
      const refresh = r.body?.refresh_token;
      if (r.status !== 200 || typeof refresh !== 'string') throw tokenFailure(r.status, r.body);
      return refresh;
    },

    async refresh(refreshToken) {
      const r = await call(
        fetchFn,
        TOKEN,
        form({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: app.clientId,
          client_secret: app.clientSecret,
        }),
      );
      const access = r.body?.access_token;
      if (r.status !== 200 || typeof access !== 'string') throw tokenFailure(r.status, r.body);
      return { accessToken: access };
    },

    async listCalendars(token) {
      const r = await call(
        fetchFn,
        `${API}/users/me/calendarList?minAccessRole=freeBusyReader&maxResults=100`,
        { headers: auth(token) },
      );
      ensureOk(r.status);
      const items = (r.body?.items as Record<string, unknown>[] | undefined) ?? [];
      return items.map((c) => ({
        id: String(c.id),
        name: String(c.summaryOverride ?? c.summary ?? ''),
        primary: c.primary === true,
      }));
    },

    async busy(token, calendarIds, from, to) {
      const out: [string, string][] = [];
      // Google answers free/busy for a bounded range; 30-day windows stay well inside it.
      for (const [a, b] of windows(from, to, 30)) {
        const r = await call(fetchFn, `${API}/freeBusy`, {
          method: 'POST',
          headers: auth(token),
          body: JSON.stringify({
            timeMin: a.toISOString(),
            timeMax: b.toISOString(),
            items: calendarIds.map((id) => ({ id })),
          }),
        });
        ensureOk(r.status);
        const cals = (r.body?.calendars ?? {}) as Record<
          string,
          { busy?: { start: string; end: string }[]; errors?: { reason: string }[] }
        >;
        for (const cal of Object.values(cals)) {
          // a calendar that was deleted or unshared is skipped, not fatal
          if (cal.errors?.length && !cal.errors.every((e) => e.reason === 'notFound'))
            throw new CalendarError('freebusy_error', true);
          for (const x of cal.busy ?? []) out.push([x.start, x.end]);
        }
      }
      return out;
    },

    async upsertEvent(token, appointmentId, _externalId, event) {
      const id = googleEventId(appointmentId);
      const body = JSON.stringify({
        summary: event.title,
        start: { dateTime: event.starts_at },
        end: { dateTime: event.ends_at },
        status: 'confirmed',
        transparency: 'opaque',
        extendedProperties: { private: { queuethat: '1' } },
      });
      // Update first (also brings back an event cancelled earlier), create when Google has none.
      const put = await call(fetchFn, `${API}/calendars/primary/events/${id}`, {
        method: 'PUT',
        headers: auth(token),
        body,
      });
      if (put.status === 404) {
        const post = await call(fetchFn, `${API}/calendars/primary/events`, {
          method: 'POST',
          headers: auth(token),
          body: JSON.stringify({ ...JSON.parse(body), id }),
        });
        ensureOk(post.status);
        return id;
      }
      ensureOk(put.status);
      return id;
    },

    async deleteEvent(token, externalId) {
      const r = await call(
        fetchFn,
        `${API}/calendars/primary/events/${encodeURIComponent(externalId)}`,
        { method: 'DELETE', headers: auth(token) },
      );
      if (r.status === 404 || r.status === 410) return;
      ensureOk(r.status);
    },

    async watch(token, calendarId, channelId, channelToken, address) {
      const r = await call(
        fetchFn,
        `${API}/calendars/${encodeURIComponent(calendarId)}/events/watch`,
        {
          method: 'POST',
          headers: auth(token),
          body: JSON.stringify({
            id: channelId,
            type: 'web_hook',
            address,
            token: channelToken,
            params: { ttl: '604800' },
          }),
        },
      );
      ensureOk(r.status);
      const ms = Number(r.body?.expiration);
      return {
        channelId,
        resourceId: typeof r.body?.resourceId === 'string' ? r.body.resourceId : null,
        expiresAt: new Date(Number.isFinite(ms) ? ms : Date.now() + 86_400_000).toISOString(),
      };
    },

    async unwatch(token, channelId, resourceId) {
      const r = await call(fetchFn, `${API}/channels/stop`, {
        method: 'POST',
        headers: auth(token),
        body: JSON.stringify({ id: channelId, resourceId }),
      });
      if (r.status === 404) return;
      ensureOk(r.status);
    },

    async revoke(refreshToken) {
      await call(
        fetchFn,
        'https://oauth2.googleapis.com/revoke',
        form({ token: refreshToken }),
      ).catch(() => undefined);
    },
  };
}
