import { useEffect, useState } from 'react';
import { appShell } from './appShell.ts';

/** The feel of a vibration: a light tick at a threshold, or the outcome of an action. */
export type HapticKind = 'tick' | 'success' | 'warning' | 'error' | 'thud';

const KEY = 'qm.console.haptics';

/** True when a host app has registered a handler (`AppShell.haptic`); a browser has none. */
export function hasHaptics(): boolean {
  return appShell()?.haptic !== undefined;
}

/**
 * Feels a tap through the registered handler. Fire and forget: it never throws, and is cheap to
 * call many times a second. Does nothing with no handler, or when this device turned it off.
 */
export function haptic(kind: HapticKind): void {
  if (localStorage.getItem(KEY) === 'off') return;
  try {
    appShell()?.haptic?.(kind);
  } catch {
    // A failing handler must never break the action that triggered it.
  }
}

/** Whether vibration is on; on by default and kept per device. */
export function useHapticsEnabled(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => localStorage.getItem(KEY) !== 'off');
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key === KEY) setOn(e.newValue !== 'off');
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  return [
    on,
    (next) => {
      localStorage.setItem(KEY, next ? 'on' : 'off');
      setOn(next);
    },
  ];
}
