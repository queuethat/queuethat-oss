// Run with `pnpm test:functions` (Deno, restricted permissions: no openssl here; the signature is
// verified against openssl in packages/providers/src/wallet/pkpass.test.ts).
import assert from 'node:assert/strict';
import { testSigner, unzipStore } from '../../../packages/providers/src/wallet/testing.ts';
import { createWalletHandler, type WalletDeps } from './handler.ts';
import type { PassStatus } from './pass.ts';

const TOKEN = 'A'.repeat(43);
const OTHER = 'B'.repeat(43);
const SERIAL = '11111111-2222-3333-4444-555555555555';
const OTHER_SERIAL = '99999999-2222-3333-4444-555555555555';
const DEVICE = 'device-library-1';
const PASS_TYPE = 'pass.test.queue';
const PUSH = 'ab'.repeat(32);
const signer = await testSigner();

const STATUS: PassStatus = {
  display_ticket: 'A-12',
  status: 'waiting',
  people_ahead: 3,
  eta_state: 'ok',
  eta_low: 8,
  eta_high: 14,
  counter_label: null,
  queue_name: 'Haircuts',
  location_name: 'Main Street',
};

function make(overrides: Partial<WalletDeps> = {}) {
  const calls = { register: [] as unknown[][], unregister: [] as unknown[][], updated: [] as unknown[][] };
  const errors: unknown[][] = [];
  const logs: string[] = [];
  const deps: WalletDeps = {
    config: { passTypeId: PASS_TYPE, teamId: 'TEAM123456', webServiceUrl: 'https://f.example/functions/v1/wallet-pass', appUrl: 'https://app.example' },
    signer,
    serial: (t) => Promise.resolve(t === TOKEN ? SERIAL : null),
    status: (t) => Promise.resolve(t === TOKEN ? STATUS : null),
    register: (...a) => (calls.register.push(a), Promise.resolve(a[0] === TOKEN)),
    unregister: (...a) => (calls.unregister.push(a), Promise.resolve(a[0] === TOKEN)),
    updated: (...a) => (calls.updated.push(a), Promise.resolve([])),
    log: (l) => logs.push(l),
    error: (...a) => errors.push(a),
    ...overrides,
  };
  return { handle: createWalletHandler(deps), calls, errors, logs };
}

const url = (p: string) => `https://f.example/functions/v1/wallet-pass${p}`;
const apple = (token = TOKEN) => ({ authorization: `ApplePass ${token}` });
const issue = (token = TOKEN) => new Request(url('/issue'), { method: 'POST', body: new URLSearchParams({ token }) });

/** The pass.json and file names of a pkpass response. */
async function open(res: Response) {
  const files = unzipStore(new Uint8Array(await res.arrayBuffer()));
  return { pass: JSON.parse(new TextDecoder().decode(files['pass.json'])), names: Object.keys(files), files };
}

Deno.test('issue returns a signed pass for a form-posted token', async () => {
  const { handle } = make();
  const res = await handle(issue());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/vnd.apple.pkpass');
  const { pass, names, files } = await open(res);
  assert.equal(pass.serialNumber, SERIAL);
  assert.equal(pass.authenticationToken, TOKEN);
  assert.equal(pass.passTypeIdentifier, PASS_TYPE);
  assert.equal(pass.webServiceURL, 'https://f.example/functions/v1/wallet-pass');
  assert.equal(pass.generic.backFields[0].value, `https://app.example/v/${TOKEN}`);
  assert.equal(pass.generic.primaryFields[0].value, 'A-12');
  for (const n of ['icon.png', 'icon@3x.png', 'signature', 'manifest.json', 'de.lproj/pass.strings']) assert.ok(names.includes(n), n);
  assert.equal(files['signature']![0], 0x30, 'the signature is DER');
  assert.ok(new TextDecoder().decode(files['fr.lproj/pass.strings']).includes('"STATUS_CALLED" = "À vous";'));
});

Deno.test('issue accepts JSON too', async () => {
  const { handle } = make();
  const res = await handle(new Request(url('/issue'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) }));
  assert.equal(res.status, 200);
});

