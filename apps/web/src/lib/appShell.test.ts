import { describe, expect, it, vi } from 'vitest';

describe('appShell', () => {
  it('is absent in the open-source build, and haptics do nothing', async () => {
    const { appShell, isEmbedded } = await import('./appShell.ts');
    const { haptic } = await import('./haptics.ts');
    expect(appShell()).toBeUndefined();
    expect(isEmbedded()).toBe(false);
    expect(() => haptic('success')).not.toThrow();
  });

  it('hands haptics to an installed shell', async () => {
    vi.resetModules();
    const tap = vi.fn();
    vi.doMock('../extensions/index.ts', () => ({
      installedExtensions: () => ({ appShell: { allowsPath: () => true, haptic: tap } }),
    }));
    const { haptic } = await import('./haptics.ts');
    haptic('thud');
    expect(tap).toHaveBeenCalledWith('thud');
    vi.doUnmock('../extensions/index.ts');
  });
});
