import { Badge, Button } from '@qm/ui';
import { useContext } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import { BrandLink } from '../../../layouts/BrandLink.tsx';
import { LocationSwitcher } from '../../auth/LocationSwitcher.tsx';
import { UnreadChatContext } from '../chat/Unread.tsx';
import type { HeaderLine } from './PhoneHeader.tsx';
import { PHONE_TABS, type PhoneTab } from './tabs.ts';

/**
 * The landscape tablet's left column: the lines with their counts, then Today, Inbox and More. It
 * takes the place of the phone's bottom tab bar and drives the same `tab` state. Picking a line
 * opens it on the Queue screen.
 */
export function TabletSidebar({
  tab,
  onTab,
  lines,
  lineId,
  onLine,
}: {
  tab: PhoneTab;
  onTab: (tab: PhoneTab) => void;
  lines: HeaderLine[];
  /** The open line. */
  lineId: string | undefined;
  onLine: (id: string) => void;
}) {
  const { t } = useTranslation('staff');
  const unread = Object.values(useContext(UnreadChatContext)).reduce((a, b) => a + b, 0);
  const row = (selected: boolean) =>
    `h-auto min-h-target w-full justify-between! rounded-card px-3 text-left ${selected ? 'bg-secondary! font-semibold' : ''}`;
  const heading = 'px-3 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-muted';
  return (
    <nav
      data-phone-screen
      data-testid="tablet-sidebar"
      data-tablet-sidebar
      aria-label={t('console.phone.tabs')}
      className="fixed bottom-0 left-0 top-0 z-20 flex w-56 flex-col gap-1 overflow-y-auto border-r border-border bg-bg p-3"
    >
      {/* The shell's brand and location row is hidden in this layout; Account is in More. */}
      <div className="flex flex-col items-start gap-1 px-1 pb-2">
        <BrandLink />
        <LocationSwitcher />
      </div>
      <h2 className={heading}>{t('console.phone.sidebar.lines')}</h2>
      {lines.map((l) => {
        const selected = tab === 'queue' && l.id === lineId;
        return (
          <Button
            key={l.id}
            variant="quiet"
            className={row(selected)}
            aria-current={selected ? 'page' : undefined}
            onClick={() => {
              onLine(l.id);
              onTab('queue');
            }}
          >
            <span className="truncate">{l.name}</span>
            <span className="text-sm text-muted">{l.state ?? l.waiting}</span>
          </Button>
        );
      })}
      <h2 className={heading}>{t('console.phone.sidebar.desk')}</h2>
      {PHONE_TABS.filter((id) => id !== 'queue').map((id) => (
        <Button
          key={id}
          variant="quiet"
          className={row(tab === id)}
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