Deno.test('a malformed, unknown or missing token gets the same answer', async () => {
  const { handle } = make();
  const answers = new Set<string>();
  for (const token of ['', 'short', OTHER]) {
    const res = await handle(issue(token));
    answers.add(`${res.status} ${await res.text()}`);
  }
  assert.deepEqual([...answers], ['404 not found']);
});

Deno.test('issue refuses GET, so a token never rides in a URL', async () => {
  const { handle } = make();
  assert.equal((await handle(new Request(url(`/issue?token=${TOKEN}`)))).status, 405);
});

Deno.test('the pass shows ahead and wait while waiting, the counter once called, and voids a finished visit', async () => {
  const passFor = async (s: Partial<PassStatus>) => (await open(await make({ status: () => Promise.resolve({ ...STATUS, ...s }) }).handle(issue()))).pass;
  const waiting = await passFor({});
  assert.deepEqual(waiting.generic.auxiliaryFields.map((f: { key: string }) => f.key), ['ahead', 'wait']);
  assert.equal(waiting.generic.headerFields[0].value, 'STATUS_WAITING');
  assert.equal(waiting.generic.headerFields[0].changeMessage, 'STATUS_CHANGE');
  const called = await passFor({ status: 'called', counter_label: 'Chair 2', people_ahead: null });
  assert.deepEqual(called.generic.auxiliaryFields, [{ key: 'counter', label: 'COUNTER', value: 'Chair 2' }]);
  assert.equal(called.voided, undefined);
  const done = await passFor({ status: 'served' });
  assert.equal(done.voided, true);
  assert.equal(done.generic.headerFields[0].value, 'STATUS_DONE');
  const noEta = await passFor({ eta_state: 'hidden' });
  assert.deepEqual(noEta.generic.auxiliaryFields.map((f: { key: string }) => f.key), ['ahead']);
});

Deno.test('the pass carries no contact data', async () => {
  const { pass } = await open(await make().handle(issue()));
  assert.doesNotMatch(JSON.stringify(pass), /phone|email|guest_name|\+\d{6}/i);
});

Deno.test('one token is limited to 30 requests a minute', async () => {
  const { handle } = make({ now: () => 1_000_000 });
  for (let i = 0; i < 30; i++) assert.equal((await handle(issue())).status, 200);
  assert.equal((await handle(issue())).status, 429);
  assert.equal((await handle(issue(OTHER))).status, 404, 'other tokens have their own budget');
});

const reg = (method: string, serial = SERIAL, headers: Record<string, string> = apple(), body?: unknown) =>
  new Request(url(`/v1/devices/${DEVICE}/registrations/${PASS_TYPE}/${serial}`), {
    method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });

Deno.test('registration records the device with the token from the Authorization header', async () => {
  const { handle, calls } = make();
  assert.equal((await handle(reg('POST', SERIAL, apple(), { pushToken: PUSH }))).status, 201);
  assert.deepEqual(calls.register, [[TOKEN, DEVICE, PUSH]]);
});

Deno.test('registration is refused without the token, for another visit, or with a bad push token', async () => {
  const { handle, calls } = make();
  assert.equal((await handle(reg('POST', SERIAL, {}, { pushToken: PUSH }))).status, 401);
  assert.equal((await handle(reg('POST', OTHER_SERIAL, apple(), { pushToken: PUSH }))).status, 401);
  assert.equal((await handle(reg('POST', SERIAL, apple(OTHER), { pushToken: PUSH }))).status, 401);
  assert.equal((await handle(reg('POST', SERIAL, { authorization: `Bearer ${TOKEN}` }, { pushToken: PUSH }))).status, 401);
  assert.equal((await handle(reg('POST', SERIAL, apple(), { pushToken: '../x' }))).status, 404);
  assert.deepEqual(calls.register, []);
});

Deno.test('unregistering forgets the device and needs the token', async () => {
  const { handle, calls } = make();
  assert.equal((await handle(reg('DELETE'))).status, 200);
  assert.deepEqual(calls.unregister, [[TOKEN, DEVICE]]);
  assert.equal((await handle(reg('DELETE', SERIAL, {}))).status, 401);
});

