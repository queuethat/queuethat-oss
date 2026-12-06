import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const haptic = vi.fn(async () => {});
const rpc = vi.fn();
vi.mock('@qm/native', () => ({ haptic }));
vi.mock('../../lib/supabase.ts', () => ({ supabase: { rpc } }));

const { useCallNext } = await import('./api.ts');

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

afterEach(() => vi.clearAllMocks());

describe('Call next', () => {
  it('taps lightly when a guest was called', async () => {
    rpc.mockResolvedValue({ data: { id: 'v1' }, error: null });
    const { result } = renderHook(() => useCallNext(), { wrapper });
    await act(() => result.current.mutateAsync({ queueId: 'q', counterId: null }));
    expect(haptic).toHaveBeenCalledWith('light');
  });

  it('stays still when nobody was waiting', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const { result } = renderHook(() => useCallNext(), { wrapper });
    await act(() => result.current.mutateAsync({ queueId: 'q', counterId: null }));
    expect(haptic).not.toHaveBeenCalled();
  });
});
