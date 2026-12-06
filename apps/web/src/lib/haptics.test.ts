import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function withHandler(tap?: (kind: string) => void) {
  vi.resetModules();
  vi.doMock('../extensions/index.ts', () => ({
    installedExtensions: () => ({
      appShell: tap ? { allowsPath: () => true, haptic: tap } : undefined,
    }),
  }));
  return import('./haptics.ts');
}

describe('haptics registry', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.doUnmock('../extensions/index.ts'));

  it('does nothing without a handler, and says there is none', async () => {
    const { haptic, hasHaptics } = await withHandler();
    expect(hasHaptics()).toBe(false);
    expect(() => haptic('tick')).not.toThrow();
  });

  it('passes the kind to a registered handler', async () => {
    const tap = vi.fn();
    const { haptic, hasHaptics } = await withHandler(tap);
    expect(hasHaptics()).toBe(true);
    haptic('success');
    expect(tap).toHaveBeenCalledWith('success');
  });

  it('stays quiet when this device turned vibration off', async () => {
    const tap = vi.fn();
    const { haptic } = await withHandler(tap);
    localStorage.setItem('qm.console.haptics', 'off');
    haptic('tick');
    expect(tap).not.toHaveBeenCalled();
  });

  it('swallows a handler that throws', async () => {
    const { haptic } = await withHandler(() => {
      throw new Error('boom');
    });
    expect(() => haptic('error')).not.toThrow();
  });
});
