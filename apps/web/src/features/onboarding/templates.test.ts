import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('../../lib/supabase.ts', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import { LimitReachedError } from '../admin/limits.ts';
import { applyTemplate } from './templates.tsx';

beforeEach(() => rpc.mockReset());

describe('applyTemplate', () => {
  it('keeps the plan limit when the database refuses a template for it', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'plan_limit_reached', code: 'P0001', details: '2' },
    });
    const error = await applyTemplate('loc', 'barber', 'key', {
      names: ['A', 'B'],
      pool: true,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LimitReachedError);
    expect((error as LimitReachedError).limit).toBe(2);
  });

  it('still throws the plain code for other refusals', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'invalid_input', code: 'P0001' } });
    await expect(applyTemplate('loc', 'barber', 'key')).rejects.toThrow('invalid_input');
  });
});
