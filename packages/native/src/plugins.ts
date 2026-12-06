import { isNative } from './platform.ts';

type Push = typeof import('@capacitor/push-notifications').PushNotifications;
type Haptics = typeof import('@capacitor/haptics').Haptics;
type KeepAwake = typeof import('@capacitor-community/keep-awake').KeepAwake;
type Badge = typeof import('@capawesome/capacitor-badge').Badge;

export interface Plugins {
  push: () => Promise<{ plugin: Push }>;
  haptics: () => Promise<{ plugin: Haptics }>;
  keepAwake: () => Promise<{ plugin: KeepAwake }>;
  badge: () => Promise<{ plugin: Badge }>;
}

// Boxed: a promise that resolves to a plugin proxy calls the proxy's `then`, which iOS rejects.
const native: Plugins = {
  push: () =>
    import('@capacitor/push-notifications').then((m) => ({ plugin: m.PushNotifications })),
  haptics: () => import('@capacitor/haptics').then((m) => ({ plugin: m.Haptics })),
  keepAwake: () => import('@capacitor-community/keep-awake').then((m) => ({ plugin: m.KeepAwake })),
  badge: () => import('@capawesome/capacitor-badge').then((m) => ({ plugin: m.Badge })),
};

let override: Plugins | null = null;

/** Swaps in fake plugins for a test; `null` restores the real ones. */
export function usePluginsForTest(plugins: Plugins | null): void {
  override = plugins;
}

/** The plugins inside the iOS app, or null in a browser, where every bridge call is a no-op. */
export function plugins(): Plugins | null {
  return override ?? (isNative() ? native : null);
}
