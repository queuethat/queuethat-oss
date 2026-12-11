import { useDeliveryWarnings, useTextStates } from './messages/api.ts';
import { errorCode, formatLocalTime } from '@qm/domain';
import { useCallback, useMemo, useRef, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import type { CountryCode } from '@qm/ui/phone';
import {
  Badge,
  BigButton,
  Button,
  Card,
  ConnectionIndicator,
  EmptyState,
  Select,
  Sheet,
  Skeleton,
  Tabs,
  useToast,
} from '@qm/ui';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from '../../lib/translation.tsx';
import { useConnectionState } from '../../lib/live.ts';
import { useNow } from '../../lib/now.ts';
import { JobsBoard } from './jobs/JobsBoard.tsx';
import { useJobVisits } from './jobs/api.ts';
import { useStatusLabels } from '../../lib/statusLabels.ts';
import { membersQuery } from '../admin/team/api.ts';
import { useSession } from '../auth/api.ts';
import { useCurrentLocation, useCurrentOrg } from '../auth/current.ts';
import { ExtensionSlot } from '../../extensions/ExtensionSlot.tsx';
import {
  countersQuery,
  useCallNext,
  useMyPermissions,
  permittedActions,
  useConsoleQueues,
  useCallOrder,
  useDayHours,
  useLocationOpenState,
  useAssignVisit,
  useConsoleVisits,
  useDoneVisits,
  useBlockVisit,
  useGuestBadges,
  useMoveVisit,
  useTransferVisit,
  useAdvanceJourney,
  useUndo,
  useUpdateNotes,
  useVisitAction,
  type ConsoleQueue,
  type ConsoleVisit,
  type VisitAction,
  type VisitRow,
} from './api.ts';
import { chooseCounter, useMyCounter } from './counter.ts';
import { Broadcast } from './broadcast/BroadcastDialog.tsx';
import { WaitOverride } from './wait-override/WaitOverride.tsx';
import { OpenCloseNudge } from './OpenCloseNudge.tsx';
import { QueueControls } from './QueueControls.tsx';
import { ScanDialog } from './scan/ScanDialog.tsx';
import { Timeline } from './timeline/Timeline.tsx';
import { ServingReminders } from './serving-reminder/ServingReminders.tsx';
import { useServingReminders } from './serving-reminder/useServingReminders.ts';
import { SoundAlerts } from './SoundAlerts.tsx';
import { VisitList, VisitListError, type ConfirmRequest } from './VisitList.tsx';
import { ConsoleSearch } from './search/ConsoleSearch.tsx';
import { applyFilters, isFiltering, useFilters } from './search/filters.ts';
import { assigneeLabel, type AssignTargets, type OnAssign } from './assign/AssignDialog.tsx';
import type { OnPriority } from './priority/PriorityDialog.tsx';
import { activeClassesQuery, useSetVisitPriority } from '../admin/priority/api.ts';
import type { OnTransfer } from './transfer/TransferDialog.tsx';
import type { OnSaveNotes } from './detail/VisitDetail.tsx';
import { DoneToday } from './history/DoneToday.tsx';
import { PresenceBar, useMyPresence } from './presence/PresenceBar.tsx';
import { AddGuest } from './AddGuest.tsx';
import { OfflinePanel } from './offline/OfflinePanel.tsx';
import {
  isQueued,
  type QueuedRow,
  useOfflineActions,
  useOfflineReplay,
  useOnline,
} from './offline/queue.ts';
import { ConsoleHints } from './hints/ConsoleHints.tsx';
import { ShortcutHelp } from './shortcuts/ShortcutHelp.tsx';
import { useShortcutsEnabled } from './shortcuts/preference.ts';
import { useShortcuts } from './shortcuts/useShortcuts.ts';
import { TodayPanel } from '../appointments/TodayPanel.tsx';
import { useLiveScreenActivity } from '../auth/SessionLimits.tsx';
import { useWakeLock } from '../display/useWakeLock.ts';
import { myLinesQuery } from './lines/api.ts';
import { callableCount, inCallOrder, lineVisits } from './lines/lines.ts';
import { LinesToggle, useLineView } from './lines/LinesBoard.tsx';
import { haptic } from '../../lib/haptics.ts';
import { useIsTabletWide, useIsTouchLayout, useIsWide } from '../../lib/viewport.ts';
import { VisitDetail } from './detail/VisitDetail.tsx';
import { TouchAppMarker } from './phone/TouchAppMarker.tsx';
import { TabletSidebar } from './phone/TabletSidebar.tsx';
import { GestureGuide } from './phone/GestureGuide.tsx';
import { PhoneHeader, type HeaderLine } from './phone/PhoneHeader.tsx';
import { gestureGuideSeen, markGestureGuideSeen } from './hints/store.ts';
import { PhoneScreen, PhoneTabs } from './phone/PhoneTabs.tsx';
import { PullToRefresh, useRefresh } from './phone/PullToRefresh.tsx';
import { TABBAR_HEIGHT, type PhoneTab } from './phone/tabs.ts';

/** Roles that may block a guest (the database enforces the same ladder). */
const MANAGER_ROLES: string[] = ['manager', 'admin', 'owner'];

const PANEL_ID = 'console-queue';
const VIEWS = ['queue', 'timeline'] as const;

/** Actions whose result toast reads "Started A004." and so on; call has its own copy. */
type DoneAction = Exclude<VisitAction, 'call' | 'cancel' | 'expire'>;

/**
 * The staff console shell (C1, #58): queue tabs, this device's counter and whether the screen is
 * live. `queueId` comes from the address (`?queue=`), so a reload or a bookmark keeps the tab.
 */
export function ConsolePage({
  queueId,
  onQueueChange,
  tab = 'queue',
  onTab,
}: {
  queueId: string | undefined;
  onQueueChange: (queueId: string) => void;
  /** Phone tab (U2, #212); wider screens show everything on one page and ignore it. */
  tab?: PhoneTab;
  onTab?: (tab: PhoneTab) => void;
}) {
  // A counter tablet watching the line isn't idle (see useLiveScreenActivity).
  useLiveScreenActivity();
  // ...and a sleeping counter tablet would miss new joiners, so keep the screen on.
  useWakeLock();
  const { t } = useTranslation('staff');
  const phone = useIsTouchLayout();
  const tabletWide = useIsTabletWide();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  // Where the touch layout's selected row draws its guest sheet (the right-hand pane).
  const [paneEl, setPaneEl] = useState<HTMLElement | null>(null);
  // Landscape tablets and wider keep the selected guest open beside the line.
  const wide = useIsWide();
  const { location } = useCurrentLocation();
  const statusLabels = useStatusLabels(location?.id);
  const jobs = useJobVisits(location?.id);
  const queues = useConsoleQueues(location?.id);
  const openState = useLocationOpenState(location?.id);
  const dayHours = useDayHours(location?.id);
  const rawVisits = useConsoleVisits(location?.id);
  const offline = useOfflineActions();
  const online = useOnline();
  useOfflineReplay();
  // A visit with a stored action shows as pending and takes no further action until it replays:
  // its next action would carry a version the replay is about to change.
  const pendingIds = new Set(offline.actions.map((a) => a.visitId).filter((id) => id !== null));
  // A custom role can withhold calling and removing; the buttons for them disappear (4-RBAC2).
  const permissions = useMyPermissions(location?.org_id, location?.id).data;
  const mayCall = !permissions || permissions.includes('visits.call');
  const visits =
    pendingIds.size === 0 && !permissions
      ? rawVisits
      : {
          ...rawVisits,
          data: rawVisits.data?.map((v) =>
            pendingIds.has(v.id)
              ? { ...v, actions: [] }
              : { ...v, actions: permittedActions(v.actions, permissions) },
          ),
        };
  const done = useDoneVisits(location?.id);
  const [filters, setFilters] = useFilters(location?.id);
  const blockVisit = useBlockVisit();
  const org = useCurrentOrg();
  const reminders = useServingReminders(visits.data, queues.data);
  const deliveryWarnings = useDeliveryWarnings(location?.id);
  const textStates = useTextStates(location?.id);
  const badges = useGuestBadges((visits.data ?? []).map((v) => v.id));
  // Tags come from the installed extension, if any; without one the rows show none.
  const [guestTags, setGuestTags] = useState<Map<string, string[]>>();
  const guestIds = useMemo(
    () => [...new Set((visits.data ?? []).flatMap((v) => (v.guestId ? [v.guestId] : [])))].sort(),
    [visits.data],
  );
  const counters = useQuery({ ...countersQuery(location?.id ?? ''), enabled: !!location });
  const myCounter = useMyCounter(location?.id, counters.data ?? []);
  const onBreak = useMyPresence(location?.id)?.status === 'break';
  const connection = useConnectionState();
  // The database says until when; the page only stops showing it once that time has passed.
  const now = useNow(15_000);
  const [scanning, setScanning] = useState(false);
  const [view, setView] = useState<'queue' | 'timeline'>('queue');
  // Phone: search sits under the title, hidden until a pull or the Search icon reveals it.
  const [searchShown, setSearchShown] = useState(false);
  const { refreshing, refresh } = useRefresh();
  const showSearch = () => {
    // Render it now, inside the tap, so iOS raises the keyboard on focus.
    flushSync(() => {
      setView('queue');
      setSearchShown(true);
    });
    const field = document.querySelector<HTMLElement>('[data-shortcut="search"]');
    field?.scrollIntoView({ block: 'center' });
    field?.focus();
  };
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  // Phones fold the counter, status and sound controls away until asked for.
  const [barOpen, setBarOpen] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const clearConfirmRequest = useCallback(() => setConfirmRequest(null), []);
  const [shortcutsOn, setShortcutsOn] = useShortcutsEnabled();
  // The newest undoable event this screen produced, for the U shortcut.
  const lastUndo = useRef<{ eventId: number; ticket: string } | null>(null);
  const pausedUntil = (q: ConsoleQueue) =>
    q.onlineJoinsPausedUntil && Date.parse(q.onlineJoinsPausedUntil) > now
      ? new Date(q.onlineJoinsPausedUntil)
      : null;
  const waitingCount = (id: string) =>
    visits.data?.filter((v) => v.queueId === id && v.status === 'waiting').length ?? 0;
  const toast = useToast();
  const callNext = useCallNext();
  const visitAction = useVisitAction();
  const undo = useUndo();
  const moveVisit = useMoveVisit();
  const updateNotes = useUpdateNotes();
  const transferVisit = useTransferVisit();
  const advanceJourney = useAdvanceJourney();
  const assignVisit = useAssignVisit();
  const setPriority = useSetVisitPriority();
  const priorityClasses = useQuery({
    ...activeClassesQuery(location?.id ?? ''),
    enabled: !!location,
  });
  const userId = useSession().data?.user.id;
  const members = useQuery({ ...membersQuery(location?.org_id ?? ''), enabled: !!location });
  const myLines = useQuery({ ...myLinesQuery(location?.org_id ?? ''), enabled: !!location });
  // Without ?queue=, a provider (M6) opens on their own line.
  const currentQueue = () =>
    queues.data?.find((q) => q.id === queueId) ??
    queues.data?.find((q) => q.kind === 'provider' && myLines.data?.queueIds?.includes(q.id)) ??
    queues.data?.[0];
  const lines = useLineView(queues.data ?? [], myLines.data);
  // Who Call next takes, in order, from the database (S-3): the list and the "Next" mark follow it.
  const callOrder = useCallOrder(location?.id, currentQueue()?.id, myCounter);
  // A provider line also reaches its pool (M4), so either having someone enables Call next.
  const nobodyToCall = (q: ConsoleQueue) => callableCount(q, visits.data ?? []) === 0;
  // Lines Call next for me can reach: every line of the location but drop-off/pickup boards.
  const callableLines = (queues.data ?? []).filter((q) => q.kind !== 'jobs').length;
  const callNextOn = (id: string, mode: 'queue' | 'for_me' = 'queue') =>
    callNext.mutate(
      { queueId: id, counterId: myCounter, mode },
      { onSuccess: (row) => announce('call', row), onError: failed },
    );
  // Every action answers with what happened and an Undo for 10 s (S-6); the database decides
  // whether the undo still applies.
  const announce = (action: VisitAction, row: VisitRow | QueuedRow | null) => {
    if (isQueued(row)) {
      return toast.show({ message: t('console.offline.saved', { ticket: row.display_ticket }) });
    }
    if (!row?.display_ticket) return toast.show({ message: t('console.nobodyWaiting') });
    const ticket = row.display_ticket;
    const counter = counters.data?.find((c) => c.id === myCounter)?.label;
    const message =
      action === 'call'
        ? counter
          ? t('console.calledTo', { ticket, counter })
          : t('console.called', { ticket })
        : t(`console.done.${action as DoneAction}`, { ticket });
    const eventId = row.last_event_id;
    if (eventId == null) return toast.show({ message, tone: 'success' });
    lastUndo.current = { eventId, ticket };
    toast.undo(message, () =>
      undo.mutate(eventId, {
        onSuccess: () => toast.show({ message: t('console.undone', { ticket }) }),
        onError: (error) =>
          toast.show(
            errorCode(error) === 'undo_not_allowed'
              ? { message: t('console.undoTooLate', { ticket }) }
              : errorCode(error) === 'org_suspended'
                ? { message: t('console.suspended'), tone: 'danger' }
                : { message: t('console.actionFailed'), tone: 'danger' },
          ),
      }),
    );
  };
  const saveNotes: OnSaveNotes = (visit, notes, tags) =>
    updateNotes.mutateAsync({ visit, notes, tags }).then(
      () => {
        toast.show({
          message: t('console.detail.saved', { ticket: visit.ticket }),
          tone: 'success',
        });
        return true;
      },
      (error) => {
        failed(error);
        return false;
      },
    );
  const transfer: OnTransfer = (visit, toQueueId, toServiceId) =>
    transferVisit.mutateAsync({ visit, toQueueId, toServiceId }).then(
      (row) => {
        const to = queues.data?.find((q) => q.id === toQueueId)?.name ?? '';
        const message = t('console.transfer.done', {
          ticket: row.display_ticket ?? visit.ticket,
          queue: to,
        });
        if (row.last_event_id == null) toast.show({ message, tone: 'success' });
        else
          toast.undo(message, () =>
            undo.mutate(row.last_event_id!, {
              onSuccess: () =>
                toast.show({ message: t('console.undone', { ticket: visit.ticket }) }),
              onError: () =>
                toast.show({ message: t('console.undoTooLate', { ticket: visit.ticket }) }),
            }),
          );
        return true;
      },
      (error) => {
        if (errorCode(error) === 'queue_not_accepting') {
          toast.show({ message: t('console.transfer.notAccepting'), tone: 'danger' });
        } else failed(error);
        return false;
      },
    );
  const advance = (visit: ConsoleVisit) =>
    advanceJourney.mutateAsync({ visit }).then((row) => {
      const to = queues.data?.find((q) => q.id === row.queue_id)?.name ?? '';
      const message = t('console.journey.done', { ticket: visit.ticket, queue: to });
      lastUndo.current =
        row.last_event_id == null ? null : { eventId: row.last_event_id, ticket: visit.ticket };
      if (row.last_event_id == null) toast.show({ message, tone: 'success' });
      else
        toast.undo(message, () =>
          undo.mutate(row.last_event_id!, {
            onSuccess: () => toast.show({ message: t('console.undone', { ticket: visit.ticket }) }),
            onError: () =>
              toast.show({ message: t('console.undoTooLate', { ticket: visit.ticket }) }),
          }),
        );
    }, failed);
  // People who can take a guest here: members of this location (null location list = all of them).
  const assignTargets: AssignTargets = {
    counters: counters.data ?? [],
    staff: (members.data ?? [])
      .filter(
        (m) => m.userId && (m.locationIds === null || m.locationIds.includes(location?.id ?? '')),
      )
      .map((m) => ({
        userId: m.userId!,
        name: m.displayName ?? m.email?.split('@')[0] ?? t('console.assign.someone'),
      })),
  };
  const assign: OnAssign = (visit, counterId, staffUserId) =>
    assignVisit.mutateAsync({ visit, counterId, staffUserId }).then(
      () => {
        toast.show({
          message:
            counterId || staffUserId
              ? t('console.assign.done', {
                  ticket: visit.ticket,
                  who: assigneeLabel(
                    { assignedStaffId: staffUserId, assignedCounterId: counterId },
                    assignTargets,
                    t('console.assign.someone'),
                  ),
                })
              : t('console.assign.cleared', { ticket: visit.ticket }),
          tone: 'success',
        });
        return true;
      },
      (error) => {
        // The person or counter doesn't cover this guest, or left: the database says not_found.
        toast.show(
          errorCode(error) === 'not_found'
            ? { message: t('console.assign.notCovered'), tone: 'danger' }
            : errorCode(error) === 'stale_visit'
              ? { message: t('console.stale') }
              : { message: t('console.actionFailed'), tone: 'danger' },
        );
        return false;
      },
    );
  const onPriority: OnPriority = (visit, classId) =>
    setPriority.mutateAsync({ visitId: visit.id, classId, version: visit.version }).then(
      () => {
        toast.show({
          message: classId
            ? t('console.priority.done', {
                ticket: visit.ticket,
                name: priorityClasses.data?.find((c) => c.id === classId)?.name ?? '',
              })
            : t('console.priority.cleared', { ticket: visit.ticket }),
          tone: 'success',
        });
        return true;
      },
      (error) => {
        toast.show(
          errorCode(error) === 'stale_visit'
            ? { message: t('console.stale') }
            : { message: t('console.priority.failed'), tone: 'danger' },
        );
        return false;
      },
    );
  const announceMove = (ticket: string, eventId: number) =>
    toast.undo(t('console.reorder.moved', { ticket }), () =>
      undo.mutate(eventId, {
        onSuccess: () => toast.show({ message: t('console.undone', { ticket }) }),
        onError: () => toast.show({ message: t('console.undoTooLate', { ticket }) }),
      }),
    );
  // stale_visit: another tablet got there first; the list has refetched, so say so calmly.
  const failed = (error: unknown) => {
    haptic('error');
    toast.show(
      errorCode(error) === 'stale_visit'
        ? { message: t('console.stale') }
        : errorCode(error) === 'org_suspended'
          ? { message: t('console.suspended'), tone: 'danger' }
          : { message: t('console.actionFailed'), tone: 'danger' },
    );
  };

  useShortcuts(shortcutsOn, (command) => {
    const current = currentQueue();
    if (!location || !current || view !== 'queue') return;
    const inView = applyFilters(
      (visits.data ?? []).filter((v) => v.queueId === current.id),
      filters,
      { userId, counterId: myCounter },
    );
    // On-screen order: called, then serving, then waiting.
    const ordered = ['called', 'serving', 'waiting'].flatMap((s) =>
      inView.filter((v) => v.status === s),
    );
    const selected = ordered.find((v) => v.id === selectedId);
    const act = (action: VisitAction) => {
      // The row's own allowed_actions decide; an illegal key press does nothing.
      if (!selected?.actions.includes(action) || visitAction.isPending) return;
      visitAction
        .mutateAsync({ visit: selected, action, counterId: myCounter })
        .then((row) => announce(action, row), failed);
    };
    const confirmFor = (action: 'no_show' | 'remove') => {
      if (!selected?.actions.includes(action)) return;
      // Asks the row to open its normal confirmation; the shortcut never acts on its own.
      setConfirmRequest({ id: selected.id, action });
    };
    const step = (by: 1 | -1) => {
      if (ordered.length === 0) return;
      const at = selected ? ordered.indexOf(selected) : -1;
      const next = ordered[Math.min(ordered.length - 1, Math.max(0, at + by))];
      if (next) setSelectedId(next.id);
    };
    const click = (selector: string) => document.querySelector<HTMLElement>(selector)?.click();
    switch (command) {
      case 'callNext':
        if (mayCall && online && !nobodyToCall(current) && !callNext.isPending)
          callNextOn(current.id);
        return;
      case 'selectNext':
        return step(1);
      case 'selectPrevious':
        return step(-1);
      case 'start':
        return act('start');
      case 'complete':
        return act('complete');
      case 'recall':
        return act('recall');
      case 'noShow':
        return confirmFor('no_show');
      case 'remove':
        return confirmFor('remove');
      case 'undo': {
        const last = lastUndo.current;
        if (!last) return;
        lastUndo.current = null;
        undo.mutate(last.eventId, {
          onSuccess: () => toast.show({ message: t('console.undone', { ticket: last.ticket }) }),
          onError: () => toast.show({ message: t('console.undoTooLate', { ticket: last.ticket }) }),
        });
        return;
      }
      case 'addGuest':
        return click('[data-shortcut="add-guest"]');
      case 'search':
        if (phone && onTab) return showSearch();
        return document.querySelector<HTMLElement>('[data-shortcut="search"]')?.focus();
      case 'help':
        return setHelpOpen(true);
    }
  });

  if (!location || !queues.data || !counters.data) {
    return (
      <Skeleton label={t('console.loading')} rows={5} className="mx-auto my-6 max-w-3xl px-4" />
    );
  }
  // On a phone with tabs, the header row replaces the title bar, line tabs and view buttons.
  const phoneApp = phone && !!onTab;
  // Landscape tablet: a sidebar of lines and tabs takes the place of the bottom tab bar.
  const sidebar = phoneApp && tabletWide;
  // Until a counter is chosen the phone shows the settings, so the first visit can pick one.
  const barShown = phoneApp ? !myCounter : barOpen || !myCounter;
  const queue = currentQueue();
  const inQueue = inCallOrder(lineVisits(queue, visits.data ?? []), callOrder.data);
  const nextId = [...(callOrder.data ?? [])].find(([, rank]) => rank === 1)?.[0] ?? null;
  const nextName = nextId ? (inQueue.find((v) => v.id === nextId)?.name ?? null) : null;
  const waitingIn = waitingCount;

  // Lines are tabs only; the open line stays listed even when the "My lines" view hides it.
  const tabQueues = lines.shown.some((q) => q.id === queue?.id)
    ? lines.shown
    : queues.data.filter((q) => q.id === queue?.id || lines.shown.includes(q));
  const pool = queue?.pullsFrom ? queues.data.find((q) => q.id === queue.pullsFrom) : undefined;
  // Pool guests listed on a provider line say where they wait (#80); reordering stays per line.
  const lineOf = pool ? (v: ConsoleVisit) => (v.queueId === pool.id ? pool.name : null) : undefined;
  const mixed = !!pool && inQueue.some((v) => v.queueId === pool.id && v.status === 'waiting');

  // Phones show one tab at a time: the queue's own parts hide (they stay mounted, so live data and
  // the chime keep running) and the phone screens, marked data-phone-screen, show instead.
  const selectedVisit = (visits.data ?? []).find((v) => v.id === selectedId);
  const onOtherTab = phoneApp && tab !== 'queue';
  const search = (
    <ConsoleSearch
      locationId={location.id}
      timeZone={location.tz}
      services={[...new Set([...inQueue.map((v) => v.service), ...filters.services])].filter(
        (x): x is string => !!x,
      )}
      tags={[...new Set([...inQueue.flatMap((v) => v.tags), ...filters.tags])]}
      filters={filters}
      onFilters={setFilters}
      onSaveNotes={saveNotes}
      compact={phoneApp}
      shown={tab === 'queue'}
      onClose={() => setSearchShown(false)}
    />
  );
  const timelineEl = (
    <Timeline
      visits={visits.data ?? []}
      timeZone={location.tz}
      now={now}
      day={dayHours.data ?? null}
      busy={visitAction.isPending ? visitAction.variables.visit.id : null}
      onCheckIn={(visit) =>
        void visitAction
          .mutateAsync({ visit, action: 'check_in', counterId: myCounter })
          .then((row) => announce('check_in', row), failed)
      }
    />
  );
  const reachableHere =
    visits.data?.filter(
      (v) => queue && v.queueId === queue.id && (v.status === 'waiting' || v.status === 'called'),
    ).length ?? 0;
  const renderTools = (rows: boolean) =>
    queue ? (
      rows ? (
        <QueueControls
          key={queue.id}
          rows
          queue={queue}
          locationId={location.id}
          lines={queues.data}
          openState={openState.data}
          tz={location.tz}
          disabled={!online}
        >
          <WaitOverride
            key={`wait-${queue.id}`}
            row
            part="action"
            queue={queue}
            timeZone={location.tz}
          />
          <Broadcast key={`broadcast-${queue.id}`} row queue={queue} reachable={reachableHere} />
        </QueueControls>
      ) : (
        <>
          <QueueControls
            key={queue.id}
            queue={queue}
            locationId={location.id}
            lines={queues.data}
            openState={openState.data}
            tz={location.tz}
            disabled={!online}
          />
          <WaitOverride
            key={`wait-${queue.id}`}
            part="action"
            queue={queue}
            timeZone={location.tz}
          />
          <Broadcast key={`broadcast-${queue.id}`} queue={queue} reachable={reachableHere} />
        </>
      )
    ) : null;
  const headerLine = (q: ConsoleQueue): HeaderLine => ({
    id: q.id,
    name: q.name,
    waiting: waitingIn(q.id),
    state:
      q.manualState !== 'open'
        ? t(`console.state.${q.manualState}`)
        : pausedUntil(q)
          ? t('console.state.onlineFull')
          : null,
  });
  return (
    <div
      className={`flex flex-col gap-3${wide ? ' pr-[25rem]' : ''}${sidebar ? ' pl-60' : ''}${onOtherTab ? ' [&>:not([data-phone-screen])]:hidden' : ''}`}
      style={
        phoneApp
          ? ({
              '--tabbar-h': sidebar
                ? '0px'
                : `calc(${TABBAR_HEIGHT} + env(safe-area-inset-bottom))`,
            } as CSSProperties)
          : undefined
      }
    >
      {phoneApp ? <TouchAppMarker /> : null}
      <ExtensionSlot name="console.guestTags" props={{ guestIds, onTags: setGuestTags }} />
      <OpenCloseNudge
        tz={location.tz}
        lines={queues.data}
        openState={openState.data}
        disabled={!online}
      />
      {phoneApp ? (
        <PhoneHeader
          line={queue ? headerLine(queue) : undefined}
          lines={tabQueues.map(headerLine)}
          onLine={onQueueChange}
          linesView={lines.canSwitch ? lines.view : null}
          onLinesView={lines.setChoice}
          connection={connection}
          onScan={() => setScanning(true)}
          onSearch={showSearch}
          onRefresh={refresh}
          onTools={() => setToolsOpen(true)}
        />
      ) : null}
      {phoneApp && (searchShown || isFiltering(filters)) && queue && view === 'queue'
        ? search
        : null}
      <PullToRefresh
        enabled={phoneApp && tab !== 'more'}
        refreshing={refreshing}
        onRefresh={refresh}
        onSearch={tab === 'queue' && queue ? () => setSearchShown(true) : undefined}
      />
      <div
        className="grid grid-cols-2 items-end gap-x-3 gap-y-2 sm:flex sm:flex-wrap sm:gap-x-4"
        data-testid="console-bar"
      >
        {phoneApp ? null : (
          <>
            <div className="col-span-2 flex items-center gap-3 sm:col-auto">
              <h1 className="text-xl font-bold">{t('console.title')}</h1>
              <ConnectionIndicator
                state={connection}
                label={t(`console.connection.${connection}`)}
              />
            </div>
            <Button variant="secondary" onClick={() => setScanning(true)}>
              {t('console.scan.open')}
            </Button>
            <Button
              variant="secondary"
              className="sm:hidden"
              aria-expanded={barShown}
              aria-controls="console-bar-more"
              onClick={() => setBarOpen(!barShown)}
            >
              {t('console.bar.more')}
            </Button>
          </>
        )}
        {/* On a phone these settings fold away: they rarely change, and the line must stay on screen. */}
        <div id="console-bar-more" className={`${barShown ? 'contents' : 'hidden'} sm:contents`}>
          <div className="w-full sm:w-48">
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
              {counters.data.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          </div>
          {/* With no desk chosen a phone shows only the desk picker; the status control stays mounted. */}
          <div className={phoneApp && !myCounter ? 'hidden' : 'contents'}>
            <PresenceBar
              locationId={location.id}
              counterId={myCounter ?? null}
              counterLabels={new Map((counters.data ?? []).map((c) => [c.id, c.label]))}
            />
          </div>
          <SoundAlerts visits={visits.data} reminderIds={reminders.overdue.map((o) => o.id)} />
        </div>
        <div
          role="group"
          aria-label={t('console.timeline.view')}
          className={`${phoneApp ? 'hidden ' : ''}col-span-2 flex gap-2 sm:col-auto sm:ml-auto`}
        >
          {VIEWS.map((id) => (
            <Button
              key={id}
              variant={view === id ? 'primary' : 'secondary'}
              aria-pressed={view === id}
              onClick={() => setView(id)}
            >
              {t(id === 'queue' ? 'console.timeline.queueTab' : 'console.timeline.tab')}
            </Button>
          ))}
        </div>
      </div>
      <ConsoleHints
        onDismissed={() => {
          // The first-run tips are gone: on a phone, show the gestures once.
          if (phoneApp && !gestureGuideSeen()) {
            markGestureGuideSeen();
            setGuideOpen(true);
          }
        }}
      />

      <ShortcutHelp
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        enabled={shortcutsOn}
        onEnabled={setShortcutsOn}
      />
      <ScanDialog
        open={scanning}
        onClose={() => setScanning(false)}
        locationId={location.id}
        visits={visits.data ?? []}
        busy={visitAction.isPending ? visitAction.variables.visit.id : null}
        onAction={(visit, action) =>
          visitAction
            .mutateAsync({ visit, action, counterId: myCounter })
            .then((row) => announce(action, row), failed)
        }
      />

      <div className="contents">
        {view === 'timeline' ? (
          timelineEl
        ) : queue ? (
          <>
            {phoneApp ? null : (
              <LinesToggle
                view={lines.view}
                canSwitch={lines.canSwitch}
                onChoose={lines.setChoice}
              />
            )}
            {phoneApp ? null : (
              <Tabs
                label={t('console.queues')}
                panelId={PANEL_ID}
                value={queue.id}
                onChange={onQueueChange}
                items={tabQueues.map((q) => ({
                  id: q.id,
                  label: q.name,
                  extra: (
                    <>
                      {visits.data ? (
                        <Badge aria-label={t('console.waitingCount', { count: waitingIn(q.id) })}>
                          {waitingIn(q.id)}
                        </Badge>
                      ) : null}
                      {q.manualState === 'open' ? null : (
                        <Badge tone="warning">{t(`console.state.${q.manualState}`)}</Badge>
                      )}
                      {q.manualState === 'open' && pausedUntil(q) ? (
                        <Badge tone="warning">{t('console.state.onlineFull')}</Badge>
                      ) : null}
                    </>
                  ),
                }))}
              />
            )}
            <div
              id={PANEL_ID}
              role={phoneApp ? undefined : 'tabpanel'}
              aria-labelledby={phoneApp ? undefined : `tab-${queue.id}`}
              className={phoneApp ? 'pb-32' : 'max-sm:pb-32'}
            >
              {offline.available ? null : (
                <Card role="alert" className="mb-4 bg-warning-soft text-warning-strong">
                  {t('console.offline.unavailable')}
                </Card>
              )}
              <OfflinePanel visits={visits.data ?? []} />
              {online ? null : (
                <Card role="status" className="mb-4 bg-warning-soft text-warning-strong">
                  {t('console.offline.needsConnection')}
                </Card>
              )}
              <OnlineJoinsPaused until={pausedUntil(queue)} timeZone={location.tz} />
              <WaitOverride
                key={`wait-banner-${queue.id}`}
                part="banner"
                queue={queue}
                timeZone={location.tz}
              />
              {queue.kind === 'jobs' ? (
                <>
                  <div
                    className="mb-3 grid gap-3 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-[var(--tabbar-h,0px)] max-sm:z-10 max-sm:mb-0 max-sm:border-t max-sm:border-border max-sm:bg-bg max-sm:p-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
                    data-testid="call-dock"
                  >
                    <AddGuest
                      queue={queue}
                      country={(location.country_code as CountryCode | null) ?? 'US'}
                      priorityClasses={priorityClasses.data}
                    />
                  </div>
                  {jobs.data ? (
                    <JobsBoard
                      statusLabels={statusLabels}
                      jobs={jobs.data.filter((j) => j.queueId === queue.id)}
                    />
                  ) : jobs.isError ? (
                    <VisitListError onRetry={() => void jobs.refetch()} />
                  ) : (
                    <Skeleton label={t('console.loadingList')} rows={4} />
                  )}
                </>
              ) : (
                <>
                  {/* On a phone the dock is pinned to the bottom edge and names who Call next takes
                  (the database's ranking), so a tap is never blind. */}
                  <div
                    className={`mb-3 grid grid-cols-[2fr_1fr] gap-3 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-[var(--tabbar-h,0px)] max-sm:z-10 max-sm:mb-0 max-sm:border-t max-sm:border-border max-sm:bg-bg max-sm:p-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]${
                      phoneApp
                        ? ` fixed bottom-[var(--tabbar-h,0px)] z-10 mb-0 border-t border-border bg-bg p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] ${sidebar ? 'left-60 right-[25rem]' : 'inset-x-0'}`
                        : ''
                    }`}
                    data-testid="call-dock"
                  >
                    {mayCall ? (
                      <BigButton
                        disabled={nobodyToCall(queue) || !online || onBreak}
                        loading={callNext.isPending}
                        loadingLabel={t('console.calling')}
                        onClick={() => callNextOn(queue.id)}
                      >
                        {nextName
                          ? t('console.callNextNamed', { name: nextName })
                          : t('console.callNext')}
                      </BigButton>
                    ) : null}
                    {onBreak && <p className="col-span-2 text-sm">{t('presence.callDisabled')}</p>}
                    <AddGuest
                      queue={queue}
                      country={(location.country_code as CountryCode | null) ?? 'US'}
                      priorityClasses={priorityClasses.data}
                    />
                  </div>
                  {/* #280: with more than one line, the database picks across all the lines this
                  person and counter can serve. */}
                  {mayCall && callableLines > 1 ? (
                    <Button
                      variant="secondary"
                      className="mb-3 w-full"
                      data-testid="call-next-for-me"
                      disabled={!online || onBreak || callNext.isPending}
                      onClick={() => callNextOn(queue.id, 'for_me')}
                    >
                      {t('console.callNextForMe')}
                    </Button>
                  ) : null}
                  {pool && waitingIn(queue.id) === 0 && !nobodyToCall(queue) ? (
                    <p className="mb-3 text-sm">
                      {t('console.lines.fromPool', { pool: pool.name })}
                    </p>
                  ) : null}
                  <ServingReminders
                    overdue={reminders.overdue}
                    visits={inQueue}
                    busy={visitAction.isPending ? visitAction.variables.visit.id : null}
                    onSnooze={reminders.snooze}
                    onComplete={(visit) =>
                      void visitAction
                        .mutateAsync({ visit, action: 'complete', counterId: myCounter })
                        .then((row) => announce('complete', row), failed)
                    }
                  />
                  {/* A failed refresh hides the list while online, so nobody acts on stale guests; offline
                  the last list stays, because actions queue on the device (U4, #216). */}
                  {visits.data && !(visits.isError && online) ? (
                    <VisitList
                      statusLabels={statusLabels}
                      confirmRequest={confirmRequest}
                      onConfirmRequest={clearConfirmRequest}
                      selectedId={selectedId}
                      onSelect={setSelectedId}
                      paneOpen={wide}
                      paneTarget={paneEl}
                      pendingIds={pendingIds}
                      visits={applyFilters(inQueue, filters, { userId, counterId: myCounter })}
                      nextId={nextId}
                      timeZone={location.tz}
                      busy={visitAction.isPending ? visitAction.variables.visit.id : null}
                      badges={badges.data}
                      deliveryWarnings={deliveryWarnings}
                      textStates={textStates}
                      guestTags={guestTags}
                      onBlock={
                        org && MANAGER_ROLES.includes(org.role)
                          ? (visit, reason, days) =>
                              blockVisit
                                .mutateAsync({ visit, reason, days })
                                .then(() =>
                                  visitAction.mutateAsync({
                                    visit,
                                    action: 'remove',
                                    counterId: myCounter,
                                    reason,
                                  }),
                                )
                                .then(
                                  (row) => announce('remove', row),
                                  (error: unknown) =>
                                    errorCode(error) === 'invalid_input'
                                      ? toast.show({
                                          message: t('console.block.nothing'),
                                          tone: 'danger',
                                        })
                                      : failed(error),
                                )
                          : undefined
                      }
                      lineOf={lineOf}
                      // Resolves either way, so a confirm dialog closes; failures show as a toast.
                      // Optimistic order is not worth the risk: the list is live and the move is fast.
                      // Off while pool guests are listed: a move only reorders within one line.
                      onMove={
                        mixed
                          ? undefined
                          : (visit, afterId) =>
                              moveVisit.mutateAsync({ visit, afterId }).then((row) => {
                                // A no-op (already there) has no event to undo.
                                if (row?.last_event_id != null)
                                  announceMove(visit.ticket, row.last_event_id);
                              }, failed)
                      }
                      onSaveNotes={saveNotes}
                      onTransfer={transfer}
                      onAdvance={advance}
                      onAssign={assign}
                      assignTargets={assignTargets}
                      onPriority={onPriority}
                      priorityClasses={priorityClasses.data}
                      queues={queues.data}
                      onAction={(visit, action, reason) =>
                        visitAction
                          .mutateAsync({ visit, action, counterId: myCounter, reason })
                          .then((row) => announce(action, row), failed)
                      }
                    />
                  ) : visits.isError ? (
                    <VisitListError onRetry={() => void visits.refetch()} />
                  ) : (
                    <Skeleton label={t('console.loadingList')} rows={4} />
                  )}
                </>
              )}
              {phoneApp ? null : search}
              {phoneApp ? null : <DoneToday visits={done.data ?? []} timeZone={location.tz} />}
              {phoneApp ? null : (
                <section aria-labelledby="queue-tools" className="mt-8">
                  <h2 id="queue-tools" className="mb-3 text-lg font-semibold">
                    {t('console.toolsTitle')}
                  </h2>
                  {renderTools(false)}
                </section>
              )}
            </div>
          </>
        ) : (
          <EmptyState title={t('console.noQueues')} />
        )}
      </div>
      {phone ? null : <TodayPanel locationId={location.id} tz={location.tz} />}
      {wide ? (
        <aside
          aria-label={t('console.pane.label')}
          data-testid="guest-pane"
          className={`fixed bottom-4 right-4 z-10 w-96 overflow-y-auto rounded-card border border-border bg-surface shadow-lg ${phoneApp ? 'top-4 p-0 pt-4' : 'top-24 p-5'}`}
        >
          {/* The touch layout fills this from the selected row, so the pane shows the same guest sheet as a phone. */}
          {phoneApp ? <div ref={setPaneEl} /> : null}
          {selectedVisit && !phoneApp ? (
            <VisitDetail
              key={selectedVisit.id}
              inline
              open
              visit={selectedVisit}
              suggestions={[]}
              onClose={() => setSelectedId(null)}
              onSave={saveNotes}
            />
          ) : selectedVisit ? null : (
            <p className="text-muted">{t('console.pane.empty')}</p>
          )}
        </aside>
      ) : null}
      {phoneApp ? (
        // data-phone-screen: other tabs hide every direct child without it, and a sheet must stay available there.
        <div data-phone-screen className="contents">
          <GestureGuide open={guideOpen} onOpenChange={setGuideOpen} />
          <Sheet
            open={toolsOpen && !!queue}
            onOpenChange={setToolsOpen}
            title={t('console.toolsTitle')}
            detents={['half', 'full']}
            initial="half"
            resizeLabel={t('console.phone.sheetResize')}
            closeLabel={t('console.phone.sheetClose')}
          >
            {renderTools(true)}
          </Sheet>
        </div>
      ) : null}
      {phone && onTab ? (
        <>
          <PhoneScreen
            tab={tab}
            location={location}
            visits={visits.data ?? []}
            counters={counters.data ?? []}
            myCounter={myCounter ?? null}
            onSaveNotes={saveNotes}
            reminderIds={reminders.overdue.map((o) => o.id)}
            timeline={timelineEl}
            onShowGuide={() => setGuideOpen(true)}
            done={
              <DoneToday
                visits={done.data ?? []}
                timeZone={location.tz}
                emptyLabel={t('console.phone.doneEmpty')}
              />
            }
          />
          {sidebar ? (
            <TabletSidebar
              tab={tab}
              onTab={onTab}
              lines={tabQueues.map(headerLine)}
              lineId={queue?.id}
              onLine={onQueueChange}
            />
          ) : (
            <PhoneTabs tab={tab} onTab={onTab} />
          )}
        </>
      ) : null}
    </div>
  );
}

/**
 * #492: the queue reached its hourly online-join ceiling, so guests on the poster are sent to
 * the desk until `until`. Staff add them here meanwhile.
 */
function OnlineJoinsPaused({ until, timeZone }: { until: Date | null; timeZone: string }) {
  const { t, i18n } = useTranslation('staff');
  if (!until) return null;
  const time = formatLocalTime(until, timeZone, i18n.language);
  return (
    <Card role="status" className="mb-4 bg-warning-soft text-warning-strong">
      {t('console.onlineJoinsPaused', { time })}
    </Card>
  );
}
