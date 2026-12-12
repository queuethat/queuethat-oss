// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Run with `pnpm test:functions`.
import assert from 'node:assert/strict';
import { CalendarError, ReauthError, type CalendarClient } from '../../../integrations/index.ts';
import { createCalendarSyncHandler, type CalendarSyncDeps, type EventWork, type SyncWork } from './handler.ts';

const NOW = new Date('2026-12-14T12:00:00Z');
const post = (auth = 'Bearer s3cret') => new Request('https://x.test/calendar-sync', { method: 'POST', headers: { Authorization: auth } });

function client(over: Partial<CalendarClient> = {}): CalendarClient & { calls: string[] } {
  const calls: string[] = [];
  const c: CalendarClient = {
    provider: 'google',
    authorizeUrl: () => '',
    exchangeCode: async () => 'r',
    refresh: async (r) => { calls.push(`refresh:${r}`); return { accessToken: 'acc' }; },
    listCalendars: async () => [],
    busy: async (_t, ids) => { calls.push(`busy:${ids.join(',')}`); return [['2026-12-21T14:50:00Z', '2026-12-21T15:20:00Z']]; },
    upsertEvent: async (_t, appt, ext, ev) => { calls.push(`upsert:${appt}:${ext}:${ev.title}`); return 'ev-1'; },
    deleteEvent: async (_t, ext) => { calls.push(`delete:${ext}`); },
    watch: async (_t, cal, ch) => { calls.push(`watch:${cal}:${ch}`); return { channelId: ch, resourceId: 'res', expiresAt: '2026-12-21T12:00:00Z' }; },
    unwatch: async (_t, ch) => { calls.push(`unwatch:${ch}`); },
    revoke: async () => {},
    ...over,
  };
  return Object.assign(c, { calls });
}

const sync = (over: Partial<SyncWork> = {}): SyncWork => ({ id: 'conn-1', lease: 'lease-s', provider: 'google', busy_calendar_ids: ['primary'], refresh_token: 'rt', watches: [], ...over });
const event = (over: Partial<EventWork> = {}): EventWork => ({
  id: 'row-1', lease: 'lease-e', connection_id: 'conn-1', provider: 'google', refresh_token: 'rt', appointment_id: 'appt-1', external_id: null,
  event: { title: 'Ann · Checkup', starts_at: '2026-12-21T15:00:00Z', ends_at: '2026-12-21T15:30:00Z' }, ...over,
});

function setup(c: CalendarClient, work: { syncs: SyncWork[]; events: EventWork[] }, over: Partial<CalendarSyncDeps> = {}) {
  const reports: unknown[] = [];
  const watches: unknown[] = [];
  const leases: string[] = [];
  let given = false;
  const deps: CalendarSyncDeps = {
    secret: 's3cret',
    clients: { google: c },
    pushUrl: 'https://push.test/functions/v1/calendar-push',
    claim: async () => { if (given) return { syncs: [], events: [] }; given = true; return work; },
    reportSync: async (id, lease, r) => { leases.push(lease); reports.push(['sync', id, r]); },
    reportEvent: async (id, lease, r) => { leases.push(lease); reports.push(['event', id, r]); },
    saveWatch: async (...a) => { watches.push(a); },
    newId: () => 'chan-new',
    newToken: () => 't'.repeat(64),
    now: () => NOW,
    ...over,
  };
  return { handler: createCalendarSyncHandler(deps), reports, watches, leases };
}

Deno.test('a wrong dispatch secret gets 401 and claims nothing', async () => {
  let claimed = false;
  const { handler } = setup(client(), { syncs: [], events: [] }, { claim: async () => { claimed = true; return { syncs: [], events: [] }; } });
  assert.equal((await handler(post('Bearer nope'))).status, 401);
  assert.equal(claimed, false);
});

Deno.test('AC1: a sync reads busy time, opens a push channel and reports the ranges', async () => {
  const c = client();
  const { handler, reports, watches } = setup(c, { syncs: [sync()], events: [] });
  assert.deepEqual(await (await handler(post())).json(), { syncs: 1, events: 0 });
  assert.deepEqual(c.calls, ['refresh:rt', 'busy:primary', 'watch:primary:chan-new']);
  assert.deepEqual(watches, [['conn-1', 'primary', 'chan-new', 'res', 't'.repeat(64), '2026-12-21T12:00:00Z']]);
  assert.deepEqual(reports, [['sync', 'conn-1', { status: 'ok', busy: [['2026-12-21T14:50:00Z', '2026-12-21T15:20:00Z']], refresh_token: undefined }]]);
});

