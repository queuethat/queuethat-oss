// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Adapter tests against recorded-shape fixtures (from the Google Calendar v3 and Microsoft Graph v1.0
// references). Each fake answers calls in order and records what was sent.
import { describe, expect, it } from 'vitest';
import { CalendarError, ReauthError, windows, type Fetch } from './calendar.ts';
import { googleCalendar, googleEventId, GOOGLE_SCOPES } from './google.ts';
import { graphTime, microsoftCalendar } from './microsoft.ts';

interface Sent {
  method: string;
  url: string;
  body: string;
  headers: Record<string, string>;
}

function fake(...replies: { status: number; body?: unknown }[]) {
  const sent: Sent[] = [];
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    sent.push({
      method: init.method ?? 'GET',
      url,
      body: String(init.body ?? ''),
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    const r = replies.shift() ?? { status: 500 };
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  }) as unknown as Fetch;
  return { sent, fetchFn };
}

const app = { clientId: 'cid', clientSecret: 'csecret' };
const APPT = '0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
const ev = {
  title: 'Ann · Checkup',
  starts_at: '2026-12-21T15:00:00Z',
  ends_at: '2026-12-21T15:30:00Z',
};

describe('google', () => {
  it('asks for offline access with consent and the three narrow scopes only', () => {
    const url = new URL(
      googleCalendar(app).authorizeUrl(
        'google.abc',
        'https://app.test/admin/account/calendar',
        'chal',
      ),
    );
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('state')).toBe('google.abc');
    expect(url.searchParams.get('code_challenge')).toBe('chal');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toBe(GOOGLE_SCOPES);
    expect(GOOGLE_SCOPES).not.toMatch(/auth\/calendar(\s|$)/); // never the full calendar scope
  });

  it('exchanges a code for the refresh token', async () => {
    const f = fake({ status: 200, body: { access_token: 'a', refresh_token: 'r1' } });
    expect(
      await googleCalendar(app, f.fetchFn).exchangeCode('code', 'https://app.test/cb', 'verifier'),
    ).toBe('r1');
    expect(new URLSearchParams(f.sent[0].body).get('grant_type')).toBe('authorization_code');
    expect(new URLSearchParams(f.sent[0].body).get('code_verifier')).toBe('verifier');
  });

  it('AC5: invalid_grant on refresh is a ReauthError; a 503 is retryable', async () => {
    const bad = fake({ status: 400, body: { error: 'invalid_grant' } });
    await expect(googleCalendar(app, bad.fetchFn).refresh('r')).rejects.toBeInstanceOf(ReauthError);
    const down = fake({ status: 503, body: {} });
    await expect(googleCalendar(app, down.fetchFn).refresh('r')).rejects.toMatchObject({
      code: 'token_503',
      retryable: true,
    });
  });

  it('AC1/AC3: busy time is read from free/busy (start and end only), in 30-day windows, skipping a vanished calendar', async () => {
    const f = fake(
      {
        status: 200,
        body: {
          calendars: {
            primary: { busy: [{ start: '2026-12-21T14:50:00Z', end: '2026-12-21T15:20:00Z' }] },
            gone: { errors: [{ reason: 'notFound' }] },
          },
        },
      },
      { status: 200, body: { calendars: { primary: { busy: [] } } } },
    );
    const busy = await googleCalendar(app, f.fetchFn).busy(
      'acc',
      ['primary', 'gone'],
      new Date('2026-12-12T00:00:00Z'),
      new Date('2027-02-01T00:00:00Z'),
    );
    expect(busy).toEqual([['2026-12-21T14:50:00Z', '2026-12-21T15:20:00Z']]);
    expect(f.sent).toHaveLength(2);
    expect(f.sent[0].url).toBe('https://www.googleapis.com/calendar/v3/freeBusy');
    expect(JSON.parse(f.sent[0].body).items).toEqual([{ id: 'primary' }, { id: 'gone' }]);
  });

  it('AC2: a booking is written with a deterministic id, created when missing', async () => {
    const f = fake({ status: 404, body: {} }, { status: 200, body: { id: googleEventId(APPT) } });
    expect(await googleCalendar(app, f.fetchFn).upsertEvent('acc', APPT, null, ev)).toBe(
      'qt0b9a1c2d3e4f4a5b8c6d7e8f9a0b1c2d',
    );
    expect(f.sent.map((s) => s.method)).toEqual(['PUT', 'POST']);
    const body = JSON.parse(f.sent[1].body);
    // AC3: only the title and times (and our marker) are written
    expect(Object.keys(body).sort()).toEqual([
      'end',
      'extendedProperties',
      'id',
      'start',
      'status',
      'summary',
      'transparency',
    ]);
    expect(body.summary).toBe('Ann · Checkup');
  });

  it('AC2: a moved booking updates the same event; a cancelled one is deleted, and a gone one is fine', async () => {
    const f = fake({ status: 200, body: {} }, { status: 204 }, { status: 410, body: {} });
    const g = googleCalendar(app, f.fetchFn);
    await g.upsertEvent('acc', APPT, googleEventId(APPT), ev);
    await g.deleteEvent('acc', googleEventId(APPT));
    await g.deleteEvent('acc', googleEventId(APPT));
    expect(f.sent.map((s) => s.method)).toEqual(['PUT', 'DELETE', 'DELETE']);
  });

  it('watches a calendar with our token and reads the channel expiry', async () => {
    const f = fake({
      status: 200,
      body: { id: 'ch1', resourceId: 'res1', expiration: '1767225600000' },
    });
    const w = await googleCalendar(app, f.fetchFn).watch(
      'acc',
      'primary',
      'ch1',
      't'.repeat(40),
      'https://push.test/calendar-push',
    );
    expect(w).toEqual({
      channelId: 'ch1',
      resourceId: 'res1',
      expiresAt: '2026-01-01T00:00:00.000Z',
    });
    expect(JSON.parse(f.sent[0].body)).toMatchObject({
      id: 'ch1',
      type: 'web_hook',
      token: 't'.repeat(40),
    });
  });

  it('a 4xx other than 429 is not retried', async () => {
    const f = fake({ status: 403, body: {} });
    await expect(googleCalendar(app, f.fetchFn).listCalendars('acc')).rejects.toMatchObject({
      code: 'http_403',
      retryable: false,
    });
  });
});

