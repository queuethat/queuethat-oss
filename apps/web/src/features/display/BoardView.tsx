import { Spinner } from '@qm/ui';
import { resolveStatusLabel } from '@qm/domain';
import type { Database } from '@qm/db-types';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '../../lib/translation.tsx';
import { formatAsOf, useConnectionState } from '../../lib/live.ts';
import { useNow } from '../../lib/now.ts';
import { ProductLine } from '../branding/BrandParts.tsx';
import { HIGHLIGHT_MS, callKey, newCalls } from './highlight.ts';
import './board.css';

type Snapshot = Database['api']['CompositeTypes']['display_snapshot'];
type Queue = Database['api']['CompositeTypes']['display_queue'];
type Ticket = Database['api']['CompositeTypes']['display_ticket'];

/** How one screen shows the board: its settings from Screens and its business's header. */
export interface BoardConfig {
  layout: 'focus' | 'board' | 'spotlight';
  theme: 'light' | 'dark';
  showQueueNames: boolean;
  orgName: string;
  logoUrl: string | null;
  hideProductBranding: boolean;
}

const DEFAULT_CONFIG: BoardConfig = {
  layout: 'focus',
  theme: 'light',
  showQueueNames: true,
  orgName: '',
  logoUrl: null,
  hideProductBranding: false,
};

/**
 * The TV board for one snapshot (#180), in the screen's layout and theme. Separate from data
 * fetching so it renders in unit tests. Names lead when the location turned them on, the ticket
 * number always shows. Queue names show only with more than one queue and when the screen allows
 * them. A fresh call takes the big spot for a few seconds in Focus and Spotlight; otherwise every
 * queue gets equal weight. Times show in the location's `timeZone` (I-6), once it is known.
 * Until `config` loads, the product name stays hidden so a hidden name never flashes.
 */
export function BoardView({
  snapshot,
  failed,
  timeZone,
  panel,
  config,
  statusLabels,
  preview = false,
}: {
  snapshot?: Snapshot | null;
  failed?: boolean;
  timeZone?: string;
  /** Rendered below the queues (the signage panel, 4-SIG2); `calling` while a call is fresh. */
  panel?: (calling: boolean) => ReactNode;
  config?: BoardConfig;
  /** The location's own words for visit states (#273); the default words when absent. */
  statusLabels?: unknown;
  /** A sample board in Screens: no connection banner, and the theme stays in its own frame. */
  preview?: boolean;
}) {
  const { t, i18n } = useTranslation('display');
  const connection = useConnectionState();
  const highlighted = useHighlights(snapshot);
  const settings = config ?? DEFAULT_CONFIG;
  // The screen's theme goes on the root where the theme tokens swap: the root of the board's own
  // document, so a preview in a frame never restyles the page around it.
  const board = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = (board.current?.ownerDocument ?? document).documentElement;
    const previous = root.dataset.theme;
    root.dataset.theme = settings.theme;
    return () => {
      if (previous === undefined) delete root.dataset.theme;
      else root.dataset.theme = previous;
    };
  }, [settings.theme]);
  const queues = snapshot?.queues ?? [];
  const names = !!snapshot?.names_enabled;
  const showQueueNames = settings.showQueueNames && queues.length > 1;
  const fresh = freshestCall(queues, highlighted);

  const block = (queue: Queue) => (
    <QueueBlock
      key={queue.id}
      queue={queue}
      names={names}
      showName={showQueueNames}
      highlighted={highlighted}
      statusLabels={statusLabels}
    />
  );
  const hero = !!fresh && settings.layout !== 'board' && queues.length > 1;
  let body: ReactNode;
  if (!snapshot) {
    body = failed ? <p role="alert">{t('board.error')}</p> : <Spinner label={t('pair.loading')} />;
  } else if (settings.layout === 'board') {
    body = (
      <div className="qb-body" data-arrange="rows">
        {queues.map(block)}
      </div>
    );
  } else if (queues.length === 1) {
    body = (
      <div className="qb-body" data-arrange="solo">
        {queues.map(block)}
      </div>
    );
  } else if (hero && fresh) {
    const arrange = settings.layout === 'spotlight' ? 'spotlight-call' : 'focus-call';
    body = (
      <div className="qb-body" data-arrange={arrange}>
        <CallHero ticket={fresh} names={names} />
        <div className="qb-rail">{queues.map(block)}</div>
      </div>
    );
  } else {
    body = (
      <div className="qb-body" data-arrange="columns">
        {queues.map(block)}
      </div>
    );
  }

  return (
    <section ref={board} className="qb" data-layout={settings.layout} data-testid="board">
      <h1 className="sr-only">{t('nowServing.title')}</h1>
      <BoardHeader
        business={settings.orgName || snapshot?.location_name || ''}
        location={settings.orgName ? (snapshot?.location_name ?? '') : ''}
        logoUrl={settings.logoUrl}
        timeZone={timeZone}
      />
      {connection !== 'live' && !preview ? (
        <p
          role="status"
          data-testid="reconnecting"
          className="rounded-card bg-warning-soft px-6 py-4 font-semibold text-warning-strong"
        >
          {t('board.reconnecting')}
        </p>
      ) : null}
      {body}
      {snapshot && panel ? panel(!!fresh) : null}
      <footer className="qb-foot">
        <span>
          {snapshot?.as_of && timeZone
            ? t('board.asOf', { time: formatAsOf(snapshot.as_of, i18n.language, timeZone) })
            : null}
        </span>
        <ProductLine showName={!!config && !config.hideProductBranding} />
      </footer>
    </section>
  );
}

