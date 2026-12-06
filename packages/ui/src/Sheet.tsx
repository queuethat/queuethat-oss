import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cx } from './cx.ts';
import { Dialog } from './Dialog.tsx';

export type SheetDetent = 'half' | 'full';

export interface SheetProps {
  open: boolean;
  /** Called with `false` when the person closes the sheet (Escape, backdrop, drag down, close button). */
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Visually hide the title (still the dialog's name) when the content carries its own heading. */
  hideTitle?: boolean;
  children?: ReactNode;
  /** Heights the sheet may rest at, in any order. Defaults to both. */
  detents?: SheetDetent[];
  /** Height on open; defaults to the first of `detents`. */
  initial?: SheetDetent;
  /** Header actions beside the title, e.g. Cancel (leading) and Add (trailing). */
  leading?: ReactNode;
  trailing?: ReactNode;
  /** Return false to keep the sheet open; the caller asks the person and closes it later itself. */
  dismissGuard?: () => boolean;
  /** Accessible name of the grabber, which toggles half and full height. */
  resizeLabel: string;
  /** Accessible name of the close button screen-reader and keyboard users get when there is no `leading`. */
  closeLabel: string;
  /** Element focused on open; defaults to the first focusable one. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
}

/** A phone below Tailwind's `sm`; from there up the sheet is the side `Dialog`. */
const WIDE = '(min-width: 640px)';
const subscribeWide = (notify: () => void) => {
  const mq = window.matchMedia?.(WIDE);
  mq?.addEventListener('change', notify);
  return () => mq?.removeEventListener('change', notify);
};
const useIsWide = () =>
  useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia?.(WIDE).matches ?? false,
    () => false,
  );

/** Share of the visible viewport the half detent covers (iOS "medium", as in the wireframes). */
export const HALF_RATIO = 0.66;
/** Gap kept above a full-height sheet so the page behind still shows it is a layer. */
export const FULL_TOP_GAP = 56;
/** Dragged below this share of the viewport, the sheet closes. */
export const CLOSE_RATIO = 0.25;
const DRAG_SLOP = 6;

export interface SheetGeometry {
  /** Visible viewport height (above the on-screen keyboard). */
  viewport: number;
  detents: SheetDetent[];
}

export function detentHeight(detent: SheetDetent, viewport: number): number {
  return detent === 'full'
    ? Math.max(0, viewport - FULL_TOP_GAP)
    : Math.round(viewport * HALF_RATIO);
}

/** Release speed, in px per ms, above which a drag counts as a flick. */
export const FLICK_SPEED = 0.5;

/**
 * Where a drag released `dy` pixels below its start (negative = up) at `velocity` px/ms leaves a
 * sheet that rested at `from`: the allowed detent nearest the visible height, or `closed` below
 * the close line. A flick goes at least one step in its direction (full, half, closed), so a
 * short quick swipe still moves the sheet and a long one is not held back.
 */
export function settleSheet(
  { viewport, detents }: SheetGeometry,
  from: SheetDetent,
  dy: number,
  velocity = 0,
): SheetDetent | 'closed' {
  const visible = detentHeight(from, viewport) - dy;
  let best: SheetDetent | 'closed' = detents[0] ?? from;
  for (const d of detents) {
    if (
      Math.abs(detentHeight(d, viewport) - visible) <
      Math.abs(detentHeight(best as SheetDetent, viewport) - visible)
    )
      best = d;
  }
  if (visible < viewport * CLOSE_RATIO) best = 'closed';
  if (Math.abs(velocity) < FLICK_SPEED) return best;
  const steps: (SheetDetent | 'closed')[] = ['closed'];
  if (detents.includes('half')) steps.push('half');
  if (detents.includes('full')) steps.push('full');
  const step = Math.min(
    steps.length - 1,
    Math.max(0, steps.indexOf(from) + (velocity > 0 ? -1 : 1)),
  );
  const rank = steps.indexOf(best);
  return steps[velocity > 0 ? Math.min(step, rank) : Math.max(step, rank)]!;
}

/** Visible viewport height and how far the on-screen keyboard pushes the bottom edge up. */
function useVisualViewport(active: boolean) {
  const read = () => {
    const vv = window.visualViewport;
    const height = vv?.height ?? window.innerHeight;
    const keyboard = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
    return { height, keyboard };
  };
  const [state, setState] = useState(read);
  useEffect(() => {
    if (!active) return;
    const update = () => setState(read());
    update();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [active]);
  return state;
}

/**
 * Bottom sheet for the phone staff app: a modal `<dialog>` (focus trap, inert page, Escape,
 * focus restore) that rests at half or full height. The grabber is a button that toggles the
 * height and a drag handle; dragging the header (or the body at half height) moves the sheet and
 * it snaps to the nearest height, or closes below a quarter of the screen. Every close goes
 * through `dismissGuard`. From 640px up it is the side `Dialog`, so tablets and laptops keep
 * their layout.
 */
export function Sheet(props: SheetProps) {
  const wide = useIsWide();
  if (wide) {
    const { open, title, children, leading, trailing, initialFocusRef, className } = props;
    return (
      <Dialog
        side
        open={open}
        onClose={() => requestClose(props)}
        title={title}
        initialFocusRef={initialFocusRef}
        className={className}
        footer={
          leading || trailing ? (
            <div className="flex items-center justify-between gap-3">
              {leading ?? <span />}
              {trailing}
            </div>
          ) : null
        }
      >
        {children}
      </Dialog>
    );
  }
  return <PhoneSheet {...props} />;
}

function requestClose({ dismissGuard, onOpenChange }: SheetProps): boolean {
  if (dismissGuard && !dismissGuard()) return false;
  onOpenChange(false);
  return true;
}

function PhoneSheet(props: SheetProps) {
  const {
    open,
    title,
    hideTitle = false,
    children,
    leading,
    trailing,
    resizeLabel,
    closeLabel,
    initialFocusRef,
    className,
  } = props;
  const detents: SheetDetent[] = props.detents?.length ? props.detents : ['half', 'full'];
  const initial = props.initial && detents.includes(props.initial) ? props.initial : detents[0]!;
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [detent, setDetent] = useState<SheetDetent>(initial);
  const [entered, setEntered] = useState(false);
  const [dragY, setDragY] = useState<number | null>(null);
  const dragging = useRef(false);
  const suppressClick = useRef(false);
  const { height: viewport, keyboard } = useVisualViewport(open);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        setDetent(initial);
        setEntered(false);
        dialog.showModal();
        // Start on the title so VoiceOver reads the sheet's name, not the grabber.
        (initialFocusRef?.current ?? titleRef.current)?.focus();
      }
      // Scheduled on every run, so a sheet mounted already open still slides in when React
      // re-runs the effect (StrictMode) and the first frame request was cancelled.
      const frame = requestAnimationFrame(() => setEntered(true));
      return () => cancelAnimationFrame(frame);
    }
    if (!open && dialog.open) dialog.close();
    // `initial` only applies when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialFocusRef]);

