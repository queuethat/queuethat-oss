// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Run with `pnpm test:functions`.
import assert from 'node:assert/strict';
import { createCalendarPushHandler } from './handler.ts';

function setup(accept = true) {
  const pushed: [string, string][] = [];
  const handler = createCalendarPushHandler({ push: async (c, t) => { pushed.push([c, t]); return accept; } });
  return { handler, pushed };
}
const req = (init: RequestInit & { query?: string } = {}) =>
  new Request(`https://x.test/calendar-push${init.query ?? ''}`, { method: 'POST', ...init });

Deno.test('Microsoft handshake: the validation token comes back as plain text, nothing is pushed', async () => {
  const { handler, pushed } = setup();
  const res = await handler(req({ query: '?validationToken=abc%3Cscript%3E' }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/plain');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await res.text(), 'abc<script>');
  assert.deepEqual(pushed, []);
});

Deno.test('AC1: a Google change notification is checked against its channel token', async () => {
  const { handler, pushed } = setup();
  const res = await handler(req({ headers: { 'X-Goog-Channel-ID': 'chan-1', 'X-Goog-Channel-Token': 'tok', 'X-Goog-Resource-State': 'exists' } }));
  assert.equal(res.status, 200);
  assert.deepEqual(pushed, [['chan-1', 'tok']]);
});

Deno.test('the Google sync handshake and a channel without a token push nothing', async () => {
  const { handler, pushed } = setup();
  await handler(req({ headers: { 'X-Goog-Channel-ID': 'chan-1', 'X-Goog-Channel-Token': 'tok', 'X-Goog-Resource-State': 'sync' } }));
  await handler(req({ headers: { 'X-Goog-Channel-ID': 'chan-1' } }));
  assert.deepEqual(pushed, []);
});

Deno.test('AC1: Graph notifications push each subscription once with its clientState', async () => {
  const { handler, pushed } = setup();
  const body = JSON.stringify({ value: [
    { subscriptionId: 'sub-1', clientState: 's1' }, { subscriptionId: 'sub-1', clientState: 's1' },
    { subscriptionId: 'sub-2' }, { subscriptionId: 'sub-3', clientState: 's3' },
  ] });
  const res = await handler(req({ body }));
  assert.equal(res.status, 202);
  assert.deepEqual(pushed, [['sub-1', 's1'], ['sub-3', 's3']]);
});

Deno.test('a wrong token, junk or an oversized body all get the same answer', async () => {
  const { handler } = setup(false);
  assert.equal((await handler(req({ body: JSON.stringify({ value: [{ subscriptionId: 'x', clientState: 'bad' }] }) }))).status, 202);
  assert.equal((await handler(req({ body: 'not json' }))).status, 202);
  assert.equal((await handler(req({ body: 'x'.repeat(70_000) }))).status, 202);
  assert.equal((await handler(new Request('https://x.test/calendar-push'))).status, 405);
});

Deno.test('at most 10 distinct subscriptions are checked per request', async () => {
  const { handler, pushed } = setup();
  const value = Array.from({ length: 80 }, (_, i) => ({ subscriptionId: `s${i}`, clientState: 'c' }));
  await handler(req({ body: JSON.stringify({ value }) }));
  assert.equal(pushed.length, 10);
});

Deno.test('an oversized streamed body is dropped without being read whole, declared or not', async () => {
  const { handler, pushed } = setup();
  let pulled = 0;
  const chunk = new TextEncoder().encode('x'.repeat(16 * 1024));
  const body = new ReadableStream<Uint8Array>({
    pull(c) { pulled++; if (pulled > 100) c.close(); else c.enqueue(chunk); },
  });
  assert.equal((await handler(req({ body }))).status, 202);
  assert.ok(pulled <= 6, `read ${pulled} chunks`);
  const declared = new Request('https://x.test/calendar-push', { method: 'POST', body: 'x', headers: { 'Content-Length': '999999' } });
  assert.equal((await handler(declared)).status, 202);
  assert.deepEqual(pushed, []);
});
