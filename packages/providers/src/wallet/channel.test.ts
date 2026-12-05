import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '../channel.ts';
import { walletChannel } from './channel.ts';
import type { WalletPushTransport } from './push.ts';

const TOKEN = 'ab'.repeat(32);

function message(over: Partial<OutboundMessage> = {}): OutboundMessage {
  return {
    outboxId: 'n1',
    orgId: 'org',
    channel: 'wallet',
    category: 'transactional',
    trigger: 'called',
    to: { kind: 'wallet', push_token: TOKEN },
    text: 'unused',
    policy: { hasConsent: true, isSuppressed: false, locationTz: null },
    ...over,
  };
}

const send = (transport: WalletPushTransport, msg = message()) =>
  walletChannel({ passTypeId: 'pass.test', transport }).send(msg);

describe('walletChannel', () => {
  it('pushes to the registration with the pass type as topic', async () => {
    const seen: string[] = [];
    const r = await send(async (t, topic) => (seen.push(t, topic), { status: 200 }));
    expect(r).toEqual({ status: 'sent', costMicros: 0 });
    expect(seen).toEqual([TOKEN, 'pass.test']);
  });
  it('reports a gone registration so the database deletes it', async () => {
    expect(await send(async () => ({ status: 410 }))).toMatchObject({
      status: 'gone',
      code: 'http_410',
    });
  });
  it('retries throttling and outages, not a refusal', async () => {
    expect(await send(async () => ({ status: 503 }))).toMatchObject({
      status: 'failed',
      retryable: true,
    });
    expect(await send(async () => ({ status: 403, reason: 'BadCertificate' }))).toMatchObject({
      status: 'failed',
      retryable: false,
      code: 'BadCertificate',
    });
  });
  it('does not leak the token in a transport error', async () => {
    const r = await send(async () => {
      throw new Error(`connect failed for ${TOKEN}`);
    });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(r).toMatchObject({ status: 'failed', retryable: true });
  });
  it('refuses another recipient kind and honours policy', async () => {
    const t: WalletPushTransport = async () => ({ status: 200 });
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
