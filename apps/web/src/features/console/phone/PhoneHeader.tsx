import {
  Badge,
  Button,
  ConnectionIndicator,
  Icon,
  Menu,
  iconChevronDown,
  iconQr,
  iconSearch,
  type ConnectionState,
  type MenuItem,
} from '@qm/ui';
import { useTranslation } from '../../../lib/translation.tsx';

/** One line as the header lists it. `state` is the short word shown when it is not simply open. */
export interface HeaderLine {
  id: string;
  name: string;
  waiting: number;
  state: string | null;
}

/**
 * The phone's one header row: the open line's name is the title and opens a menu that switches
 * line and view, with Scan and Search beside it. It replaces the title bar, the line tabs, the
 * My lines switch and the Queue/Timeline buttons, which took five rows above the first guest.
 * Wider screens never render it.
 */
export function PhoneHeader({
  line,
  lines,
  onLine,
  linesView,
  onLinesView,
  view,
  onView,
  connection,
  onScan,
  onSearch,
  onRefresh,
}: {
  /** The open line; absent when the location has none. */
  line: HeaderLine | undefined;
  lines: HeaderLine[];
  onLine: (id: string) => void;
  /** Present only when the person may switch between their own lines and all lines. */
  linesView: 'mine' | 'all' | null;
  onLinesView: (view: 'mine' | 'all') => void;
  view: 'queue' | 'timeline';
  onView: (view: 'queue' | 'timeline') => void;
  connection: ConnectionState;
  onScan: () => void;
  /** Reveals and focuses the search field under the title. */
  onSearch: () => void;
  /** Refetches the lists: the title menu's non-gesture path to pull to refresh. */
  onRefresh: () => void;
}) {
  const { t } = useTranslation('staff');
  const title = line?.name ?? t('console.title');
  const other = linesView === 'mine' ? 'all' : 'mine';
  const items: MenuItem[] = [
    ...lines.map((l) => ({
      id: l.id,
      label: [l.name, t('console.waitingCount', { count: l.waiting }), l.state]
        .filter(Boolean)
        .join(' · '),
      checked: l.id === line?.id && view === 'queue',
      onSelect: () => {
        onView('queue');
        onLine(l.id);
      },
    })),
    ...(linesView
      ? [
          {
            id: 'lines',
            label: t(`console.lines.${other}`),
            divider: true,
            onSelect: () => onLinesView(other),
          },
        ]
      : []),
    {
      id: 'view',
      divider: !linesView,
      label: t(view === 'queue' ? 'console.timeline.tab' : 'console.timeline.queueTab'),
      onSelect: () => onView(view === 'queue' ? 'timeline' : 'queue'),
    },
    ...(line && view === 'queue'
      ? [
          {
            id: 'tools',
            label: t('console.toolsTitle'),
            onSelect: () => document.getElementById('queue-tools')?.scrollIntoView(),
          },
        ]
      : []),
    { id: 'refresh', label: t('console.pull.refreshItem'), onSelect: onRefresh },
  ];
  return (
    <header data-testid="phone-header" className="flex flex-col pt-[env(safe-area-inset-top)]">
      <div className="flex items-center justify-end gap-1">
        <span className="mr-auto">
          <ConnectionIndicator state={connection} label={t(`console.connection.${connection}`)} />
        </span>
        <Button
          variant="quiet"
          className="px-3"
          aria-label={t('console.scan.open')}
          onClick={onScan}
        >
          <Icon icon={iconQr} />
        </Button>
        <Button
          variant="quiet"
          className="px-3"
          aria-label={t('console.phone.search')}
          onClick={onSearch}
        >
          <Icon icon={iconSearch} />
        </Button>
      </div>
      <h1 className="sr-only">{title}</h1>
      <Menu
        label={t('console.phone.lineMenu', { line: title })}
        align="start"
        triggerVariant="quiet"
        triggerClassName="-ml-2 gap-1 px-2"
        trigger={
          <>
            <span aria-hidden="true" className="text-3xl font-semibold tracking-tight">
              {title}
            </span>
            <Icon icon={iconChevronDown} className="text-accent" />
          </>
        }
        items={items}
      />
      {line && view === 'queue' ? (
        <p className="flex items-center gap-2 text-muted">
          {t('console.waitingCount', { count: line.waiting })}
          {line.state ? <Badge tone="warning">{line.state}</Badge> : null}
        </p>
      ) : null}
    </header>
  );
}
