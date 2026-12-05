/** The feel of a vibration: a light tick at a threshold, or the outcome of an action. */
export type HapticKind = 'tick' | 'success' | 'warning' | 'error' | 'thud';

/**
 * Vibrates the device in the native staff app. Safari has no vibration API, so this does nothing
 * in a browser; the native shell's bridge fills it in later (iPhone redesign slice 6).
 */
export function haptic(kind: HapticKind): void {
  void kind;
}