function BoardHeader({
  business,
  location,
  logoUrl,
  timeZone,
}: {
  business: string;
  location: string;
  logoUrl: string | null;
  timeZone?: string;
}) {
  const { i18n } = useTranslation('display');
  const now = useNow(15_000);
  const clock = timeZone
    ? new Intl.DateTimeFormat(i18n.language, {
        hour: 'numeric',
        minute: '2-digit',
        timeZone,
      }).format(now)
    : null;
  return (
    <header className="qb-head">
      {logoUrl ? <img className="qb-logo" src={logoUrl} alt="" /> : null}
      <div>
        <p className="qb-biz">{business}</p>
        {location ? <p className="qb-loc">{location}</p> : null}
      </div>
      {clock ? (
        <p className="qb-clock" data-testid="board-clock">
          {clock}
        </p>
      ) : null}
    </header>
  );
}

/** The name when the location shows names, else the ticket; the other line is the ticket. */
function lines(ticket: Ticket, names: boolean) {
  const name = names ? ticket.first_name : null;
  return {
    primary: name ?? ticket.display_ticket ?? '',
    ticket: name ? ticket.display_ticket : null,
  };
}

function QueueBlock({
  queue,
  names,
  showName,
  highlighted,
  statusLabels,
}: {
  statusLabels?: unknown;
  queue: Queue;
  names: boolean;
  showName: boolean;
  highlighted: ReadonlySet<string>;
}) {
  const { t, i18n } = useTranslation('display');
  const calledLabel = resolveStatusLabel(statusLabels, 'called', i18n.language, t('board.called'));
  const headingId = `queue-${queue.id}`;
  const serving = queue.now_serving ?? [];
  const next = queue.next_up ?? [];
  const state = queue.state && queue.state !== 'open' ? t(`board.state.${queue.state}`) : null;
  return (
    <section
      className="qb-q"
      aria-labelledby={showName ? headingId : undefined}
      aria-label={showName ? undefined : (queue.name ?? undefined)}
    >
      {showName || state ? (
        <h2 id={headingId} className="qb-label qb-qname">
          {showName ? queue.name : null}
          {showName && state ? ' · ' : null}
          {state}
        </h2>
      ) : null}
      <ul data-testid="now-serving" className="qb-serving">
        {serving.length === 0 ? (
          <li className="qb-empty qb-empty-call">{t('board.noneCalled')}</li>
        ) : (
          serving.map((ticket) => {
            const key = callKey(ticket);
            const isNew = highlighted.has(key);
            const { primary, ticket: number } = lines(ticket, names);
            return (
              <li key={key} className="qb-call" data-highlight={isNew ? 'true' : 'false'}>
                <span className="qb-primary">{primary}</span>
                {number ? <span className="qb-tk">{number}</span> : null}
                {ticket.counter_label ? (
                  <span className="qb-where">
                    <span aria-hidden="true">{t('board.arrow')}</span>{' '}
                    <span className="sr-only">{t('board.atCounter')}</span>
                    {ticket.counter_label}
                  </span>
                ) : null}
                {/* Amber alone is colour; the label says it in words. */}
                {isNew ? <span className="qb-fresh-tag">{calledLabel}</span> : null}
              </li>
            );
          })
        )}
      </ul>
      <div className="qb-next">
        <h3 className="qb-label">{t('board.nextUp')}</h3>
        <ol data-testid="next-up">
          {next.length === 0 ? (
            <li className="qb-empty qb-empty-next">{t('board.noneWaiting')}</li>
          ) : (
            next.map((ticket) => {
              const { primary, ticket: number } = lines(ticket, names);
              return (
                <li key={ticket.display_ticket}>
                  <span className="qb-primary">{primary}</span>
                  {number ? <span className="qb-tk">{number}</span> : null}
                </li>
              );
            })
          )}
        </ol>
      </div>
    </section>
  );
}

