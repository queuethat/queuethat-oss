import { useSyncExternalStore } from 'react';

/** Tailwind's `sm` breakpoint: anything narrower is a phone layout. */
const PHONE = '(max-width: 639px)';

const subscribe = (notify: () => void) => {
  const mq = window.matchMedia?.(PHONE);
  mq?.addEventListener('change', notify);
  return () => mq?.removeEventListener('change', notify);
};

/** True at phone width; follows rotation and resize. False where matchMedia is unavailable. */
export function useIsPhone(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.(PHONE).matches ?? false,
    () => false,
  );
}

/** Tailwind's `lg` breakpoint: a landscape tablet or wider, where the console keeps a guest pane open. */
const WIDE = '(min-width: 1024px)';

const subscribeWide = (notify: () => void) => {
  const mq = window.matchMedia?.(WIDE);
  mq?.addEventListener('change', notify);
  return () => mq?.removeEventListener('change', notify);
};

/** True at landscape-tablet width or wider; follows rotation and resize. */
export function useIsWide(): boolean {
  return useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia?.(WIDE).matches ?? false,
    () => false,
  );
}

/** A phone, or a touch screen in landscape-tablet width: the console draws its touch layout (header, calm rows, swipes). */
const TOUCH = '(max-width: 639px), (min-width: 1024px) and (pointer: coarse)';

const subscribeTouch = (notify: () => void) => {
  const mq = window.matchMedia?.(TOUCH);
  mq?.addEventListener('change', notify);
  return () => mq?.removeEventListener('change', notify);
};

/**
 * True at phone width or on a touch screen 1024px wide or more (a landscape tablet). A desktop with
 * a mouse stays on its own layout whatever the window width, and a portrait tablet keeps the wide
 * layout for now. Follows rotation and resize.
 */
export function useIsTouchLayout(): boolean {
  return useSyncExternalStore(
    subscribeTouch,
    () => window.matchMedia?.(TOUCH).matches ?? false,
    () => false,
  );
}

/** A touch screen at landscape-tablet width, where the console shows a sidebar, the line and a guest pane. */
const TABLET_WIDE = '(min-width: 1024px) and (pointer: coarse)';

const subscribeTabletWide = (notify: () => void) => {
  const mq = window.matchMedia?.(TABLET_WIDE);
  mq?.addEventListener('change', notify);
  return () => mq?.removeEventListener('change', notify);
};

/** True on a touch screen 1024px wide or more; follows rotation and resize. */
export function useIsTabletWide(): boolean {
  return useSyncExternalStore(
    subscribeTabletWide,
    () => window.matchMedia?.(TABLET_WIDE).matches ?? false,
    () => false,
  );
}