describe('microsoft', () => {
  it('asks for offline access and calendar read/write only', () => {
    const url = new URL(
      microsoftCalendar(app).authorizeUrl('microsoft.abc', 'https://app.test/cb', 'chal'),
    );
    expect(url.searchParams.get('code_challenge')).toBe('chal');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toBe(
      'offline_access https://graph.microsoft.com/Calendars.ReadWrite',
    );
  });

  it('keeps the rotated refresh token', async () => {
    const f = fake({ status: 200, body: { access_token: 'a', refresh_token: 'r2' } });
    expect(await microsoftCalendar(app, f.fetchFn).refresh('r1')).toEqual({
      accessToken: 'a',
      refreshToken: 'r2',
    });
  });

  it('AC5: invalid_grant on refresh is a ReauthError', async () => {
    const f = fake({ status: 400, body: { error: 'invalid_grant' } });
    await expect(microsoftCalendar(app, f.fetchFn).refresh('r')).rejects.toBeInstanceOf(
      ReauthError,
    );
  });

  it('AC1/AC3: busy time selects start, end and showAs only, follows Graph pages and skips free or cancelled events', async () => {
    const f = fake(
      {
        status: 200,
        body: {
          value: [
            {
              start: { dateTime: '2026-12-21T15:00:00.0000000' },
              end: { dateTime: '2026-12-21T16:00:00.0000000' },
              showAs: 'busy',
              isCancelled: false,
            },
            {
              start: { dateTime: '2026-12-21T17:00:00.0000000' },
              end: { dateTime: '2026-12-21T18:00:00.0000000' },
              showAs: 'free',
              isCancelled: false,
            },
          ],
          '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendar/calendarView?$skip=2',
        },
      },
      {
        status: 200,
        body: {
          value: [
            {
              start: { dateTime: '2026-12-22T09:00:00' },
              end: { dateTime: '2026-12-22T09:30:00' },
              showAs: 'tentative',
              isCancelled: true,
            },
          ],
          '@odata.nextLink': 'https://evil.test/next',
        },
      },
    );
    const busy = await microsoftCalendar(app, f.fetchFn).busy(
      'acc',
      ['primary'],
      new Date('2026-12-12T00:00:00Z'),
      new Date('2027-02-01T00:00:00Z'),
    );
    expect(busy).toEqual([['2026-12-21T15:00:00.0000000Z', '2026-12-21T16:00:00.0000000Z']]);
    expect(f.sent).toHaveLength(2); // the foreign nextLink is not followed
    expect(decodeURIComponent(f.sent[0].url)).toContain('$select=start,end,showAs,isCancelled');
    expect(f.sent[0].headers.Prefer).toBe('outlook.timezone="UTC"');
  });

  it('AC2: creates with a transactionId, updates by id, recreates an event deleted in Outlook', async () => {
    const f = fake(
      { status: 201, body: { id: 'AAMk1' } },
      { status: 200, body: {} },
      { status: 404, body: {} },
      { status: 201, body: { id: 'AAMk2' } },
    );
    const m = microsoftCalendar(app, f.fetchFn);
    expect(await m.upsertEvent('acc', APPT, null, ev)).toBe('AAMk1');
    expect(JSON.parse(f.sent[0].body)).toEqual({
      subject: 'Ann · Checkup',
      start: graphTime(ev.starts_at),
      end: graphTime(ev.ends_at),
      showAs: 'busy',
      isReminderOn: false,
      transactionId: APPT,
    });
    expect(await m.upsertEvent('acc', APPT, 'AAMk1', ev)).toBe('AAMk1');
    expect(await m.upsertEvent('acc', APPT, 'AAMk1', ev)).toBe('AAMk2');
    expect(f.sent.map((s) => s.method)).toEqual(['POST', 'PATCH', 'PATCH', 'POST']);
  });

  it('subscribes with our clientState and returns the subscription as the channel', async () => {
    const sub = { status: 201, body: { id: 'sub1', expirationDateTime: '2026-12-15T00:00:00Z' } };
    const f = fake(sub, sub);
    const w = await microsoftCalendar(app, f.fetchFn).watch(
      'acc',
      'primary',
      'ignored',
      's'.repeat(40),
      'https://push.test/calendar-push',
    );
    expect(w).toEqual({ channelId: 'sub1', resourceId: null, expiresAt: '2026-12-15T00:00:00Z' });
    expect(JSON.parse(f.sent[0].body)).toMatchObject({
      resource: 'me/events',
      clientState: 's'.repeat(40),
    });
    await microsoftCalendar(app, f.fetchFn).watch(
      'acc',
      'AA/b+c==',
      'x',
      's'.repeat(40),
      'https://push.test/p',
    );
    expect(JSON.parse(f.sent[1].body).resource).toBe('me/calendars/AA%2Fb%2Bc%3D%3D/events');
  });

  it('a network failure is a retryable CalendarError', async () => {
    const fetchFn = (async () => {
      throw new TypeError('down');
    }) as unknown as Fetch;
    await expect(microsoftCalendar(app, fetchFn).deleteEvent('acc', 'x')).rejects.toEqual(
      new CalendarError('network', true),
    );
  });
});

it('splits a range into windows', () => {
  const w = windows(new Date('2026-01-01T00:00:00Z'), new Date('2026-03-01T00:00:00Z'), 30);
  expect(w.map(([a, b]) => [a.toISOString().slice(0, 10), b.toISOString().slice(0, 10)])).toEqual([
    ['2026-01-01', '2026-01-31'],
    ['2026-01-31', '2026-03-01'],
  ]);
});
