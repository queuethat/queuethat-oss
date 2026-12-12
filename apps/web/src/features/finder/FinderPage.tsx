import { formatEta, type Translate } from '@qm/domain';
import { Badge, Button, Card, Input, LinkButton, Skeleton } from '@qm/ui';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from '../../lib/live.ts';
import { useNow } from '../../lib/now.ts';
import { useTranslation } from '../../lib/translation.tsx';
import { localWhen } from '../guest/hours.ts';
import {
  directoryQuery,
  fetchLive,
  LIVE_IDS,
  LIVE_POLL_MS,
  type FinderLocation,
  type LocationLive,
} from './api.ts';
import {
  byDistance,
  directionsUrl,
  distanceUnit,
  formatDistance,
  matchText,
  type Point,
} from './distance.ts';

/** Cards shown before "Show more"; live status is asked only for cards on screen. */
const PAGE = 10;

type Geo = 'idle' | 'asking' | 'on' | 'denied';

/**
 * `/find/:orgSlug` (#142): an organization's locations, nearest first when the guest shares their
 * position, filtered by typed city, postcode or name. The position stays in this browser (plan D-a):
 * distance is computed here and never sent. Each card shows open state, wait and next slot from
 * the database (api.get_org_live) and hands off to the existing join and booking pages.
 */
export function FinderPage({ orgSlug }: { orgSlug: string }) {
  const { t, i18n } = useTranslation('guest-finder');
  const navigate = useNavigate();
  const directory = useQuery(directoryQuery(orgSlug));
  const [here, setHere] = useState<Point | null>(null);
  const [geo, setGeo] = useState<Geo>('idle');
  const [text, setText] = useState('');
  // The list filters as the guest types; the live read waits for a pause, so typing is not a burst of calls.
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const [shown, setShown] = useState(PAGE);
  const search = useRef<HTMLInputElement>(null);

  const locations = directory.data?.locations;
  const only = locations?.length === 1 ? locations[0] : undefined;
  useEffect(() => {
    // One location: the finder adds nothing, so go straight to its join page.
    if (only)
      void navigate({ to: '/q/$locationSlug', params: { locationSlug: only.slug }, replace: true });
  }, [only, navigate]);

  const list = useMemo(
    () => byDistance(matchText(locations ?? [], text), here),
    [locations, text, here],
  );
  const visible = list.slice(0, shown);
  const settledIds = useMemo(
    () =>
      byDistance(matchText(locations ?? [], settled), here)
        .slice(0, Math.min(shown, LIVE_IDS))
        .map((l) => l.id),
    [locations, settled, here, shown],
  );
  // Sorted in the key: re-sorting the same cards (sharing a position) reuses the answer.
  const ids = useMemo(() => [...settledIds].sort(), [settledIds]);
  const live = useLiveQuery({
    topic: null,
    queryKey: ['finder', 'live', orgSlug, ids],
    queryFn: () => fetchLive(orgSlug, ids),
    pollMs: () => LIVE_POLL_MS,
    enabled: ids.length > 0,
  });

  const locate = () => {
    if (!navigator.geolocation) {
      setGeo('denied');
      return;
    }
    setGeo('asking');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setHere({ lat: coords.latitude, lng: coords.longitude });
        setGeo('on');
        setShown(PAGE);
      },
      () => {
        setGeo('denied');
        search.current?.focus();
      },
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 300_000 },
    );
  };

  if (directory.isPending || only) {
    return (
      <div className="p-4">
        <Skeleton label={t('finder.loading')} rows={4} />
      </div>
    );
  }
  if (directory.isError) {
    return (
      <Card className="m-4">
        <h1 className="text-xl font-semibold">
          {directory.error.message === 'not_found' ? t('finder.notFound') : t('finder.failed')}
        </h1>
      </Card>
    );
  }

  const org = directory.data;
  return (
    <div className="flex flex-col gap-4 p-4">
      <header className="flex items-center gap-3">
        {org.logo_url ? (
          <img src={org.logo_url} alt="" className="size-12 rounded object-contain" />
        ) : null}
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{org.org_name}</h1>
          <p className="text-muted">{t('finder.subtitle')}</p>
        </div>
      </header>

      <Card className="flex flex-col gap-3">
        <Button
          variant={geo === 'on' ? 'secondary' : 'primary'}
          onClick={locate}
          disabled={geo === 'asking'}
        >
          {geo === 'asking' ? t('finder.locating') : t('finder.useLocation')}
        </Button>
        {geo === 'denied' ? <p role="alert">{t('finder.locationOff')}</p> : null}
        <Input
          ref={search}
          label={t('finder.search')}
          hint={t('finder.searchHint')}
          type="search"
          autoComplete="postal-code"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setShown(PAGE);
          }}
        />
        <p className="text-xs text-muted">{t('finder.privacy')}</p>
      </Card>

      <p role="status" aria-live="polite" className="font-medium">
        {list.length === 0
          ? text.trim() === ''
            ? t('finder.none')
            : t('finder.noMatch')
          : geo === 'on'
            ? t('finder.countNearest', { count: list.length })
            : t('finder.count', { count: list.length })}
      </p>

      <ul className="flex flex-col gap-3" data-testid="finder-list">
        {visible.map((l) => (
          <li key={l.id}>
            <LocationCard
              location={l}
              km={l.km}
              live={live.data?.get(l.id)}
              liveLoaded={!!live.data}
              locale={i18n.language}
            />
          </li>
        ))}
      </ul>
      {list.length > shown ? (
        <Button variant="secondary" onClick={() => setShown((n) => n + PAGE)}>
          {t('finder.showMore', { count: Math.min(PAGE, list.length - shown) })}
        </Button>
      ) : null}
    </div>
  );
}

