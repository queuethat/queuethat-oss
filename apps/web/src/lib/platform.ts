/**
 * True inside the native iOS shell (Capacitor). The shell injects `Capacitor` before the bundle
 * runs; in a browser or an installed PWA it is absent. Once `@qm/native` ships this file can
 * re-export its `isNative()` instead.
 */
export function isNative(): boolean {
  const capacitor = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return capacitor?.isNativePlatform?.() === true;
}
