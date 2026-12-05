import { useEffect, useState } from 'react';

/** How far a finger must travel sideways, in px, before a swipe counts. */
export const SWIPE_DISTANCE = 80;

export type SwipeDirection = 'left' | 'right';

/**
 * Reads a finished touch as a swipe: mostly sideways and at least SWIPE_DISTANCE long, so a
 * scroll or a tap never triggers an action. Right is Call, left is No-show (U1, #207).
 */
export function swipeOf(dx: number, dy: number): SwipeDirection | null {
  if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 2) return null;
  return dx > 0 ? 'right' : 'left';
}

const KEY = 'qm.console.swipe';

/** Whether swipe shortcuts are on; on by default and kept per device. */
export function useSwipeEnabled(): [boolean, (on: boolean) => void] {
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
