import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '../channel.ts';
import { apnsChannel, type ApnsRequest, type ApnsTransport } from './channel.ts';
import { apnsJwt, apnsTokenSource, importApnsKey } from './jwt.ts';

const TOKEN = 'ab'.repeat(32);

function message(over: Partial<OutboundMessage> = {}): OutboundMessage {
  return {
    outboxId: 'n1',
    orgId: 'org',
    channel: 'apns',
    category: 'transactional',
    trigger: 'staff_joined',
    to: { kind: 'apns', token: TOKEN },
    subject: 'Main Street',
    text: 'New guest in line. 3 waiting.',
    badge: 3,
    policy: { hasConsent: true, isSuppressed: false, locationTz: null },
    ...over,
  };
}

const send = (transport: ApnsTransport, msg = message()) =>
  apnsChannel({ bundleId: 'com.queuethat.staff', transport, now: () => 1_000_000 }).send(msg);

describe('apnsChannel', () => {
  it('sends a generic alert with the badge to the device, in the staff app topic', async () => {
    let seen: { token: string; req: ApnsRequest } | undefined;
    const r = await send(async (token, req) => ((seen = { token, req }), { status: 200 }));
    expect(r).toEqual({ status: 'sent', costMicros: 0 });
    expect(seen!.token).toBe(TOKEN);
    expect(seen!.req.topic).toBe('com.queuethat.staff');
    expect(seen!.req.collapseId).toBe('staff_joined');
    expect(seen!.req.expiration).toBe(1000 + 600);
    expect(JSON.parse(seen!.req.body)).toEqual({
      aps: {
        alert: { title: 'Main Street', body: 'New guest in line. 3 waiting.' },
        badge: 3,
        sound: 'default',
        'thread-id': 'staff',
      },
      url: '/staff',
    });
  });
  it('omits a badge that is not a count', async () => {
    let body = '';
    await send(
      async (_t, req) => ((body = req.body), { status: 200 }),
      message({ badge: undefined }),
    );
    expect(JSON.parse(body).aps.badge).toBeUndefined();
  });
  it('reports a dead token so the database deactivates the device', async () => {
    for (const answer of [
      { status: 410, reason: 'Unregistered' },
      { status: 400, reason: 'BadDeviceToken' },
      { status: 400, reason: 'DeviceTokenNotForTopic' },
    ]) {
      expect(await send(async () => answer)).toMatchObject({ status: 'gone' });
    }
    expect(await send(async () => ({ status: 410 }))).toMatchObject({
      status: 'gone',
      code: 'http_410',
    });
    expect(
      await send(async () => ({ status: 200 }), message({ to: { kind: 'apns', token: 'nothex' } })),
    ).toMatchObject({
      status: 'gone',
      code: 'bad_token',
    });
  });
  it('retries throttling and outages, not a refusal', async () => {
    expect(await send(async () => ({ status: 429, reason: 'TooManyRequests' }))).toMatchObject({
      status: 'failed',
      retryable: true,
    });
    expect(await send(async () => ({ status: 503 }))).toMatchObject({
      status: 'failed',
      retryable: true,
    });
    expect(await send(async () => ({ status: 403, reason: 'InvalidProviderToken' }))).toMatchObject(
      {
        status: 'failed',
        retryable: false,
        code: 'InvalidProviderToken',
      },
    );
  });
  it('does not leak the token in a transport error', async () => {
    const r = await send(async () => {
      throw new Error(`connect failed for ${TOKEN}`);
    });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(r).toMatchObject({ status: 'failed', retryable: true });
  });
  it('refuses another recipient kind and honours policy', async () => {
    const t: ApnsTransport = async () => ({ status: 200 });
    expect(await send(t, message({ to: { kind: 'address', value: 'a@b.c' } }))).toMatchObject({
      status: 'failed',
      retryable: false,
    });
    expect(
      await send(
        t,
        message({ policy: { hasConsent: false, isSuppressed: false, locationTz: null } }),
      ),
    ).toMatchObject({ status: 'suppressed' });
  });
});

async function throwawayKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
  return { pem, publicKey: pair.publicKey };
}

describe('apns provider token', () => {
  it('is an ES256 JWT with the key id, team id and issue time that verifies', async () => {
    const { pem, publicKey } = await throwawayKey();
    const jwt = await apnsJwt(await importApnsKey(pem), 'KEY123', 'TEAM456', 1234);
    const [h, p, s] = jwt.split('.') as [string, string, string];
    const dec = (x: string) => JSON.parse(atob(x.replaceAll('-', '+').replaceAll('_', '/')));
    expect(dec(h)).toEqual({ alg: 'ES256', kid: 'KEY123' });
    expect(dec(p)).toEqual({ iss: 'TEAM456', iat: 1234 });
    const sig = Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
      c.charCodeAt(0),
    );
    expect(sig.byteLength).toBe(64);
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        sig,
        new TextEncoder().encode(`${h}.${p}`),
      ),
    ).toBe(true);
  });
  it('is reused for 40 minutes and then renewed', async () => {
    const { pem } = await throwawayKey();
    let clock = 0;
    const next = apnsTokenSource(await importApnsKey(pem), 'K', 'T', () => clock);
    const first = await next();
    clock = 39 * 60_000;
    expect(await next()).toBe(first);
    clock = 41 * 60_000;
    expect(await next()).not.toBe(first);
  });
});
