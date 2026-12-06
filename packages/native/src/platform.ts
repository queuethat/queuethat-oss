interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
}

/** True inside the iOS app. Reads the bridge the native shell injects, so the web bundle loads no plugin code. */
export function isNative(): boolean {
  const bridge = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
  return bridge?.isNativePlatform?.() === true;
}
