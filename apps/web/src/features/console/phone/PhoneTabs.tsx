import { Badge, Button, EmptyState, Select } from '@qm/ui';
import { Link } from '@tanstack/react-router';
import { useContext, useState } from 'react';
import { appConfig } from '../../../lib/config.ts';
import { isNative } from '../../../lib/platform.ts';
import { useTranslation } from '../../../lib/translation.tsx';
import { TodayPanel } from '../../appointments/TodayPanel.tsx';
import { AccountMenu } from '../../auth/AccountMenu.tsx';
import { LocationSwitcher } from '../../auth/LocationSwitcher.tsx';
import type { useCurrentLocation } from '../../auth/current.ts';
import type { ConsoleVisit } from '../api.ts';
import { UnreadChatContext } from '../chat/Unread.tsx';
import { AlertsSection } from '../alerts/AlertsSection.tsx';
import { chooseCounter } from '../counter.ts';
import { VisitDetail, type OnSaveNotes } from '../detail/VisitDetail.tsx';
import { PresenceBar } from '../presence/PresenceBar.tsx';
import { SoundAlerts } from '../SoundAlerts.tsx';
import { useSwipeEnabled } from '../swipe/swipe.ts';
import { PHONE_TABS, TABBAR_HEIGHT, type PhoneTab } from './tabs.ts';

type CurrentLocation = NonNullable<ReturnType<typeof useCurrentLocation>['location']>;

/**
 * The phone's bottom tab bar (U2, #212): Queue, Today, Inbox and More. Inbox carries the number of
 * unread guest messages. Wider screens never render it.
 */
export function PhoneTabs({ tab, onTab }: { tab: PhoneTab; onTab: (tab: PhoneTab) => void }) {
  const { t } = useTranslation('staff');
  const unread = Object.values(useContext(UnreadChatContext)).reduce((a, b) => a + b, 0);
  return (
    <nav
      data-phone-screen
      data-phone-tabbar
      aria-label={t('console.phone.tabs')}
      className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-4 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)]"
      style={{ height: `calc(${TABBAR_HEIGHT} + env(safe-area-inset-bottom))` }}
    >
      {PHONE_TABS.map((id) => (
        <Button
          key={id}
          variant="quiet"
          className={`h-full flex-col gap-0 rounded-none text-sm ${tab === id ? 'text-primary underline underline-offset-8' : 'text-muted'}`}
          aria-current={tab === id ? 'page' : undefined}
          onClick={() => onTab(id)}
        >
          {t(`console.phone.tab.${id}`)}
          {id === 'inbox' && unread > 0 ? (
            <Badge tone="info" aria-label={t('console.phone.unread', { count: unread })}>
              {unread}
            </Badge>
          ) : null}
        </Button>
      ))}
    </nav>
  );
}

/** The Today, Inbox and More screens; Queue is the console itself. */
export function PhoneScreen({
  tab,
  location,
  visits,
  counters,
  myCounter,
  onSaveNotes,
  reminderIds,
}: {
  tab: PhoneTab;
  location: CurrentLocation;
  visits: ConsoleVisit[];
  counters: { id: string; label: string }[];
  myCounter: string | null;
  onSaveNotes: OnSaveNotes;
  reminderIds: string[];
}) {
  const { t } = useTranslation('staff');
  const unread = useContext(UnreadChatContext);
  const [opened, setOpened] = useState<string | null>(null);
  const [swipeOn, setSwipe] = useSwipeEnabled();
  if (tab === 'queue') return null;
  const withMessages = visits.filter((v) => (unread[v.id] ?? 0) > 0);
  const open = visits.find((v) => v.id === opened);
  return (
    <section data-phone-screen className="px-4 pb-24" aria-label={t(`console.phone.tab.${tab}`)}>
      <h1 className="mb-3 text-xl font-bold">{t(`console.phone.tab.${tab}`)}</h1>
      {tab === 'today' ? (
        <TodayPanel
          locationId={location.id}
          tz={location.tz}
          emptyLabel={t('console.phone.todayEmpty')}
        />
      ) : null}
      {tab === 'inbox' ? (
        withMessages.length === 0 ? (
          <EmptyState title={t('console.phone.inboxEmpty')} />
        ) : (
          <ul className="flex flex-col gap-2">
            {withMessages.map((v) => (
              <li key={v.id}>
                <Button
                  variant="secondary"
                  className="w-full justify-between"
                  onClick={() => setOpened(v.id)}
                >
                  <span className="truncate">
                    {v.ticket} · {v.name ?? t('console.noName')}
                  </span>
                  <Badge tone="info">{unread[v.id]}</Badge>
                </Button>
              </li>
            ))}
          </ul>
        )
      ) : null}
      {open ? (
        <VisitDetail
          visit={open}
          suggestions={[]}
          open
          onClose={() => setOpened(null)}
          onSave={onSaveNotes}
        />
      ) : null}
      {tab === 'more' ? (
        <div className="flex flex-col gap-4">
          <LocationSwitcher />
          <Select
            label={t('console.counter.label')}
            value={myCounter ?? ''}
            onChange={(event) => chooseCounter(location.id, event.target.value)}
          >
            {myCounter ? null : (
              <option value="" disabled>
                {t('console.counter.placeholder')}
              </option>
            )}
            {counters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </Select>
          <PresenceBar
            locationId={location.id}
            counterId={myCounter}
            counterLabels={new Map(counters.map((c) => [c.id, c.label]))}
          />
          <SoundAlerts visits={visits} reminderIds={reminderIds} />
          <AlertsSection orgId={location.org_id} locationId={location.id} />
          <Button variant="secondary" aria-pressed={swipeOn} onClick={() => setSwipe(!swipeOn)}>
            {t(swipeOn ? 'console.phone.swipeOn' : 'console.phone.swipeOff')}
          </Button>
          <AccountMenu />
          {/* Setup and billing stay on the web (no prices in the app). */}
          {isNative() ? (
            // Opens in the system browser; the app itself never shows setup or billing.
            appConfig().publicUrl ? (
              <a
                href={`${appConfig().publicUrl.replace(/\/$/, '')}/admin`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-target items-center underline"
              >
                {t('console.phone.admin')}
              </a>
            ) : null
          ) : (
            <Link to="/admin" className="inline-flex min-h-target items-center underline">
              {t('console.phone.admin')}
            </Link>
          )}
        </div>
      ) : null}
    </section>
  );
}
