import { Spinner } from '@qm/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { haptic } from '../../../lib/haptics.ts';
import { useTranslation } from '../../../lib/translation.tsx';
import { IDLE, phaseOf, pullStep, releaseOf, type PullEvent, type PullState } from './pull.ts';

/** Keep "Updating" up at least this long, so a fast refetch reads as done rather than a flicker. */
const MIN_UPDATING_MS = 600;

/**
 * Refetches every list on screen and reports while it runs. The pull gesture and the title
 * menu's Refresh item share it, so both paths behave the same.
 */
export function useRefresh(): { refreshing: boolean; refresh: () => void } {
  const client = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const running = useRef(false);
  const refresh = useCallback(() => {
    if (running.current) return;
    running.current = true;
    setRefreshing(true);
    const floor = new Promise((done) => setTimeout(done, MIN_UPDATING_MS));
    void Promise.allSettled([client.refetchQueries({ type: 'active' }), floor]).then(() => {
      running.current = false;
      setRefreshing(false);
    });
  }, [client]);
  return { refreshing, refresh };
}

/** True when nothing is scrolled: the page is at its top and no dialog is open over it. */
function atTop(target: EventTarget | null): boolean {
  if ((window.scrollY || document.documentElement.scrollTop) > 0) return false;
  if (document.querySelector('dialog[open]')) return false;
  // A touch inside its own scrolled box (a long menu, a results list) is that box's scroll.
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    if (el.scrollTop > 0) return false;
  }
  return true;
}

/**
 * Pull down from the top of the phone app (slice 4, #248): the gap under the header follows the
 * finger with resistance. Released past 56px it reveals search (`onSearch`); past 112px it also
 * refetches the lists and shows "Updating" until they settle. Starts only at the top of the page
 * and only for a mostly downward drag, and turns off the browser's own overscroll meanwhile, so it
 * never fights iOS rubber-band or a sideways row swipe. The Search icon and the title menu's
 * Refresh item do the same without the gesture.
 */
export function PullToRefresh({
  enabled,
  refreshing,
  onRefresh,
  onSearch,
}: {
  enabled: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  /** Absent where there is no search (Today, Inbox). */
  onSearch?: () => void;
}) {
  const { t } = useTranslation('staff');
  const [state, setState] = useState<PullState>(IDLE);
  const live = useRef<PullState>(IDLE);
  const handlers = useRef({ onRefresh, onSearch });
  useEffect(() => {
    handlers.current = { onRefresh, onSearch };
  });

  useEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    const before = root.style.overscrollBehaviorY;
    root.style.overscrollBehaviorY = 'contain';
    const step = (event: PullEvent) => {
      live.current = pullStep(live.current, event);
      setState(live.current);
    };
    const onStart = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (e.touches.length !== 1 || !touch) return step({ type: 'cancel' });
      step({ type: 'start', x: touch.clientX, y: touch.clientY, atTop: atTop(e.target) });
    };
    const onMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!touch || live.current.kind === 'idle' || live.current.kind === 'ignored') return;
      step({ type: 'move', x: touch.clientX, y: touch.clientY });
      // Ours now: keep the page still and the browser's bounce out of it.
      if (live.current.kind === 'pulling' && e.cancelable) e.preventDefault();
    };
    const onEnd = () => {
      const outcome = releaseOf(live.current);
      step({ type: 'end' });
      if (outcome !== 'none') handlers.current.onSearch?.();
      if (outcome === 'refresh') handlers.current.onRefresh();
    };
    const onCancel = () => step({ type: 'cancel' });
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
    window.addEventListener('touchcancel', onCancel);
    return () => {
      root.style.overscrollBehaviorY = before;
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onCancel);
      live.current = IDLE;
    };
  }, [enabled]);

  const pulling = state.kind === 'pulling' ? state.distance : 0;
  const phase = phaseOf(pulling);
  // A tick when the pull is far enough to refresh on release.
  useEffect(() => {
    if (phase === 'refresh') haptic('tick');
  }, [phase]);
  const hint =
    phase === 'refresh'
      ? t('console.pull.release')
      : phase === 'search' || !onSearch
        ? t('console.pull.refresh')
        : t('console.pull.search');
  if (!enabled) return null;
  // -mt-3 cancels the console's gap-3, so the closed gap takes no room.
  return (
    <div
      data-phone-screen
      data-testid="pull"
      data-phase={pulling > 0 ? phase : undefined}
      className={`-mt-3 flex items-end justify-center overflow-hidden text-sm text-muted ${pulling > 0 ? '' : 'motion-safe:transition-[height]'}`}
      style={{ height: refreshing ? '2.75rem' : `${pulling}px` }}
    >
      {refreshing ? (
        <span className="flex items-center gap-2 pb-2 text-accent">
          <Spinner label={t('console.pull.updating')} />
          <span aria-hidden="true" className="text-muted">
            {t('console.pull.updating')}
          </span>
        </span>
      ) : pulling > 0 ? (
        <span aria-hidden="true" className="pb-2">
          {hint}
        </span>
      ) : null}
    </div>
  );
}
