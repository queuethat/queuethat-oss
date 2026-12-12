// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Run with `pnpm test:functions`.
import assert from 'node:assert/strict';
import { ReauthError, type CalendarClient } from '../../../integrations/index.ts';
import { createCalendarOAuthHandler, DbError, pkce, type CalendarOAuthDeps } from './handler.ts';

const ORG = '11111111-1111-4111-8111-111111111111';
const CONN = '22222222-2222-4222-8222-222222222222';
const STATE = `google.${'a'.repeat(48)}`;
const post = (body: unknown, auth = 'Bearer jwt-ada') =>
  new Request('https://x.test/calendar-oauth', { method: 'POST', headers: { Authorization: auth }, body: JSON.stringify(body) });

function client(over: Partial<CalendarClient> = {}): CalendarClient & { calls: string[] } {
  const calls: string[] = [];
  return Object.assign({
    provider: 'google' as const,
    authorizeUrl: (state: string, redirect: string, challenge: string) => `https://accounts.google.test/auth?state=${state}&redirect_uri=${redirect}&code_challenge=${challenge}`,
    exchangeCode: async (code: string, _r: string, verifier: string) => { calls.push(`exchange:${code}:${verifier}`); if (code !== 'good') throw new Error('x'); return 'rt-new'; },
    refresh: async () => { calls.push('refresh'); return { accessToken: 'acc' }; },
    listCalendars: async () => [{ id: 'primary', name: 'Ada', primary: true }],
    busy: async () => [],
    upsertEvent: async () => 'x',
    deleteEvent: async () => {},
    watch: async () => ({ channelId: 'c', resourceId: null, expiresAt: '' }),
    unwatch: async (_t: string, ch: string) => { calls.push(`unwatch:${ch}`); },
    revoke: async (rt: string) => { calls.push(`revoke:${rt}`); },
    ...over,
  }, { calls });
}

function setup(c = client(), over: Partial<CalendarOAuthDeps> = {}) {
  const finished: unknown[] = [];
  const disconnected: string[] = [];
  const deps: CalendarOAuthDeps = {
    clients: { google: c },
    redirectUri: 'https://app.test/admin/account/calendar',
    pkceKey: 'k',
    userId: async (jwt) => (jwt === 'jwt-ada' ? 'ada' : jwt === 'jwt-ben' ? 'ben' : null),
    begin: async (jwt, org, provider) => { if (jwt !== 'jwt-ada') throw new DbError('not_found'); return `${provider}.${'a'.repeat(48)}`; },
    finish: async (state, uid, rt) => { if (uid !== 'ada') throw new DbError('not_found'); finished.push([state, uid, rt]); return CONN; },
    credentials: async (id, uid) => (uid === 'ada' && id === CONN ? { provider: 'google', refresh_token: 'rt-old', shared: false, watches: [{ channel_id: 'ch1', resource_id: 'r' }] } : null),
    disconnect: async (_jwt, id) => { disconnected.push(id); },
    ...over,
  };
  return { handler: createCalendarOAuthHandler(deps), finished, disconnected, c };
}

Deno.test('no JWT or an unknown one gets 401', async () => {
  const { handler } = setup();
  assert.equal((await handler(post({ action: 'providers' }, ''))).status, 401);
  assert.equal((await handler(post({ action: 'providers' }, 'Bearer nope'))).status, 401);
});

Deno.test('lists only the providers this deployment configured', async () => {
  const { handler } = setup();
  assert.deepEqual(await (await handler(post({ action: 'providers' }))).json(), { providers: ['google'] });
});

Deno.test('start sends the member to the provider with the one-time state', async () => {
  const { handler } = setup();
  const res = await handler(post({ action: 'start', org_id: ORG, provider: 'google' }));
  assert.equal(res.status, 200);
  const url = new URL((await res.json()).url);
  assert.equal(url.searchParams.get('state'), STATE);
  assert.equal(url.searchParams.get('code_challenge'), (await pkce('k', STATE)).challenge);
  assert.equal((await handler(post({ action: 'start', org_id: ORG, provider: 'microsoft' }))).status, 503);
  assert.equal((await handler(post({ action: 'start', org_id: 'x', provider: 'google' }))).status, 400);
});