  const full = detentHeight('full', viewport);
  const restOffset = full - detentHeight(detent, viewport);
  const offset = !entered ? full : restOffset + (dragY ?? 0);

  // Latest values for the window listeners a drag installs.
  const live = useRef({ restOffset, viewport, detents, detent, props });
  useLayoutEffect(() => {
    live.current = { restOffset, viewport, detents, detent, props };
  });

  // A click whose target is the dialog itself, above the sheet, landed on the backdrop. Keyboard
  // users close with Escape or the close button instead.
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const onClick = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      if (event.clientY < dialog.getBoundingClientRect().top) requestClose(live.current.props);
    };
    dialog.addEventListener('click', onClick);
    return () => dialog.removeEventListener('click', onClick);
  }, []);

  // Moves and the release are followed on the window, so a fast drag that leaves the header
  // (or the pointer outrunning the sheet) still lands, and taps on header buttons still click.
  const onPointerDown = useCallback((event: ReactPointerEvent) => {
    if (event.button !== 0 || dragging.current) return;
    const id = event.pointerId;
    const startY = event.clientY;
    let moved = false;
    // Recent samples for the release velocity.
    let samples: { y: number; t: number }[] = [{ y: startY, t: event.timeStamp }];
    dragging.current = true;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      const dy = e.clientY - startY;
      if (!moved && Math.abs(dy) < DRAG_SLOP) return;
      moved = true;
      samples = [
        ...samples.filter((p) => e.timeStamp - p.t < 100),
        { y: e.clientY, t: e.timeStamp },
      ];
      const rest = live.current.restOffset;
      // Above the full height the sheet resists instead of detaching from the bottom edge.
      setDragY(Math.max(dy, -rest - Math.sqrt(Math.max(0, -dy - rest))));
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      dragging.current = false;
      if (!moved) return;
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
      setDragY(null);
      const { viewport: vh, detents: allowed, detent: from, props: p } = live.current;
      const dy = e.type === 'pointercancel' ? 0 : e.clientY - startY;
      const first = samples[0]!;
      const dt = e.timeStamp - first.t;
      const velocity =
        e.type === 'pointercancel' || dt <= 0 || e.timeStamp - samples.at(-1)!.t > 100
          ? 0
          : (e.clientY - first.y) / dt;
      const next = settleSheet({ viewport: vh, detents: allowed }, from, dy, velocity);
      if (next === 'closed') requestClose(p);
      else setDetent(next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }, []);
  const dragHandlers = { onPointerDown };

  const canToggle = detents.length > 1;
  const atHalf = detent === 'half';

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      data-detent={open ? detent : undefined}
      onCancel={(event) => {
        event.preventDefault();
        requestClose(props);
      }}
      style={{
        height: full,
        bottom: keyboard,
        transform: `translateY(${offset}px)`,
      }}
      className={cx(
        'fixed inset-x-0 top-auto m-0 max-h-none w-full max-w-none p-0',
        'flex-col overflow-hidden rounded-t-xl border border-b-0 border-border bg-bg text-fg open:flex',
        'backdrop:bg-black/40',
        dragY === null &&
          'transition-transform duration-(--duration-slow) ease-[cubic-bezier(0.32,0.72,0,1)]',
        className,
      )}
    >
      {open ? (
        <>
          <div {...dragHandlers} className="shrink-0 touch-none select-none">
            {canToggle ? (
              <button
                type="button"
                aria-label={resizeLabel}
                aria-expanded={!atHalf}
                onClick={() => {
                  if (suppressClick.current) return;
                  setDetent(atHalf ? 'full' : 'half');
                }}
                className={cx(
                  'relative mx-auto flex h-6 w-20 items-center justify-center rounded-control',
                  // 44px tall hit area around the thin visible bar.
                  "after:absolute after:inset-x-0 after:-inset-y-2.5 after:content-['']",
                )}
              >
                <Grabber />
              </button>
            ) : (
              <div aria-hidden="true" className="flex h-6 items-center justify-center">
                <Grabber />
              </div>
            )}
            <div
              className={cx(
                'grid min-h-11 grid-cols-[1fr_auto_1fr] items-center gap-2 px-4',
                hideTitle && !leading && !trailing && 'sr-only',
              )}
            >
              <div className="justify-self-start">
                {leading ?? (
                  <button
                    type="button"
                    onClick={() => requestClose(props)}
                    className="sr-only rounded-control px-2 focus:not-sr-only focus:min-h-11"
                  >
                    {closeLabel}
                  </button>
                )}
              </div>
              <h2
                ref={titleRef}
                id={titleId}
                tabIndex={-1}
                className={cx('text-lg font-semibold outline-none', hideTitle && 'sr-only')}
              >
                {title}
              </h2>
              <div className="justify-self-end">{trailing}</div>
            </div>
          </div>
          <div
            data-testid="sheet-body"
            {...(atHalf ? dragHandlers : {})}
            onFocus={(event) => {
              // Keyboard and VoiceOver focus below the fold at half height expands the sheet.
              if (!atHalf || !canToggle) return;
              const r = (event.target as HTMLElement).getBoundingClientRect();
              if (r.bottom > viewport - keyboard) setDetent('full');
            }}
            className={cx(
              'min-h-0 flex-1 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]',
              atHalf ? 'touch-none overflow-hidden' : 'overflow-y-auto overscroll-contain',
            )}
          >
            {children}
          </div>
        </>
      ) : null}
    </dialog>
  );
}

function Grabber() {
  return <span className="block h-1.5 w-9 rounded-full bg-border-control" />;
}
