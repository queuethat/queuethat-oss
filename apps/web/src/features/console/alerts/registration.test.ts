import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(async () => ({ error: null as unknown })) }));
vi.mock('../../../lib/supabase.ts', () => ({ supabase: { rpc: m.rpc } }));

import {
  KEY,
  isRegisteredHere,
  unregisterBeforeLeaving,
  unregisterThisDevice,
} from './registration.ts';

const record = () =>
  localStorage.setItem(
    KEY,
    JSON.stringify({ platform: 'web', key: 'https://fcm.googleapis.com/x' }),
  );

beforeEach(() => {
  localStorage.clear();
  m.rpc.mockReset();
  m.rpc.mockResolvedValue({ error: null });
});

describe('unregisterThisDevice', () => {
  it('does nothing when this device never registered', async () => {
    await unregisterThisDevice();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('tells the server and forgets the record', async () => {
    record();
    await unregisterThisDevice();
    expect(m.rpc).toHaveBeenCalledWith('unregister_staff_device', {
      p_platform: 'web',
      p_key: 'https://fcm.googleapis.com/x',
    });
    expect(isRegisteredHere()).toBe(false);
  });
});

describe('unregisterBeforeLeaving', () => {
  it('never throws, and keeps the record when the server is unreachable so the next sign-in retries', async () => {
    record();
    m.rpc.mockResolvedValue({ error: new Error('offline') });
    await expect(unregisterBeforeLeaving()).resolves.toBeUndefined();
    expect(isRegisteredHere()).toBe(true);
  });
});
