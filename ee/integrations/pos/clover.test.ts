// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { describe, expect, it } from 'vitest';
import type { IntegrationJob } from '../integration.ts';
import { cloverAdapter, cloverAuthorizeUrl, cloverExchangeCode } from './clover.ts';
import * as fx from './fixtures/clover.ts';

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

/** A fake Clover: answers each call with the next queued fixture and records what was sent. */
function fakeClover(...replies: { status: number; body: unknown }[]) {
  const calls: Call[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({
      method: init.method ?? 'GET',
      url,
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    const r = replies.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

const job = (over: Partial<IntegrationJob> = {}): IntegrationJob => ({
  id: '11111111-2222-3333-4444-555555555555',
  org_id: 'org-a',
  channel: 'pos',
  provider: 'clover',
  config: {
    application_id: 'APPID1',
    merchant_id: 'MERCH12345678',
    expires_at: '2099-01-01T00:00:00Z',
  },
  secrets: { access_token: 'tok-a', refresh_token: 'ref-a', application_secret: 'sec-a' },
  attempts: 0,
  visit: {
    id: 'v1',
    ticket: 'A012',
    queue: 'Haircuts',
    joined_at: null,
    serving_at: null,
    finished_at: '2026-12-12T15:04:00Z',
  },
  contact: { channel: 'phone', value: '+14155550123', name: 'Gina' },
  ...over,
});
const path = (c: Call) => `${c.method} ${new URL(c.url).pathname}`;

describe('Clover adapter', () => {
  it('AC1: a new guest is created with the visit note', async () => {
    const cl = fakeClover(fx.searchEmpty, fx.created);
    const r = await cloverAdapter({ fetch: cl.fetchFn, now: () => Date.UTC(2026, 11, 12) }).sync(
      job(),
    );
    expect(r).toEqual({ status: 'delivered', refreshed: undefined });
    expect(cl.calls.map(path)).toEqual([
      'GET /v3/merchants/MERCH12345678/customers',
      'POST /v3/merchants/MERCH12345678/customers',
    ]);
    expect(new URL(cl.calls[0]!.url).searchParams.get('filter')).toBe('phoneNumber=+14155550123');
    expect(cl.calls[1]!.body).toMatchObject({
      firstName: 'Gina',
      phoneNumbers: [{ phoneNumber: '+14155550123' }],
    });
    expect(String((cl.calls[1]!.body?.metadata as { note: string }).note)).toContain(
      'Haircuts (A012) 2026-12-12',
    );
    expect(cl.calls[1]!.headers.Authorization).toBe('Bearer tok-a');
  });

  it('AC1: an existing customer gets the line appended, not a duplicate', async () => {
    const cl = fakeClover(fx.searchHit, fx.updated);
    expect((await cloverAdapter({ fetch: cl.fetchFn }).sync(job())).status).toBe('delivered');
    expect(cl.calls.map(path)[1]).toBe('POST /v3/merchants/MERCH12345678/customers/CUST1');
    expect((cl.calls[1]!.body?.metadata as { note: string }).note).toMatch(
      /^Prefers mornings\nServed from Haircuts/,
    );
  });

  it('AC3: a retry after a lost response does not repeat the note', async () => {
    const withNote = {
      status: 200,
      body: {
        elements: [
          {
            id: 'CUST1',
            metadata: { note: 'Served from Haircuts (A012) 2026-12-12 [qt:11111111]' },
          },
        ],
      },
    };
    const cl = fakeClover(withNote);
    expect((await cloverAdapter({ fetch: cl.fetchFn }).sync(job())).status).toBe('delivered');
    expect(cl.calls).toHaveLength(1);
  });

  it('looks up an email contact by address', async () => {
    const cl = fakeClover(fx.searchEmpty, fx.created);
    await cloverAdapter({ fetch: cl.fetchFn }).sync(
      job({ contact: { channel: 'email', value: 'g@example.com', name: null } }),
    );
    expect(new URL(cl.calls[0]!.url).searchParams.get('filter')).toBe('emailAddress=g@example.com');
    expect(cl.calls[1]!.body).toMatchObject({
      emailAddresses: [{ emailAddress: 'g@example.com' }],
    });
    expect(cl.calls[1]!.body).not.toHaveProperty('firstName');
  });

  it('AC4: refreshes a token about to expire and returns the new pair for storage', async () => {
    const cl = fakeClover(fx.tokenOk, fx.searchEmpty, fx.created);
    const r = await cloverAdapter({
      fetch: cl.fetchFn,
      now: () => Date.parse('2099-01-01T00:00:00Z') - 1000,
    }).sync(job());
    expect(r).toMatchObject({
      status: 'delivered',
      refreshed: { secrets: { access_token: 'new-access', refresh_token: 'new-refresh' } },
    });
    expect(cl.calls[0]!.url).toBe('https://api.clover.com/oauth/v2/refresh');
    expect(cl.calls[0]!.body).toEqual({ client_id: 'APPID1', refresh_token: 'ref-a' });
    expect(cl.calls[1]!.headers.Authorization).toBe('Bearer new-access');
  });

  it('AC4: a refused refresh retries later', async () => {
    const cl = fakeClover(fx.unauthorized);
    const r = await cloverAdapter({
      fetch: cl.fetchFn,
      now: () => Date.parse('2099-01-01T00:00:00Z') - 1000,
    }).sync(job());
    expect(r).toMatchObject({ status: 'failed', error: 'refresh_failed', retryable: true });
  });

  it('uses the sandbox host when configured', async () => {
    const cl = fakeClover(fx.searchEmpty, fx.created);
    await cloverAdapter({ fetch: cl.fetchFn }).sync(
      job({
        config: { application_id: 'x', merchant_id: 'MERCH12345678', environment: 'sandbox' },
      }),
    );
    expect(new URL(cl.calls[0]!.url).host).toBe('apisandbox.dev.clover.com');
  });

  it('refuses a missing token or a merchant id that could alter the request path', async () => {
    const none = fakeClover();
    expect(await cloverAdapter({ fetch: none.fetchFn }).sync(job({ secrets: {} }))).toMatchObject({
      error: 'not_connected',
      retryable: false,
    });
    const bad = await cloverAdapter({ fetch: none.fetchFn }).sync(
      job({ config: { merchant_id: '../x?y', expires_at: '2099-01-01T00:00:00Z' } }),
    );
    expect(bad).toMatchObject({ error: 'not_connected' });
    expect(none.calls).toHaveLength(0);
  });

  it('AC5: reports a short code, never the response body; auth errors do not retry', async () => {
    const auth = await cloverAdapter({ fetch: fakeClover(fx.unauthorized).fetchFn }).sync(job());
    expect(auth).toMatchObject({ status: 'failed', error: 'unauthorized', retryable: false });
    expect(JSON.stringify(auth)).not.toContain('secret detail');
    const down = await cloverAdapter({ fetch: fakeClover({ status: 503, body: {} }).fetchFn }).sync(
      job(),
    );
    expect(down).toMatchObject({ status: 'failed', error: 'http_503', retryable: true });
  });

  it('AC5: drops formula prefixes, bidi and control characters from a guest-typed name', async () => {
    const cl = fakeClover(fx.searchEmpty, fx.created);
    await cloverAdapter({ fetch: cl.fetchFn }).sync(
      job({
        contact: {
          channel: 'phone',
          value: '+14155550123',
          name: '=HYPERLINK("http://x")‮Gi\nna\u0000',
        },
      }),
    );
    expect(cl.calls[1]!.body?.firstName).toBe('HYPERLINK("http://x") Gi na');
  });

  it('a network error after a refresh still returns the new tokens (refresh tokens are single use)', async () => {
    let n = 0;
    const fetchFn = (async () => {
      if (n++ === 0) return new Response(JSON.stringify(fx.tokenOk.body), { status: 200 });
      throw new Error('socket hang up');
    }) as unknown as typeof fetch;
    const r = await cloverAdapter({
      fetch: fetchFn,
      now: () => Date.parse('2099-01-01T00:00:00Z') - 1000,
    }).sync(job());
    expect(r).toMatchObject({
      status: 'failed',
      error: 'network',
      retryable: true,
      refreshed: { secrets: { refresh_token: 'new-refresh' } },
    });
  });

  it('refuses contact values that could change the Clover filter', async () => {
    const cl = fakeClover();
    for (const contact of [
      { channel: 'email' as const, value: 'a@b.com,phoneNumber=1', name: null },
      { channel: 'email' as const, value: 'a%@b.com', name: null },
      { channel: 'phone' as const, value: '4155550123', name: null },
    ]) {
      expect(await cloverAdapter({ fetch: cl.fetchFn }).sync(job({ contact }))).toMatchObject({
        status: 'failed',
        error: 'invalid_contact',
        retryable: false,
      });
    }
    expect(cl.calls).toHaveLength(0);
  });

  it('OAuth: the authorize URL carries the state; the exchange keeps the merchant id', async () => {
    const url = new URL(cloverAuthorizeUrl({ application_id: 'APPID1' }, 'st4te'));
    expect(url.origin + url.pathname).toBe('https://www.clover.com/oauth/v2/authorize');
    expect(url.searchParams.get('state')).toBe('st4te');
    const cl = fakeClover(fx.tokenOk);
    const t = await cloverExchangeCode(
      { application_id: 'APPID1' },
      { application_secret: 's' },
      'code1',
      'MERCH12345678',
      { fetch: cl.fetchFn },
    );
    expect(t?.secrets.refresh_token).toBe('new-refresh');
    expect(t?.config).toMatchObject({ merchant_id: 'MERCH12345678' });
    expect(cl.calls[0]!.body).toEqual({ client_id: 'APPID1', client_secret: 's', code: 'code1' });
    expect(
      await cloverExchangeCode({}, {}, 'bad', 'MERCH12345678', {
        fetch: fakeClover(fx.unauthorized).fetchFn,
      }),
    ).toBeNull();
    expect(
      await cloverExchangeCode({}, {}, 'c', '../x', { fetch: fakeClover(fx.tokenOk).fetchFn }),
    ).toBeNull();
    expect(
      await cloverExchangeCode({}, {}, 'c', undefined, { fetch: fakeClover(fx.tokenOk).fetchFn }),
    ).toBeNull();
  });
});