Deno.test('a wrong pass type id is not found', async () => {
  const { handle } = make();
  const res = await handle(new Request(url(`/v1/devices/${DEVICE}/registrations/pass.other/${SERIAL}`), { method: 'POST', headers: apple(), body: '{}' }));
  assert.equal(res.status, 404);
});

Deno.test('the list call returns changed serials, 204 when none, and turns the tag into a time', async () => {
  const at = new Date('2026-12-05T10:00:00.123Z');
  const seen: (string | null)[] = [];
  const { handle } = make({
    updated: (_d, since) => (seen.push(since), Promise.resolve(since === null || since < at.toISOString() ? [{ serial: SERIAL, updated_at: at.toISOString() }] : [])),
  });
  const list = (q = '') => handle(new Request(url(`/v1/devices/${DEVICE}/registrations/${PASS_TYPE}${q}`)));
  const first = await list();
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { serialNumbers: [SERIAL], lastUpdated: String(at.getTime()) });
  assert.equal((await list(`?passesUpdatedSince=${at.getTime()}`)).status, 204);
  assert.deepEqual(seen, [null, at.toISOString()]);
  await list('?passesUpdatedSince=not-a-number');
  assert.equal(seen[2], null, 'a bad tag lists everything');
});

Deno.test('a device fetches its refreshed pass, and only with the matching token', async () => {
  const { handle } = make();
  const get = (serial: string, headers: Record<string, string> = apple()) => handle(new Request(url(`/v1/passes/${PASS_TYPE}/${serial}`), { headers }));
  const res = await get(SERIAL);
  assert.equal(res.status, 200);
  assert.equal((await open(res)).pass.serialNumber, SERIAL);
  assert.equal((await get(SERIAL, {})).status, 401);
  assert.equal((await get(SERIAL, apple(OTHER))).status, 401);
  assert.equal((await get(OTHER_SERIAL)).status, 401);
});

Deno.test('device logs are truncated and capped', async () => {
  const { handle, logs } = make();
  const res = await handle(new Request(url('/v1/log'), { method: 'POST', body: JSON.stringify({ logs: ['x'.repeat(1000), ...Array(30).fill('y')] }) }));
  assert.equal(res.status, 200);
  assert.equal(logs.length, 5);
  assert.ok(logs[0]!.length < 400);
});

Deno.test('one client address is limited across routes, even with fresh tokens', async () => {
  const { handle } = make({ now: () => 2_000_000 });
  const from = (token: string) => {
    const r = issue(token);
    r.headers.set('x-forwarded-for', '203.0.113.9, 10.0.0.1');
    return r;
  };
  for (let i = 0; i < 120; i++) assert.equal((await handle(from(String(i).padStart(43, 'C')))).status, 404);
  assert.equal((await handle(from(TOKEN))).status, 429);
  assert.equal((await handle(issue())).status, 200, 'another address is unaffected');
});

Deno.test('a busy token is not the first evicted by a flood of other keys', async () => {
  const { handle } = make({ now: () => 3_000_000 });
  for (let i = 0; i < 20; i++) await handle(issue());
  for (let i = 0; i < 5100; i++) {
    const r = new Request(url(`/v1/devices/dev-${i}-xxxxxx/registrations/${PASS_TYPE}`));
    r.headers.set('x-forwarded-for', `10.0.${i % 250}.${(i / 250) | 0}`);
    await handle(r);
    if (i % 500 === 0) await handle(issue()); // still in use: must stay recent
  }
  assert.equal((await handle(issue())).status, 429, 'its budget survived the flood');
});

Deno.test('a database failure answers 404 and never logs the token', async () => {
  const { handle, errors } = make({ serial: () => Promise.reject(new Error('boom')) });
  const res = await handle(new Request(url(`/v1/passes/${PASS_TYPE}/${SERIAL}`), { headers: apple() }));
  assert.equal(res.status, 404);
  assert.equal(errors.length, 1);
  assert.ok(!JSON.stringify(errors).includes(TOKEN));
});
