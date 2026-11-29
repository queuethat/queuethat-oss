import { Card, LinkButton, StatusPill } from '@qm/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from '../../lib/translation.tsx';
import { useServiceSlots } from '../booking/api.ts';
import { localWhen } from './hours.ts';
import type { NotAcceptingReason } from './joinErrors.ts';

/**
 * #176: what a guest sees when the queue is closed (by hours or by staff): one clear card instead of
 * a full form with a greyed button. It says when the location opens, as the database reports it
 * (`opens_next_at`), and offers "Book a time" only when the booking page has a free slot. The reason
 * comes from the database; nothing here decides whether the queue accepts (I-8).
 */
export default function JoinClosed({
  slug,
  tz,
  reason,
  opensAt,
  serviceIds,
  now,
}: {
  slug: string;
  tz: string;
  reason: NotAcceptingReason;
  /** The next opening while the location is closed by its hours; null otherwise. */
  opensAt: string | null;
  serviceIds: string[];
  /** The moment the answer was read, so "today" and the weekday match what the database saw. */
  now: number;
}) {
  const { t, i18n } = useTranslation('guest');
  const slots = useServiceSlots(slug, serviceIds, tz);
  const canBook = Object.values(slots.slots).some((s) => s.length > 0);
  const opens = opensAt ? localWhen(opensAt, now, tz, i18n.language) : null;
  const sentence =
    reason === 'outside_hours' || (reason === 'closed' && opens)
      ? opens
        ? opens.day
          ? t('join.closedNow.opensLater', opens)
          : t('join.closedNow.opensToday', { time: opens.time })
        : t('join.closedNow.noTime')
      : t(`join.notAccepting.${reason}`);
  return (
    <Card
      role="status"
      data-testid="join-state"
      data-state="closed"
      className="flex flex-col items-start gap-3 border-state-cancelled-edge bg-state-cancelled-soft text-state-cancelled-strong"
    >
      <StatusPill status="cancelled">{t('join.state.closed')}</StatusPill>
      <p className="text-lg font-semibold" data-testid="join-closed-text">
        {sentence}
      </p>
      {canBook ? (
        <LinkButton
          variant="secondary"
          render={(p) => <Link to="/b/$locationSlug" params={{ locationSlug: slug }} {...p} />}
        >
          {t('join.closedNow.book')}
        </LinkButton>
      ) : null}
    </Card>
  );
}
