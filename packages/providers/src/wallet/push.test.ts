import { describe, expect, it } from 'vitest';
import { sendWalletPush } from './push.ts';

const token = 'ab'.repeat(32);
const answer = (status: number, reason?: string) => async () => ({ status, reason });

describe('sendWalletPush', () => {
  it('passes the token and topic to the transport and reports success', async () => {
    let seen: string[] = [];
    const r = await sendWalletPush(
      async (t, topic) => ((seen = [t, topic]), { status: 200 }),
      token,
      'pass.test',
    );
    expect(r).toEqual({ ok: true });
    expect(seen).toEqual([token, 'pass.test']);
  });
  it('treats 410 and bad tokens as gone, without retry', async () => {
    expect(await sendWalletPush(answer(410), token, 't')).toMatchObject({
      gone: true,
      retryable: false,
    });
    expect(await sendWalletPush(answer(400, 'BadDeviceToken'), token, 't')).toMatchObject({
      gone: true,
    });
  });
  it('retries 429 and 5xx only', async () => {
    expect(await sendWalletPush(answer(429), token, 't')).toMatchObject({
      gone: false,
      retryable: true,
    });
    expect(await sendWalletPush(answer(503), token, 't')).toMatchObject({ retryable: true });
    expect(await sendWalletPush(answer(403, 'BadCertificate'), token, 't')).toMatchObject({
      retryable: false,
      code: 'BadCertificate',
    });
  });
  it('never sends a malformed token', async () => {
    let called = false;
    const r = await sendWalletPush(async () => ((called = true), { status: 200 }), '../x', 't');
    expect(called).toBe(false);
    expect(r).toMatchObject({ ok: false, gone: true });
  });
});
