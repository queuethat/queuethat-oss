import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const navigate = vi.fn();
const remove = vi.fn(async () => {});
let tap: ((t: { path: string }) => void) | undefined;
let native = true;

vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ navigate }) }));
vi.mock('@qm/native', () => ({
  isNative: () => native,
  onNotificationTap: vi.fn(async (fn: (t: { path: string }) => void) => {
    tap = fn;
    return remove;
  }),
}));

const { useAlertTaps } = await import('./useAlertTaps.ts');

afterEach(() => {
  vi.clearAllMocks();
  tap = undefined;
  native = true;
});

describe('useAlertTaps', () => {
  it('opens the path a tapped alert names, and stops listening on unmount', async () => {
    const { unmount } = renderHook(() => useAlertTaps());
    await vi.waitFor(() => expect(tap).toBeDefined());
    tap!({ path: '/staff?tab=inbox' });
    expect(navigate).toHaveBeenCalledWith({ href: '/staff?tab=inbox' });
    unmount();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('does nothing in a browser', () => {
    native = false;
    renderHook(() => useAlertTaps());
    expect(tap).toBeUndefined();
  });
});