Deno.test('a channel expiring within a day is replaced and the old one stopped; a fresh one is left alone', async () => {
  const c = client();
  const { handler } = setup(c, { syncs: [sync({ busy_calendar_ids: ['primary', 'work'], watches: [
    { calendar_id: 'primary', channel_id: 'old', resource_id: 'r', expires_at: '2026-12-15T00:00:00Z' },
    { calendar_id: 'work', channel_id: 'fresh', resource_id: 'r', expires_at: '2026-12-20T00:00:00Z' },
  ] })], events: [] });
  await handler(post());
  assert.deepEqual(c.calls.filter((x) => /watch/.test(x)), ['watch:primary:chan-new', 'unwatch:old']);
});

Deno.test('without a push address no channel is opened', async () => {
  const c = client();
  const { handler } = setup(c, { syncs: [sync()], events: [] }, { pushUrl: null });
  await handler(post());
  assert.deepEqual(c.calls, ['refresh:rt', 'busy:primary']);
});

Deno.test('AC5: invalid_grant reports reauth; a provider outage reports an error code only', async () => {
  const dead = setup(client({ refresh: async () => { throw new ReauthError('invalid_grant'); } }), { syncs: [sync()], events: [] });
  await dead.handler(post());
  assert.deepEqual(dead.reports, [['sync', 'conn-1', { status: 'reauth', error: 'invalid_grant', refresh_token: undefined }]]);
  const down = setup(client({ busy: async () => { throw new CalendarError('http_503', true); } }), { syncs: [sync()], events: [] });
  await down.handler(post());
  assert.deepEqual(down.reports, [['sync', 'conn-1', { status: 'error', error: 'http_503', refresh_token: undefined }]]);
});

Deno.test('a rotated refresh token is reported with the sync', async () => {
  const { handler, reports } = setup(client({ refresh: async () => ({ accessToken: 'a', refreshToken: 'rt-2' }) }), { syncs: [sync()], events: [] }, { pushUrl: null });
  await handler(post());
  assert.equal((reports[0] as [string, string, { refresh_token?: string }])[2].refresh_token, 'rt-2');
});

Deno.test('AC2: a live booking is written, a cancelled one deleted, one never written needs no call', async () => {
  const c = client();
  const { handler, reports } = setup(c, { syncs: [], events: [
    event(), event({ id: 'row-2', external_id: 'ev-9', event: null }), event({ id: 'row-3', event: null }),
  ] });
  await handler(post());
  assert.deepEqual(c.calls, ['refresh:rt', 'upsert:appt-1:null:Ann · Checkup', 'delete:ev-9']);
  assert.deepEqual(reports, [
    ['event', 'row-1', { status: 'ok', external_id: 'ev-1' }],
    ['event', 'row-2', { status: 'ok', external_id: null }],
    ['event', 'row-3', { status: 'ok', external_id: null }],
  ]);
});

Deno.test('a refused write is not retried; an outage is', async () => {
  const { handler, reports } = setup(client({ upsertEvent: async () => { throw new CalendarError('http_403', false); } }), { syncs: [], events: [event()] });
  await handler(post());
  assert.deepEqual(reports, [['event', 'row-1', { status: 'failed', error: 'http_403', retryable: false }]]);
  const out = setup(client({ upsertEvent: async () => { throw new Error('boom: guest data'); } }), { syncs: [], events: [event()] });
  await out.handler(post());
  assert.deepEqual(out.reports, [['event', 'row-1', { status: 'failed', error: 'unknown', retryable: true }]]);
});

Deno.test('a provider without an app configured is reported, not called', async () => {
  const { handler, reports } = setup(client(), { syncs: [sync({ provider: 'microsoft' })], events: [] });
  await handler(post());
  assert.deepEqual(reports, [['sync', 'conn-1', { status: 'error', error: 'provider_not_configured' }]]);
});

Deno.test('every report echoes the lease it was claimed under', async () => {
  const { handler, leases } = setup(client(), { syncs: [sync()], events: [event()] }, { pushUrl: null });
  await handler(post());
  assert.deepEqual(leases, ['lease-s', 'lease-e']);
});
