import { Badge, Button, Segmented, Select } from '@qm/ui';
import { Link } from '@tanstack/react-router';
import { useContext, useId, useState, type ReactNode } from 'react';
import { appConfig } from '../../../lib/config.ts';
import { hasHaptics, useHapticsEnabled } from '../../../lib/haptics.ts';
import { isEmbedded } from '../../../lib/appShell.ts';
import { useTranslation } from '../../../lib/translation.tsx';
import { TodayPanel } from '../../appointments/TodayPanel.tsx';
import { AccountMenu } from '../../auth/AccountMenu.tsx';
import { LocationSwitcher } from '../../auth/LocationSwitcher.tsx';
import type { useCurrentLocation } from '../../auth/current.ts';
import type { ConsoleVisit } from '../api.ts';
import { UnreadChatContext } from '../chat/Unread.tsx';
import { PhoneInbox } from './PhoneInbox.tsx';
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

const TODAY_PARTS = ['booked', 'timeline', 'done'] as const;
type TodayPart = (typeof TODAY_PARTS)[number];

/** A titled group of settings, in the style of iOS Settings. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-sm font-semibold uppercase tracking-wide text-muted">
        {title}
      </h2>
      <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
        {children}
      </div>
    </div>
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
  timeline,
  done,
  onShowGuide,
}: {
  tab: PhoneTab;
  location: CurrentLocation;
  visits: ConsoleVisit[];
  counters: { id: string; label: string }[];
  myCounter: string | null;
  onSaveNotes: OnSaveNotes;
  reminderIds: string[];
  /** The console's Timeline and Done today, rendered by the page that owns their data. */
  timeline: ReactNode;
  done: ReactNode;
  onShowGuide: () => void;
}) {
  const { t } = useTranslation('staff');
  const [opened, setOpened] = useState<string | null>(null);
  const [part, setPart] = useState<TodayPart>('booked');
  const [swipeOn, setSwipe] = useSwipeEnabled();
  const [hapticsOn, setHaptics] = useHapticsEnabled();
  if (tab === 'queue') return null;
  const open = visits.find((v) => v.id === opened);
  return (
    <section data-phone-screen className="px-4 pb-24" aria-label={t(`console.phone.tab.${tab}`)}>
      <h1 className="mb-3 text-3xl font-semibold tracking-tight">
        {t(`console.phone.tab.${tab}`)}
      </h1>
      {tab === 'today' ? (
        <div className="flex flex-col gap-4">
          <Segmented
            label={t('console.phone.todayView')}
            hideLabel
            quiet
            options={TODAY_PARTS.map((id) => ({
              value: id,
              label: t(`console.phone.today.${id}`),
            }))}
            value={part}
            onChange={(next) => setPart(next as TodayPart)}
          />
          {part === 'booked' ? (
            <TodayPanel
              locationId={location.id}
              tz={location.tz}
              emptyLabel={t('console.phone.todayEmpty')}
            />
          ) : part === 'timeline' ? (
            timeline
          ) : (
            done
          )}
        </div>
      ) : null}
      {tab === 'inbox' ? (
        <PhoneInbox
          locationId={location.id}
          timeZone={location.tz}
          visits={visits}
          onOpenGuest={setOpened}
        />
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
        <div className="flex flex-col gap-6">
          <Group title={t('console.phone.group.shift')}>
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
          </Group>
          <Group title={t('console.phone.group.alerts')}>
            <SoundAlerts visits={visits} reminderIds={reminderIds} />
            {/* Only where a host app can vibrate: a browser has no vibration to switch. */}
            {hasHaptics() ? (
              <Button
                variant="secondary"
                aria-pressed={hapticsOn}
                onClick={() => setHaptics(!hapticsOn)}
              >
                {t(hapticsOn ? 'console.phone.hapticsOn' : 'console.phone.hapticsOff')}
              </Button>
            ) : null}
            <AlertsSection orgId={location.org_id} locationId={location.id} compact />
          </Group>
          <Group title={t('console.phone.group.gestures')}>
            <Button variant="secondary" aria-pressed={swipeOn} onClick={() => setSwipe(!swipeOn)}>
              {t(swipeOn ? 'console.phone.swipeOn' : 'console.phone.swipeOff')}
            </Button>
            <Button variant="secondary" onClick={onShowGuide}>
              {t('console.phone.showGuide')}
            </Button>
          </Group>
          <Group title={t('console.phone.group.account')}>
            <AccountMenu />
            {/* Setup and billing stay on the web (no prices in the app). */}
            {isEmbedded() ? (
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
          </Group>
        </div>
      ) : null}
    </section>
  );
}
