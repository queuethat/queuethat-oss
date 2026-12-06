import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const keepAwake = vi.fn(async (_on: boolean) => {});
vi.mock('@qm/native', () => ({ keepAwake }));

const { useKeepAwake } = await import('./useKeepAwake.ts');

afterEach(() => vi.clearAllMocks());

describe('useKeepAwake', () => {
  it('keeps the screen on while mounted and lets it sleep after', () => {
    const { unmount } = renderHook(() => useKeepAwake(true));
    expect(keepAwake).toHaveBeenCalledWith(true);
    unmount();
    expect(keepAwake).toHaveBeenLastCalledWith(false);
  });

  it('does nothing when off', () => {
    renderHook(() => useKeepAwake(false)).unmount();
    expect(keepAwake).not.toHaveBeenCalled();
  });
});
