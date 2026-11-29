import { Button, Dialog } from '@qm/ui';
import { useState } from 'react';
import { useTranslation } from '../../lib/translation.tsx';
import { useNow } from '../../lib/now.ts';
import { localWhen } from '../guest/hours.ts';
import { useSetManyQueueStates, type ConsoleQueue, type LocationOpenState } from './api.ts';

/**
 * #176: near opening time, "Open all lines" when staff left some closed; near closing time (and up
 * to three hours after), "Close all lines" while some still take guests. The database decides when
 * to ask (`suggestion`); this renders it as a popup that opens by itself on the staff screen. One
 * tap, dismissible until the suggestion changes, and nothing changes unless staff tap it. The popup
 * is the confirmation for closing (I-9): it names the action and what stays (guests already waiting).
 */
export function OpenCloseNudge({
  tz,
  lines,
  openState,
  disabled = false,
}: {
  tz: string;
  lines: readonly ConsoleQueue[];
  openState: LocationOpenState | undefined;
  disabled?: boolean;
}) {
  const { t, i18n } = useTranslation('staff');
  const many = useSetManyQueueStates();
  const now = useNow(30_000);
  // Keyed by the suggestion and the moment it points at, so the next opening or closing asks again.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const suggestion = openState?.suggestion ?? null;
  const key = `${suggestion}:${openState?.nextChangeAt ?? ''}`;
  if (!suggestion || dismissed === key) return null;

  const closed = lines.filter((line) => line.manualState === 'closed');
  const unclosed = lines.filter((line) => line.manualState !== 'closed');
  const targets = suggestion === 'open_all' ? closed : unclosed;
  if (targets.length === 0) return null;
  const run = (state: 'open' | 'closed') =>
    many
      .mutateAsync({ queueIds: targets.map((line) => line.id), state })
      .then(() => setDismissed(key))
      .catch(() => {});

  const names = targets.map((line) => line.name).join(', ');
  const closingAt =
    suggestion === 'close_all' && openState?.openNow && openState.nextChangeAt
      ? localWhen(openState.nextChangeAt, now, tz, i18n.language).time
      : null;

  return (
    <Dialog
      open
      onClose={() => setDismissed(key)}
      title={
        suggestion === 'open_all'
          ? t('console.nudge.openTitle', { count: targets.length })
          : t('console.nudge.closeTitle', { count: targets.length })
      }
      description={
        suggestion === 'open_all'
          ? t('console.nudge.openBody', { lines: names })
          : closingAt
            ? t('console.nudge.closeBody', { when: closingAt, lines: names })
            : t('console.nudge.closeBodyPast', { lines: names })
      }
      footer={
        <>
          <Button variant="secondary" onClick={() => setDismissed(key)}>
            {t('console.nudge.dismiss')}
          </Button>
          <Button
            disabled={many.isPending || disabled}
            loading={many.isPending}
            loadingLabel={t('console.nudge.working')}
            onClick={() => void run(suggestion === 'open_all' ? 'open' : 'closed')}
          >
            {t(
              suggestion === 'open_all'
                ? 'console.controls.openAll'
                : 'console.controls.closeAllShort',
            )}
          </Button>
        </>
      }
    >
      <p
        role="alert"
        data-testid="open-close-nudge"
        data-suggestion={suggestion}
        className="font-medium text-danger-strong empty:hidden"
      >
        {many.isError ? t('console.controls.error.unknown') : null}
      </p>
    </Dialog>
  );
}
