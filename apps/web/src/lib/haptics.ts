import { appShell } from './appShell.ts';

/** The feel of a vibration: a light tick at a threshold, or the outcome of an action. */
export type HapticKind = 'tick' | 'success' | 'warning' | 'error' | 'thud';

/** Feels a tap through the host app when there is one. Safari has no vibration API: a browser does nothing. */
export function haptic(kind: HapticKind): void {
  appShell()?.haptic?.(kind);
}
