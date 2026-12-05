import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  rpc: vi.fn(async (_name: string, _args?: unknown) => ({ error: null as unknown, data: null })),
}));
vi.mock('../../lib/supabase.ts', () => ({ supabase: { rpc: m.rpc } }));

import { KEY } from '../console/alerts/registration.ts';
import { lockOperator } from './api.ts';
import { getOperatorToken, setOperator } from './session.ts';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  m.rpc.mockClear();
});

describe('lockOperator', () => {
  it("drops the tablet's alert registration, ends the session and forgets the token", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ platform: 'web', key: 'https://fcm.googleapis.com/x' }),
    );
    setOperator({
      token: 'tok',
      userId: 'u',
      displayName: 'Sam',
      role: 'staff',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await lockOperator();
    const names = m.rpc.mock.calls.map((c) => c[0]);
    expect(names).toEqual(['unregister_staff_device', 'end_operator_session']);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(getOperatorToken()).toBeNull();
  });
});
