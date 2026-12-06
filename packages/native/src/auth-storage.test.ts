import { describe, expect, it } from 'vitest';
import { nativeAuthStorage } from './auth-storage.ts';
import { isNative } from './platform.ts';

function fakePreferences() {
  const store = new Map<string, string>();
  const preferences = {
    get: async ({ key }: { key: string }) => ({ value: store.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => void store.set(key, value),
    remove: async ({ key }: { key: string }) => void store.delete(key),
  };
  return { store, load: async () => ({ plugin: preferences as never }) };
}

describe('nativeAuthStorage', () => {
  it('reads back what it stored and forgets it on sign-out', async () => {
    const { store, load } = fakePreferences();
    const storage = nativeAuthStorage(load);
    expect(await storage.getItem('qm.auth')).toBeNull();
    await storage.setItem('qm.auth', '{"access_token":"a"}');
    expect(store.get('qm.auth')).toBe('{"access_token":"a"}');
    expect(await storage.getItem('qm.auth')).toBe('{"access_token":"a"}');
    await storage.removeItem('qm.auth');
    expect(await storage.getItem('qm.auth')).toBeNull();
  });
});

describe('isNative', () => {
  it('is false in a browser and true when the iOS bridge says so', () => {
    expect(isNative()).toBe(false);
    Object.assign(globalThis, { Capacitor: { isNativePlatform: () => true } });
    expect(isNative()).toBe(true);
    delete (globalThis as { Capacitor?: unknown }).Capacitor;
  });
});
