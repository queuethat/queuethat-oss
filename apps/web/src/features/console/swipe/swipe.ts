import { useEffect, useState } from 'react';
import type { VisitAction } from '../api.ts';

/** Travel, in px, before a touch picks a direction; vertical wins means the page scrolls. */
export const LOCK_DISTANCE = 10;
/** Width of each button revealed by a short left swipe (More, No-show). */
export const PANEL_WIDTH = 84;
/** How long a still finger rests on a row before its actions menu opens. */
export const HOLD_MS = 500;
/** Share of the row a right swipe must cross to move the guest forward. */
const FORWARD_SHARE = 0.4;
/** Share of the row a left swipe must cross to mark a no-show. */
const NO_SHOW_SHARE = 0.6;

/** The order a right swipe looks for the guest's next step in `allowed_actions`. */
const FORWARD_ORDER = ['call', 'start', 'complete', 'check_in'] as const;
export type ForwardAction = (typeof FORWARD_ORDER)[number];

/** The action a right swipe takes: the first allowed of call, start, complete, check in. */
export function forwardAction(actions: readonly VisitAction[]): ForwardAction | null {
  return FORWARD_ORDER.find((a) => actions.includes(a)) ?? null;
}

/** What a row allows a swipe to do; the database's `allowed_actions` decide each. */
export interface SwipeCaps {
  forward: boolean;
  noShow: boolean;
  /** The row has a menu, so the left panel shows More. */
  more: boolean;
}

/** Which way a drag goes once it has travelled LOCK_DISTANCE; null until then. */
export function lockOf(dx: number, dy: number): 'x' | 'y' | null {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < LOCK_DISTANCE) return null;
  return Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
}

/** Width of the buttons a short left swipe reveals: where an open row rests. */
export function panelWidth(caps: SwipeCaps): number {
  return ((caps.more ? 1 : 0) + (caps.noShow ? 1 : 0)) * PANEL_WIDTH;
}

/** Where the row sits under the finger: `start` is its resting offset (0, or open at minus the panel). */
export function offsetOf(start: number, dx: number, caps: SwipeCaps): number {
  const x = start + dx;
  if (x > 0) return caps.forward ? x : 0;
  return caps.noShow || caps.more ? x : 0;
}

/** The action a release at `x` would take, if any; also where the vibration tick fires. */
export function zoneOf(x: number, width: number, caps: SwipeCaps): 'forward' | 'no_show' | null {
  if (x > 0 && caps.forward && x >= width * FORWARD_SHARE) return 'forward';
  if (x < 0 && caps.noShow && -x >= width * NO_SHOW_SHARE) return 'no_show';
  return null;
}

/** What letting go at `x` does: act, rest open on the buttons, or spring back. */
export function releaseOf(
  x: number,
  width: number,
  caps: SwipeCaps,
): 'forward' | 'no_show' | 'open' | 'close' {
  const zone = zoneOf(x, width, caps);
  if (zone) return zone;
  const panel = panelWidth(caps);
  return x < 0 && panel > 0 && -x >= Math.min(PANEL_WIDTH, panel) ? 'open' : 'close';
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
