import { Button, Card, ConfirmDestructive } from '@qm/ui';
import type { ReactNode } from 'react';
import { useTranslation } from '../../lib/translation.tsx';
import { useNow } from '../../lib/now.ts';
import { localWhen } from '../guest/hours.ts';
import {
  useSetManyQueueStates,
  useSetQueueState,
  type ConsoleQueue,
  type LocationOpenState,
} from './api.ts';

const KNOWN_ERRORS = ['org_suspended'];

/**
 * C7 (#64): open, pause or close the queue on this tab. Pausing is its own undo (Resume), so it
 * needs no confirmation; closing goes through ConfirmDestructive (I-9). Either way the guests
 * already waiting stay in line; the database decides that, this only says it.
 *
 * #87: when more than one of the location's lines still takes guests, one confirmed step closes
 * them all, through the same per-line RPC (no new entry point). #176: the status line shows what the
 * database reports (closed by hours, by staff, paused, full), and "Open all lines" undoes a close.
 */
export function QueueControls({
  queue,
  locationId,
  lines = [],
  openState,
  tz = 'UTC',
  disabled = false,
  rows = false,
  children,
}: {
  queue: ConsoleQueue;
  locationId: string;
  /** Every line at the location, for "Close all lines for today". */
  lines?: readonly ConsoleQueue[];
  /** The database's answer to "does this line take guests, and why not" (#176); absent while loading. */
  openState?: LocationOpenState;
  /** The location's time zone, for "opens Monday at 9:00 AM". */
  tz?: string;
  /** Offline: the database is not reachable, so state changes wait (S-12). */
  disabled?: boolean;
  /** The phone line-tools list: rows in a group, Close actions as text rows in a group of their own. */
  rows?: boolean;
  /** Extra rows (rows layout only) between Pause and the Close group. */
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation('staff');
  const change = useSetQueueState(locationId);
  const state = queue.manualState;
  const set = (next: ConsoleQueue['manualState']) => {
    change.reset();
    // A failure shows in the alert below.
    return change.mutateAsync({ queueId: queue.id, state: next }).catch(() => {});
  };
  const stillOpen = lines.filter((line) => line.manualState !== 'closed');
  const closedLines = lines.filter((line) => line.manualState === 'closed');
  const many = useSetManyQueueStates();
  const now = useNow(30_000);
  const setAll = (queueIds: string[], next: ConsoleQueue['manualState']) => {
    change.reset();
    many.reset();
    // A failure stops the rest and shows in the alert below.
    return many.mutateAsync({ queueIds, state: next }).catch(() => {});
  };
  const error = change.error ?? many.error;
  const failure = error
    ? `console.controls.error.${KNOWN_ERRORS.includes(error.message) ? error.message : 'unknown'}`
    : null;
  // What the database says wins over what staff last set: a queue switched on can still be closed
  // by the opening hours. Until it answers, the staff-set state is all there is.
  const reason = openState?.lines[queue.id]?.reason ?? null;
  const look =
    reason === 'outside_hours' || reason === 'full' || reason === 'org_suspended' ? reason : state;
  const nextChange = openState && !openState.openNow ? openState.nextChangeAt : null;
  const when = nextChange
    ? (() => {
        const w = localWhen(nextChange, now, tz, i18n.language);
        return w.day
          ? t('console.controls.whenLater', w)
          : t('console.controls.whenToday', { time: w.time });
      })()
    : null;
  const explain =
    look === 'outside_hours'
      ? when
        ? t('console.controls.explain.outside_hours', { when })
        : t('console.controls.explain.outside_hours_noTime')
      : t(`console.controls.explain.${look}`);
  const busy = change.isPending || many.isPending;

  if (rows) {
    const danger = 'w-full !justify-start !rounded-none !bg-transparent !text-danger-strong';
    const group =
      'divide-y divide-border overflow-hidden rounded-card border border-border bg-surface';
    return (
      <div className="flex flex-col gap-4" data-testid="queue-controls">
        <div>
          <p className="font-semibold" data-testid="queue-status" data-reason={look}>
            {t(`console.controls.status.${look}`)}
          </p>
          <p className="text-muted">{explain}</p>
        </div>
        <div className={group}>
          <Button
            variant="quiet"
            className="w-full justify-start rounded-none"
            disabled={disabled}
            loading={busy}
            loadingLabel={t('console.controls.saving')}
            onClick={() => void set(state === 'open' ? 'paused' : 'open')}
          >
            {t(
              state === 'open'
                ? 'console.controls.pause'
                : state === 'paused'
                  ? 'console.controls.resume'
                  : 'console.controls.open',
            )}
          </Button>
          {closedLines.length > 1 ||
          (closedLines.length === 1 && closedLines[0]?.id !== queue.id) ? (
            <Button
              variant="quiet"
              className="w-full justify-start rounded-none"
              disabled={busy || disabled}
              onClick={() =>
                void setAll(
                  closedLines.map((line) => line.id),
                  'open',
                )
              }
            >
              {t('console.controls.openAll')}
            </Button>
          ) : null}
          {children}
        </div>
        {state === 'closed' && stillOpen.length <= 1 ? null : (
          <div className={group}>
            {state === 'closed' ? null : (
              <ConfirmDestructive
                triggerLabel={t('console.controls.close')}
                triggerVariant="secondary"
                triggerClassName={danger}
                title={t('console.controls.closeTitle', { name: queue.name })}
                description={t('console.controls.closeDescription')}
                confirmLabel={t('console.controls.closeConfirm')}
                cancelLabel={t('console.controls.closeCancel')}
                disabled={busy || disabled}
                onConfirm={() => set('closed')}
              />
            )}
            {stillOpen.length > 1 ? (
              <ConfirmDestructive
                triggerLabel={t('console.controls.closeAll')}
                triggerVariant="secondary"
                triggerClassName={danger}
                title={t('console.controls.closeAllTitle', { count: stillOpen.length })}
                description={t('console.controls.closeAllDescription', {
                  lines: stillOpen.map((line) => line.name).join(', '),
                })}
                confirmLabel={t('console.controls.closeAllConfirm')}
                cancelLabel={t('console.controls.closeCancel')}
                disabled={busy || disabled}
                onConfirm={() =>
                  setAll(
                    stillOpen.map((line) => line.id),
                    'closed',
                  )
                }
              />
            ) : null}
          </div>
        )}
        <p role="alert" className="font-medium text-danger-strong empty:hidden">
          {failure ? t(failure as 'console.controls.error.unknown') : null}
        </p>
      </div>
    );
  }

  return (
    <Card className="mb-4 flex flex-col gap-3" data-testid="queue-controls">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-semibold" data-testid="queue-status" data-reason={look}>
            {t(`console.controls.status.${look}`)}
          </p>
          <p className="text-muted">{explain}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {state === 'open' ? (
            <Button
              variant="secondary"
              disabled={disabled}
              loading={busy}
              loadingLabel={t('console.controls.saving')}
              onClick={() => void set('paused')}
            >
              {t('console.controls.pause')}
            </Button>
          ) : (
            <Button
              disabled={disabled}
              loading={busy}
              loadingLabel={t('console.controls.saving')}
              onClick={() => void set('open')}
            >
              {t(state === 'paused' ? 'console.controls.resume' : 'console.controls.open')}
            </Button>
          )}
          {state === 'closed' ? null : (
            <ConfirmDestructive
              triggerLabel={t('console.controls.close')}
              title={t('console.controls.closeTitle', { name: queue.name })}
              description={t('console.controls.closeDescription')}
              confirmLabel={t('console.controls.closeConfirm')}
              cancelLabel={t('console.controls.closeCancel')}
              disabled={busy || disabled}
              onConfirm={() => set('closed')}
            />
          )}
          {stillOpen.length > 1 ? (
            <ConfirmDestructive
              triggerLabel={t('console.controls.closeAll')}
              title={t('console.controls.closeAllTitle', { count: stillOpen.length })}
              description={t('console.controls.closeAllDescription', {
                lines: stillOpen.map((line) => line.name).join(', '),
              })}
              confirmLabel={t('console.controls.closeAllConfirm')}
              cancelLabel={t('console.controls.closeCancel')}
              disabled={busy || disabled}
              onConfirm={() =>
                setAll(
                  stillOpen.map((line) => line.id),
                  'closed',
                )
              }
            />
          ) : null}
          {closedLines.length > 1 ||
          (closedLines.length === 1 && closedLines[0]?.id !== queue.id) ? (
            <Button
              variant="secondary"
              disabled={busy || disabled}
              loading={busy}
              loadingLabel={t('console.controls.saving')}
              onClick={() =>
                void setAll(
                  closedLines.map((line) => line.id),
                  'open',
                )
              }
            >
              {t('console.controls.openAll')}
            </Button>
          ) : null}
        </div>
      </div>
      <p role="alert" className="font-medium text-danger-strong empty:hidden">
        {failure ? t(failure as 'console.controls.error.unknown') : null}
      </p>
    </Card>
  );
}
