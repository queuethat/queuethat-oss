/** The async storage shape supabase-js accepts for `auth.storage`. */
export interface AuthStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

type Preferences = typeof import('@capacitor/preferences').Preferences;

// Boxed: a promise that resolves to a plugin proxy calls the proxy's `then`, which iOS rejects.
const load = (): Promise<{ plugin: Preferences }> =>
  import('@capacitor/preferences').then((module) => ({ plugin: module.Preferences }));

/**
 * Keeps the session in UserDefaults through the Preferences plugin: iOS may clear a web view's
 * localStorage under storage pressure, which would sign staff out at random.
 */
export function nativeAuthStorage(
  preferences: () => Promise<{ plugin: Preferences }> = load,
): AuthStorage {
  return {
    async getItem(key) {
      const { value } = await (await preferences()).plugin.get({ key });
      return value;
    },
    async setItem(key, value) {
      await (await preferences()).plugin.set({ key, value });
    },
    async removeItem(key) {
      await (await preferences()).plugin.remove({ key });
    },
  };
}