Deno.test('cross-tenant: the database refusing the member answers its own status', async () => {
  const { handler } = setup();
  assert.equal((await handler(post({ action: 'start', org_id: ORG, provider: 'google' }, 'Bearer jwt-ben'))).status, 404);
});

Deno.test('finish trades the code and stores the token for the member who started it', async () => {
  const { handler, finished, c } = setup();
  const text = await (await handler(post({ action: 'finish', state: STATE, code: 'good' }))).text();
  assert.deepEqual(JSON.parse(text), { id: CONN });
  assert.deepEqual(finished, [[STATE, 'ada', 'rt-new']]);
  // PKCE: the verifier sent with the code is the one whose challenge went out with the state
  assert.deepEqual(c.calls, [`exchange:good:${(await pkce('k', STATE)).verifier}`]);
  // the refresh token never comes back to the browser
  assert.equal(text.includes('rt-new'), false);
});

Deno.test('finish: a provider refusal stores nothing; someone else\'s state is not found; a bad state is invalid', async () => {
  const a = setup();
  assert.equal((await a.handler(post({ action: 'finish', state: STATE, code: 'bad' }))).status, 502);
  assert.deepEqual(a.finished, []);
  assert.equal((await a.handler(post({ action: 'finish', state: STATE, code: 'good' }, 'Bearer jwt-ben'))).status, 404);
  assert.equal((await a.handler(post({ action: 'finish', state: 'evil.1234', code: 'good' }))).status, 400);
});

Deno.test('calendars lists names for the member\'s own connection only', async () => {
  const { handler } = setup();
  assert.deepEqual(await (await handler(post({ action: 'calendars', connection_id: CONN }))).json(), { calendars: [{ id: 'primary', name: 'Ada', primary: true }] });
  assert.equal((await handler(post({ action: 'calendars', connection_id: CONN }, 'Bearer jwt-ben'))).status, 404);
  const dead = setup(client({ refresh: async () => { throw new ReauthError('invalid_grant'); } }));
  assert.equal((await dead.handler(post({ action: 'calendars', connection_id: CONN }))).status, 409);
});

Deno.test('AC4: disconnect stops channels, revokes, then deletes; even with a dead token', async () => {
  const { handler, disconnected, c } = setup();
  assert.equal((await handler(post({ action: 'disconnect', connection_id: CONN }))).status, 200);
  assert.deepEqual(c.calls, ['refresh', 'unwatch:ch1', 'revoke:rt-old']);
  assert.deepEqual(disconnected, [CONN]);
  const dead = setup(client({ refresh: async () => { throw new ReauthError('invalid_grant'); } }));
  assert.equal((await dead.handler(post({ action: 'disconnect', connection_id: CONN }))).status, 200);
  assert.deepEqual(dead.disconnected, [CONN]);
});

Deno.test('cross-tenant: disconnecting someone else\'s connection is not found and deletes nothing', async () => {
  const { handler, disconnected } = setup();
  assert.equal((await handler(post({ action: 'disconnect', connection_id: CONN }, 'Bearer jwt-ben'))).status, 404);
  assert.deepEqual(disconnected, []);
});

Deno.test('PKCE verifier follows RFC 7636: 43 base64url characters, S256 challenge, differs per state and key', async () => {
  const a = await pkce('k', STATE);
  assert.match(a.verifier, /^[A-Za-z0-9_-]{43}$/);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(a.verifier)));
  assert.equal(a.challenge, btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  assert.notEqual((await pkce('k', `google.${'b'.repeat(48)}`)).verifier, a.verifier);
  assert.notEqual((await pkce('other', STATE)).verifier, a.verifier);
});

Deno.test('disconnect leaves a grant shared with another of the member\'s connections unrevoked', async () => {
  const { handler, disconnected, c } = setup(client(), {
    credentials: async () => ({ provider: 'google', refresh_token: 'rt-old', shared: true, watches: [] }),
  });
  assert.equal((await handler(post({ action: 'disconnect', connection_id: CONN }))).status, 200);
  assert.equal(c.calls.includes('revoke:rt-old'), false);
  assert.deepEqual(disconnected, [CONN]);
});