/** The freshest call, large. The queue lists below still carry it for screen readers. */
function CallHero({ ticket, names }: { ticket: Ticket; names: boolean }) {
  const { t } = useTranslation('display');
  const { primary, ticket: number } = lines(ticket, names);
  return (
    <div className="qb-hero" aria-hidden="true" data-testid="call-hero">
      <p className="qb-label qb-eyebrow">
        <span className="qb-dot" />
        {t('board.nowCalling')}
      </p>
      <p className="qb-primary">{primary}</p>
      <p className="qb-sub">
        {number ? <span className="qb-tk">{number}</span> : null}
        {ticket.counter_label ? (
          <span className="qb-where">
            {t('board.arrow')} {ticket.counter_label}
          </span>
        ) : null}
      </p>
    </div>
  );
}

/** Of the calls highlighted now, the latest one. */
function freshestCall(queues: readonly Queue[], highlighted: ReadonlySet<string>) {
  let latest: Ticket | null = null;
  for (const ticket of queues.flatMap((q) => q.now_serving ?? [])) {
    if (!highlighted.has(callKey(ticket))) continue;
    if (!latest || (ticket.called_at ?? '') > (latest.called_at ?? '')) latest = ticket;
  }
  return latest;
}

/** Calls that arrived since the board first had data, each kept for HIGHLIGHT_MS. */
function useHighlights(snapshot: Snapshot | null | undefined): ReadonlySet<string> {
  const seen = useRef<Set<string> | null>(null);
  const [until, setUntil] = useState<ReadonlyMap<string, number>>(new Map());
  const now = useNow(1_000);

  useEffect(() => {
    if (!snapshot) return;
    const keys = (snapshot.queues ?? []).flatMap((q) => (q.now_serving ?? []).map(callKey));
    const fresh = newCalls(seen.current, keys);
    seen.current = new Set([...(seen.current ?? []), ...keys]);
    if (fresh.length === 0) return;
    const expires = Date.now() + HIGHLIGHT_MS;
    setUntil((prev) => new Map([...prev, ...fresh.map((k) => [k, expires] as const)]));
  }, [snapshot]);

  return new Set([...until].filter(([, expires]) => expires > now).map(([key]) => key));
}