function LocationCard({
  location: l,
  km,
  live,
  liveLoaded,
  locale,
}: {
  location: FinderLocation;
  km: number | null;
  live: LocationLive | undefined;
  liveLoaded: boolean;
  locale: string;
}) {
  const { t, i18n } = useTranslation('guest-finder');
  const now = useNow(30_000);
  const when = (iso: string) => {
    const { time, day } = localWhen(iso, now, l.tz, locale);
    return day ? t('finder.dayTime', { day, time }) : time;
  };
  const address = [l.address, l.city, l.region, l.postal_code].filter(Boolean).join(', ');

  let open: string | null = null;
  if (live) {
    if (live.open_now)
      open = live.next_change_at
        ? t('finder.openUntil', { time: when(live.next_change_at) })
        : t('finder.open');
    else
      open = live.next_change_at
        ? t('finder.opensAt', { when: when(live.next_change_at) })
        : t('finder.closed');
  }
  const wait = live
    ? live.accepting
      ? [
          formatEta(
            live.eta_state,
            live.eta_low,
            live.eta_high,
            i18n.getFixedT(null, 'eta') as Translate,
          ),
          (live.waiting_count ?? 0) > 0
            ? t('finder.waiting', { count: live.waiting_count ?? 0 })
            : null,
        ]
          .filter(Boolean)
          .join(', ')
      : l.joinable && live.open_now
        ? live.not_accepting_reason === 'full' || live.not_accepting_reason === 'online_full'
          ? t('finder.full')
          : t('finder.notJoining')
        : null
    : null;
  const slot =
    l.bookable && live
      ? live.next_slot_at
        ? t('finder.nextSlot', { when: when(live.next_slot_at) })
        : t('finder.noSlots')
      : null;

  return (
    <Card className="flex flex-col gap-2" data-testid="finder-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="text-lg font-semibold">{l.name}</h2>
        {km !== null ? (
          <Badge tone="neutral">
            {t('finder.away', {
              distance: formatDistance(km, distanceUnit(l.country_code, locale), locale),
            })}
          </Badge>
        ) : null}
      </div>
      {address ? <p className="text-muted">{address}</p> : null}
      {live ? (
        <div className="flex flex-col gap-1" data-testid="finder-live">
          <p className="font-medium">{open}</p>
          {wait ? <p>{wait}</p> : null}
          {slot ? <p>{slot}</p> : null}
        </div>
      ) : liveLoaded ? null : (
        <Skeleton label={t('finder.loadingLive')} rows={2} />
      )}
      <div className="flex flex-wrap gap-2">
        {l.joinable ? (
          <LinkButton
            render={(p) => (
              <Link
                to="/q/$locationSlug"
                params={{ locationSlug: l.slug }}
                aria-label={t('finder.joinAt', { name: l.name })}
                {...p}
              />
            )}
          >
            {t('finder.join')}
          </LinkButton>
        ) : null}
        {l.bookable ? (
          <LinkButton
            variant={l.joinable ? 'secondary' : 'primary'}
            render={(p) => (
              <Link
                to="/b/$locationSlug"
                params={{ locationSlug: l.slug }}
                aria-label={t('finder.bookAt', { name: l.name })}
                {...p}
              />
            )}
          >
            {t('finder.book')}
          </LinkButton>
        ) : null}
        <LinkButton
          variant="secondary"
          href={directionsUrl(l, navigator.userAgent)}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={t('finder.directionsTo', { name: l.name })}
        >
          {t('finder.directions')}
        </LinkButton>
      </div>
    </Card>
  );
}
