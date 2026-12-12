// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { LinkButton } from '@qm/ui';
import { Link } from '@tanstack/react-router';
import { useCurrentOrg } from '@app/features/auth/current.ts';
import { useTranslation } from '@app/lib/translation.tsx';
import { useCalendarConnections } from './api.ts';

/**
 * Staff and admin banner (#282, AC5): the member's own calendar stopped answering, so its busy time
 * no longer blocks their bookings. Renders nothing otherwise.
 */
export function CalendarReauthBanner() {
  const { t } = useTranslation('calendar-sync');
  const org = useCurrentOrg();
  const connections = useCalendarConnections(org?.id);
  if (!connections.data?.some((c) => c.status === 'reauth_required')) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 bg-warning-soft px-4 py-2 text-warning-strong"
      data-testid="calendar-reauth-banner"
    >
      <p>{t('banner.body')}</p>
      <LinkButton variant="secondary" render={(p) => <Link to="/admin/account/calendar" {...p} />}>
        {t('banner.action')}
      </LinkButton>
    </div>
  );
}
