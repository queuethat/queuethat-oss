// Lane P3: apnsTransport signs a provider token and posts the alert the way APNs wants it.
// Run with `pnpm test:functions`.
import assert from 'node:assert/strict';
import { apnsConfigFromEnv, apnsTransport } from '../_shared/apns.ts';

async function throwawayKeyPem(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  return `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
}

Deno.test('apnsTransport posts to the device with a bearer token, topic and collapse id', async () => {
  const key = await throwawayKeyPem();
  const seen: { url: string; init: RequestInit }[] = [];
  const fake = ((url: string, init: RequestInit) => {
    seen.push({ url, init });
    return Promise.resolve(new Response(JSON.stringify({ reason: 'BadDeviceToken' }), { status: 400 }));
  }) as unknown as typeof fetch;
  const send = await apnsTransport({ key, keyId: 'KEY1', teamId: 'TEAM1', environment: 'sandbox' }, fake);
  const res = await send('ab'.repeat(32), { topic: 'com.queuethat.staff', body: '{"aps":{}}', collapseId: 'staff_joined', expiration: 1700000000 });
  assert.deepEqual(res, { status: 400, reason: 'BadDeviceToken' });
  assert.equal(seen[0]!.url, `https://api.sandbox.push.apple.com/3/device/${'ab'.repeat(32)}`);
  const headers = seen[0]!.init.headers as Record<string, string>;
  assert.match(headers.authorization!, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  assert.equal(headers['apns-topic'], 'com.queuethat.staff');
  assert.equal(headers['apns-push-type'], 'alert');
  assert.equal(headers['apns-collapse-id'], 'staff_joined');
  assert.equal(headers['apns-expiration'], '1700000000');
  assert.equal(seen[0]!.init.redirect, 'manual');
});

Deno.test('the channel is configured only when the key, key id and team id are all set', () => {
  assert.equal(apnsConfigFromEnv(() => undefined), null);
  assert.equal(apnsConfigFromEnv((n) => (n === 'APNS_KEY' ? 'k' : undefined)), null);
  const env: Record<string, string> = { APNS_KEY: 'k', APNS_KEY_ID: 'i', APNS_TEAM_ID: 't' };
  assert.deepEqual(apnsConfigFromEnv((n) => env[n]), { key: 'k', keyId: 'i', teamId: 't', environment: undefined });
});
