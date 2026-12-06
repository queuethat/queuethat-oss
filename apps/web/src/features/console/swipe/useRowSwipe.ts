import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { haptic } from '../../../lib/haptics.ts';
import {
  HOLD_MS,
  LOCK_DISTANCE,
  lockOf,
  offsetOf,
  panelWidth,
  releaseOf,
  zoneOf,
  type SwipeCaps,
} from './swipe.ts';

/** Closes the row resting open, so only one row shows its buttons at a time. */
let closeOpenRow: (() => void) | null = null;

interface Options {
  /** Swipes move the row (touch only); off while reordering, offline or when the pref is off. */
  swipe: boolean;
  /** Press and hold opens the menu; off while reordering. */
  hold: boolean;
  caps: SwipeCaps;
  onForward: () => void;
  onNoShow: () => void;
  onHold: () => void;
}

interface Gesture {
  id: number;
  x: number;
  y: number;
  start: number;
  width: number;
  lock: 'x' | 'y' | null;
  zone: ReturnType<typeof zoneOf>;
}

/**
 * A guest row's touch gestures (iPhone redesign slice 2). The row follows the finger: right moves
 * the guest forward, a short left rests open on More and No-show, a long left marks a no-show.
 * A still 500 ms press opens the actions menu. Every gesture is a shortcut to a control that is
 * also on screen, so none is the only way to act.
 */
export function useRowSwipe({ swipe, hold, caps, onForward, onNoShow, onHold }: Options) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gesture = useRef<Gesture | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set after a hold or a closing tap, so the click that follows the finger lifting does nothing.
  const swallowClick = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const open = offset < 0 && !dragging;

  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stopTimer, []);

  // An open row closes on a tap elsewhere or a scroll, and when another row opens.
  useEffect(() => {
    if (!open) return;
    const close = () => setOffset(0);
    closeOpenRow?.();
    closeOpenRow = close;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', close, true);
    return () => {
      if (closeOpenRow === close) closeOpenRow = null;
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' || gesture.current) return;
    swallowClick.current = false;
    gesture.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      start: offset,
      width: e.currentTarget.getBoundingClientRect().width || 1,
      lock: null,
      zone: null,
    };
    if (hold && offset === 0) {
      timer.current = setTimeout(() => {
        timer.current = null;
        if (gesture.current?.lock) return;
        gesture.current = null;
        haptic('thud');
        onHold();
        // After opening: the menu opens by a click that must get through.
        swallowClick.current = true;
      }, HOLD_MS);
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (Math.hypot(dx, dy) > LOCK_DISTANCE) stopTimer();
    if (!g.lock) {
      g.lock = lockOf(dx, dy);
      if (g.lock === 'x' && swipe) {
        setDragging(true);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // A synthetic pointer has nothing to capture.
        }
      }
    }
    if (g.lock !== 'x' || !swipe) return;
    const x = offsetOf(g.start, dx, caps);
    const zone = zoneOf(x, g.width, caps);
    if (zone !== g.zone) {
      g.zone = zone;
      if (zone) haptic('tick');
    }
    setOffset(x);
  };

  const finish = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gesture.current;
    stopTimer();
    if (!g || e.pointerId !== g.id) return;
    gesture.current = null;
    setDragging(false);
    const dx = e.clientX - g.x;
    const lock = g.lock ?? lockOf(dx, e.clientY - g.y);
    if (cancelled || !swipe || lock !== 'x') {
      // A tap on a row resting open closes it instead of acting.
      if (g.start !== 0 && !lock) {
        swallowClick.current = true;
        setOffset(0);
      } else if (cancelled) setOffset(g.start);
      return;
    }
    const x = offsetOf(g.start, dx, caps);
    const result = releaseOf(x, g.width, caps);
    if (result === 'open') return setOffset(-panelWidth(caps));
    setOffset(0);
    if (result === 'forward') {
      haptic('success');
      onForward();
    } else if (result === 'no_show') {
      haptic('warning');
      onNoShow();
    }
  };

  return {
    ref: root,
    offset,
    dragging,
    open,
    close: () => setOffset(0),
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => finish(e, false),
      onPointerCancel: (e: ReactPointerEvent<HTMLDivElement>) => finish(e, true),
      onClickCapture: (e: React.MouseEvent) => {
        if (!swallowClick.current) return;
        swallowClick.current = false;
        e.preventDefault();
        e.stopPropagation();
      },
      onContextMenu: (e: React.MouseEvent) => {
        if (!hold) return;
        e.preventDefault();
        stopTimer();
        gesture.current = null;
        swallowClick.current = false;
        onHold();
      },
    },
  };
}
