import { formatLocalTime, resolveStatusLabel } from '@qm/domain';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Icon,
  Input,
  LinkButton,
  Menu,
  StatusPill,
  iconBell,
  iconCheck,
  iconEllipsis,
  iconRefresh,
  iconX,
  type MenuItem,
} from '@qm/ui';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../../lib/translation.tsx';
import { useNow } from '../../lib/now.ts';
import { useIsTouchLayout } from '../../lib/viewport.ts';
import { ScreenEmpty } from '../../components/ScreenEmpty.tsx';
import { DueSoon } from './DueSoon.tsx';
import { ShareLine } from './ShareLine.tsx';
import { HistoryDrawer } from './history/HistoryDrawer.tsx';
import { TransferDialog, type OnTransfer } from './transfer/TransferDialog.tsx';
import {
  AssignDialog,
  assigneeLabel,
  type AssignTargets,
  type OnAssign,
} from './assign/AssignDialog.tsx';
import { PriorityDialog, type OnPriority } from './priority/PriorityDialog.tsx';
import type { PriorityClass } from '../admin/priority/api.ts';
import { DeliveryWarning, TextBadge } from './messages/Messages.tsx';
import type { TextState } from './messages/api.ts';
import { ChatBadge } from './chat/Unread.tsx';
import {
  RowTags,
  VisitDetail,
  type OnSaveNotes,
  type PhoneSheetProps,
} from './detail/VisitDetail.tsx';
import { GuestLine, RemoveAndBlock } from './RemoveAndBlock.tsx';
import { afterIdForMove } from './reorder/position.ts';
import { forwardAction, panelWidth, useSwipeEnabled } from './swipe/swipe.ts';
import { useRowSwipe } from './swipe/useRowSwipe.ts';
import { fitMenu } from './swipe/fitMenu.ts';
import { SortableRow, SortableWaiting } from './reorder/SortableWaiting.tsx';
import {
  type ActiveState,
  type BlockDuration,
  type ConsoleQueue,
  type ConsoleVisit,
  type GuestBadge,
  type VisitAction,
} from './api.ts';

/**
 * The row actions this console offers; a row shows those it allows. One is the row's button
 * (`mainAction`); the rest sit in its overflow menu, in this order.
 */
const PRIMARY_ACTIONS = [
  'check_in',
  'call',
  'recall',
  'start',
  'complete',
  'requeue',
  'reinstate',
] as const satisfies readonly VisitAction[];
/** Destructive actions live only in the overflow menu and always confirm first (S-19, I-9). */
const DESTRUCTIVE_ACTIONS = ['no_show', 'remove'] as const satisfies readonly VisitAction[];

/** The order a visit usually moves through the day: the first allowed one is the row's main action. */
const MAIN_ORDER = [
  'check_in',
  'call',
  'start',
  'complete',
  'reinstate',
  'requeue',
  'recall',
] as const satisfies readonly VisitAction[];

/** The one action a row draws as primary; none when "send on" to the next queue takes that place. */
export function mainAction<A extends VisitAction>(
  actions: readonly A[],
  journeyStep = false,
): A | null {
  if (journeyStep) return null;
  return (MAIN_ORDER.find((a) => actions.includes(a as A)) as A | undefined) ?? null;
}

/** Runs an action; a returned promise keeps a confirm dialog busy until it settles. */
export type OnVisitAction = (
  visit: ConsoleVisit,
  action: VisitAction,
  reason?: string,
) => void | Promise<unknown>;

/** Puts a waiting visit just after `afterId` (null = first); resolves when the call settles. */
export type OnVisitMove = (visit: ConsoleVisit, afterId: string | null) => void | Promise<unknown>;

/** The dialog a row has open, if any; each is opened from its overflow menu. */
type RowDialog =
  'detail' | 'history' | 'priority' | 'assign' | 'transfer' | 'no_show' | 'remove' | 'block' | null;

/** Asks one row to open its no-show or remove confirmation: what the keyboard shortcuts send. */
export interface ConfirmRequest {
  id: string;
  action: (typeof DESTRUCTIVE_ACTIONS)[number];
}

/** Minutes since `iso`, never negative (a tablet's clock can run behind the server's). */
export function minutesSince(iso: string, now: number): number {
  return Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
}

interface Section {
  key: ActiveState | 'later';
  state: ActiveState;
  later: boolean;
}

/** The list's sections: expected guests split into appointments and those who joined for later. */
/**
 * On screen, guests already called or being served sit above the waiting line, so a guest who was
 * just called never drops out of sight below a long queue (D-3).
 */
const SECTION_ORDER: readonly ActiveState[] = [
  'called',
  'serving',
  'waiting',
  'expected',
  'no_show',
];
const SECTIONS = SECTION_ORDER.flatMap((state): Section[] =>
  state === 'expected'
    ? [
        { key: 'expected', state, later: false },
        { key: 'later', state, later: true },
      ]
    : [{ key: state, state, later: false }],
);

/**
 * One queue's waiting, called and serving sections (C2, #59), in the order the database keeps.
 * Each row offers the actions its `allowed_actions` include (C3, #60); `busy` is the visit whose
 * action is in flight.
 */
export function VisitList({
  statusLabels,
  visits,
  onAction,
  onMove,
  onSaveNotes,
  onTransfer,
  onAdvance,
  queues = [],
  onAssign,
  assignTargets,
  onPriority,
  priorityClasses,
  timeZone,
  busy,
  badges,
  guestTags,
  onBlock,
  lineOf,
  nextId,
  selectedId,
  onSelect,
  paneOpen = false,
  paneTarget = null,
  pendingIds,
  deliveryWarnings,
  textStates,
  confirmRequest,
  onConfirmRequest,
}: {
  /** The location's own words for visit states (#273); defaults when absent. */
  statusLabels?: unknown;
  /** Opens the confirmation for a row's no-show or remove (keyboard shortcuts); cleared by `onConfirmRequest`. */
  confirmRequest?: ConfirmRequest | null;
  onConfirmRequest?: () => void;
  /** Visits whose latest `called` message failed to reach the guest (N-12). */
  deliveryWarnings?: Set<string>;
  /** Whether each guest can receive texts (3-CG10), by visit id. */
  textStates?: Map<string, TextState>;
  /** Visits with an offline action waiting to replay (S-12). */
  pendingIds?: Set<string | null>;
  /** The row the keyboard shortcuts act on (S-10). */
  selectedId?: string | null;
  /** Tapping a guest's name selects the row (the landscape guest pane shows it). */
  onSelect?: (id: string) => void;
  /** The guest pane is on screen, so a name tap selects instead of opening a dialog. */
  paneOpen?: boolean;
  /** Where the selected row draws its guest sheet, when the pane is the touch layout's. */
  paneTarget?: HTMLElement | null;
  visits: ConsoleVisit[];
  /** The location's zone, for appointment times. */
  timeZone?: string;
  onAction?: OnVisitAction;
  /** Makes the waiting section reorderable (#135): drag, or the row's move buttons. */
  onMove?: OnVisitMove;
  /** Enables the details sheet (notes and tags) on every row. */
  onSaveNotes?: OnSaveNotes;
  /** Enables Transfer on waiting rows (S-5); `queues` are the targets. */
  onTransfer?: OnTransfer;
  /** Q-12: sends a serving guest to the next step of their journey. */
  onAdvance?: (visit: ConsoleVisit) => void | Promise<unknown>;
  queues?: ConsoleQueue[];
  /** Enables Assign on waiting rows and the "For ..." badge (Q-18). */
  onAssign?: OnAssign;
  assignTargets?: AssignTargets;
  /** Enables Priority on waiting rows and the class badge (Q-10). */
  onPriority?: OnPriority;
  priorityClasses?: PriorityClass[];
  busy?: string | null;
  /** Repeat guests by visit id (2P-CRM4); absent or empty shows no badges. */
  badges?: Map<string, GuestBadge>;
  /** Guest tag names by guest id (2B-C2); absent shows no chips. */
  guestTags?: Map<string, string[]>;
  /** Managers only (2P-PRV6): remove the visit and block who joined. */
  onBlock?: (visit: ConsoleVisit, reason: string, days: BlockDuration) => Promise<unknown>;
  /** The line a row waits in when it is not the tab's own (#80), such as the pool; null for own rows. */
  lineOf?: (visit: ConsoleVisit) => string | null;
  /** The waiting guest Call next takes, as the database ranks it (S-3); marked "Next". */
  nextId?: string | null;
}) {
  const { t } = useTranslation('staff');
  const now = useNow(30_000);
  // Reordering is occasional, so its drag handle and move buttons stay hidden until asked for.
  const [reordering, setReordering] = useState(false);
  const groups = groupTickets(visits);
  const suggestions = tagSuggestions(visits);
  const groupWith = (v: ConsoleVisit) =>
    v.groupKey ? (groups.get(v.groupKey)?.filter((x) => x !== v.ticket) ?? []) : [];
  // On a phone, called and serving guests share one "Now" heading above the line (slice 2).
  const isPhone = useIsTouchLayout();
  const nowCount = visits.filter((v) => v.status === 'called' || v.status === 'serving').length;
  return (
    <div className="flex flex-col gap-4">
      <DueSoon visits={visits} now={now} timeZone={timeZone ?? 'UTC'} />
      {isPhone && nowCount > 0 ? (
        <h2 className="-mb-3 text-sm font-semibold tracking-wide text-muted uppercase">
          {t('console.section.now')}
        </h2>
      ) : null}
      {SECTIONS.map(({ key, state, later }) => {
        const rows = visits.filter(
          (v) => v.status === state && (state !== 'expected' || (v.arriveAfter !== null) === later),
        );
        // Guests who joined for later get a section of their own, shown only while there are some.
        if (later && rows.length === 0) return null;
        // Called and serving guests are pinned above the line only while there are some.
        if ((state === 'called' || state === 'serving') && rows.length === 0) return null;
        // A phone shows appointments and no-shows only when there are some (slice 2 review).
        if (isPhone && (state === 'expected' || state === 'no_show') && rows.length === 0)
          return null;
        return (
          <section key={key} aria-labelledby={`section-${key}`} data-testid={`section-${key}`}>
            <div
              className={`flex items-center justify-between gap-3${isPhone && (state === 'called' || state === 'serving') ? '' : ' mb-2'}`}
            >
              <h2
                id={`section-${key}`}
                className={
                  isPhone && (state === 'called' || state === 'serving')
                    ? 'sr-only'
                    : 'text-lg font-semibold'
                }
              >
                {t(`console.section.${key}`, { count: rows.length })}
              </h2>
              {state === 'waiting' && onMove && rows.length > 1 ? (
                <Button
                  variant="secondary"
                  aria-pressed={reordering}
                  onClick={() => setReordering(!reordering)}
                >
                  {t(reordering ? 'console.reorder.done' : 'console.reorder.toggle')}
                </Button>
              ) : null}
            </div>
            {rows.length === 0 ? (
              state === 'waiting' && visits.length === 0 ? (
                <ScreenEmpty kind="console" action={<ShareLine />} />
              ) : (
                <p className="text-muted">{t(`console.empty.${key}`)}</p>
              )
            ) : (
              <>
                {state === 'waiting' && onMove && reordering ? (
                  <SortableWaiting
                    ids={rows.map((v) => v.id)}
                    labelOf={(id) => rows.find((v) => v.id === id)?.ticket ?? ''}
                    onMove={(id, toIndex) => {
                      const target = afterIdForMove(
                        rows.map((v) => v.id),
                        id,
                        toIndex,
                      );
                      const visit = rows.find((v) => v.id === id);
                      if (target && visit) void onMove(visit, target.afterId);
                    }}
                  >
                    {rows.map((v, index) => (
                      <SortableRow
                        key={v.id}
                        id={v.id}
                        gripLabel={t('console.reorder.grip', { ticket: v.ticket })}
                        gripText={t('console.reorder.gripGlyph')}
                      >
                        {(sort) => (
                          <Row
                            statusLabels={statusLabels}
                            visit={v}
                            selected={selectedId === v.id}
                            onSelect={onSelect}
                            paneOpen={paneOpen}
                            paneTarget={paneTarget}
                            pending={pendingIds?.has(v.id) ?? false}
                            state={state}
                            now={now}
                            onAction={onAction}
                            busy={busy === v.id}
                            badge={badges?.get(v.id)}
                            deliveryWarning={deliveryWarnings?.has(v.id)}
                            textState={textStates?.get(v.id)}
                            tags={v.guestId ? guestTags?.get(v.guestId) : undefined}
                            suggestions={suggestions}
                            onSaveNotes={onSaveNotes}
                            onTransfer={onTransfer}
                            onAdvance={onAdvance}
                            onAssign={onAssign}
                            assignTargets={assignTargets}
                            onPriority={onPriority}
                            priorityClasses={priorityClasses}
                            queues={queues}
                            timeZone={timeZone}
                            onBlock={onBlock}
                            groupWith={groupWith(v)}
                            line={lineOf?.(v) ?? null}
                            nextUp={nextId === v.id}
                            confirmRequest={confirmRequest?.id === v.id ? confirmRequest : null}
                            onConfirmRequest={onConfirmRequest}
                            sort={sort}
                            move={{
                              index,
                              total: rows.length,
                              to: (toIndex) => {
                                const target = afterIdForMove(
                                  rows.map((r) => r.id),
                                  v.id,
                                  toIndex,
                                );
                                if (target) void onMove(v, target.afterId);
                              },
                            }}
                          />
                        )}
                      </SortableRow>
                    ))}
                  </SortableWaiting>
                ) : (
                  <ol className="flex flex-col gap-2">
                    {rows.map((v) => (
                      <li key={v.id} data-testid="visit">
                        <Row
                          statusLabels={statusLabels}
                          visit={v}
                          selected={selectedId === v.id}
                          onSelect={onSelect}
                          paneOpen={paneOpen}
                          paneTarget={paneTarget}
                          pending={pendingIds?.has(v.id) ?? false}
                          state={state}
                          now={now}
                          onAction={onAction}
                          busy={busy === v.id}
                          badge={badges?.get(v.id)}
                          deliveryWarning={deliveryWarnings?.has(v.id)}
                          textState={textStates?.get(v.id)}
                          tags={v.guestId ? guestTags?.get(v.guestId) : undefined}
                          suggestions={suggestions}
                          onSaveNotes={onSaveNotes}
                          onTransfer={onTransfer}
                          onAdvance={onAdvance}
                          onAssign={onAssign}
                          assignTargets={assignTargets}
                          onPriority={onPriority}
                          priorityClasses={priorityClasses}
                          queues={queues}
                          timeZone={timeZone}
                          onBlock={onBlock}
                          groupWith={groupWith(v)}
                          line={lineOf?.(v) ?? null}
                          nextUp={nextId === v.id}
                          confirmRequest={confirmRequest?.id === v.id ? confirmRequest : null}
                          onConfirmRequest={onConfirmRequest}
                        />
                      </li>
                    ))}
                  </ol>
                )}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Row({
  visit,
  selected = false,
  onSelect,
  paneOpen = false,
  paneTarget = null,
  pending = false,
  state,
  now,
  onAction,
  busy,
  badge,
  deliveryWarning = false,
  textState,
  tags,
  suggestions = [],
  onSaveNotes,
  onTransfer,
  onAdvance,
  queues = [],
  onAssign,
  assignTargets,
  onPriority,
  priorityClasses,
  timeZone,
  onBlock,
  groupWith = [],
  line = null,
  nextUp = false,
  confirmRequest,
  onConfirmRequest,
  sort,
  move,
  statusLabels,
}: {
  /** The location's own words for visit states (#273). */
  statusLabels?: unknown;
  confirmRequest?: ConfirmRequest | null;
  onConfirmRequest?: () => void;
  selected?: boolean;
  onSelect?: (id: string) => void;
  paneOpen?: boolean;
  paneTarget?: HTMLElement | null;
  pending?: boolean;
  deliveryWarning?: boolean;
  timeZone?: string;
  /** Set on reorderable rows: the drag binding, and the button alternatives to dragging. */
  sort?: { grip: ReactNode; dragging: boolean };
  move?: { index: number; total: number; to: (index: number) => void };
  /** Tickets of the other visits that joined together with this one. */
  groupWith?: string[];
  /** Set when the row waits in another line than the tab's, such as the pool (#80). */
  line?: string | null;
  /** This guest is who Call next takes (S-3). */
  nextUp?: boolean;
  visit: ConsoleVisit;
  state: ActiveState;
  now: number;
  onAction?: OnVisitAction;
  busy: boolean;
  badge?: GuestBadge;
  textState?: TextState;
  tags?: string[];
  suggestions?: string[];
  onSaveNotes?: OnSaveNotes;
  onTransfer?: OnTransfer;
  /** Q-12: sends a serving guest to the next step of their journey. */
  onAdvance?: (visit: ConsoleVisit) => void | Promise<unknown>;
  queues?: ConsoleQueue[];
  onAssign?: OnAssign;
  assignTargets?: AssignTargets;
  /** Enables Priority on waiting rows and the class badge (Q-10). */
  onPriority?: OnPriority;
  priorityClasses?: PriorityClass[];
  onBlock?: (visit: ConsoleVisit, reason: string, days: BlockDuration) => Promise<unknown>;
}) {
  const { t } = useTranslation('staff');
  const [opened, setDialog] = useState<RowDialog>(null);
  // A shortcut's request shows its dialog until it closes; the menu opens the rest.
  const dialog: RowDialog = opened ?? confirmRequest?.action ?? null;
  const closeDialog = () => {
    setDialog(null);
    onConfirmRequest?.();
  };
  const priorityClass = priorityClasses?.find((c) => c.id === visit.priorityClassId);
  const assignee = assignTargets
    ? assigneeLabel(visit, assignTargets, t('console.assign.someone'))
    : null;
  const allowed = <A extends VisitAction>(list: readonly A[]): A[] =>
    onAction ? list.filter((a) => visit.actions.includes(a)) : [];
  const primary = allowed(PRIMARY_ACTIONS);
  const destructive = allowed(DESTRUCTIVE_ACTIONS);
  const journeyStep = Boolean(
    onAdvance &&
    visit.status === 'serving' &&
    visit.journeyNextQueueId &&
    visit.actions.includes('complete'),
  );
  const main = mainAction(primary, journeyStep);
  const minutes = minutesSince(visit.since, now);
  const { i18n } = useTranslation('staff');
  const calledLabel = resolveStatusLabel(
    statusLabels,
    'called',
    i18n.language,
    t('console.status.called'),
  );
  const arrival = state === 'expected' ? arrivalState(visit, now) : null;
  const queueName = queues.find((q) => q.id === visit.journeyNextQueueId)?.name ?? '';
  // A number-only line (#278) never has a name: say so instead of "No name given".
  const nameless = t(
    queues.find((q) => q.id === visit.queueId)?.anonymousTickets
      ? 'console.numberOnly'
      : 'console.noName',
  );
  const call = (action: VisitAction) => () => void onAction?.(visit, action);
  // A phone row is calm: ticket, name, one line and the wait (slice 2). Its next step moves into
  // the menu (first item), a right swipe and Call next; called and serving guests keep buttons.
  const isPhone = useIsTouchLayout();
  const compact = isPhone && !journeyStep && state !== 'called' && state !== 'serving';
  // Called: a two-line card (name and ticket, then status), buttons below. Serving: a quiet row.
  const nowCard = isPhone && state === 'called';
  const nowRow = isPhone && (state === 'called' || state === 'serving');
  const since =
    state === 'expected'
      ? t('console.expectedAt', {
          time: formatLocalTime(new Date(visit.since), timeZone ?? 'UTC', i18n.language),
        })
      : minutes === 0
        ? t(`console.since.${state}Now`)
        : t(`console.since.${state}`, { count: minutes });
  // One button per row: the guest's next step. Everything else waits in the overflow menu, so
  // Remove never sits beside Call (DS-24).
  const mainButton =
    onAdvance && journeyStep ? (
      <Button
        loading={busy}
        className="md:min-h-target-big"
        aria-label={t('console.journey.sendLabel', { ticket: visit.ticket, queue: queueName })}
        onClick={() => void onAdvance(visit)}
      >
        {t('console.journey.send', { queue: queueName })}
      </Button>
    ) : main && !compact ? (
      <Button
        // One filled button per view: a serving guest's Done is quiet on a phone.
        variant={isPhone && state === 'serving' ? 'secondary' : 'primary'}
        loading={busy}
        className={`md:min-h-target-big${nowCard ? ' touch-app:order-4 touch-app:flex-1' : ''}`}
        aria-label={t(`console.actionLabel.${main}`, { ticket: visit.ticket })}
        onClick={call(main)}
      >
        {t(`console.action.${main}`)}
      </Button>
    ) : null;
  const menuItems: MenuItem[] = [
    ...primary
      .filter((action) => compact || action !== main)
      .map((action) => ({
        id: action,
        label: t(`console.action.${action}`),
        onSelect: call(action),
      })),
    ...(onSaveNotes
      ? [
          {
            id: 'detail',
            label: t('console.detail.openLabel'),
            onSelect: () => setDialog('detail'),
          },
        ]
      : []),
    ...(timeZone
      ? [{ id: 'history', label: t('console.history.open'), onSelect: () => setDialog('history') }]
      : []),
    ...(onPriority && priorityClasses && priorityClasses.length > 0 && visit.status === 'waiting'
      ? [
          {
            id: 'priority',
            label: t('console.priority.open'),
            onSelect: () => setDialog('priority'),
          },
        ]
      : []),
    ...(onAssign && assignTargets && visit.status === 'waiting'
      ? [{ id: 'assign', label: t('console.assign.open'), onSelect: () => setDialog('assign') }]
      : []),
    ...(onTransfer && visit.status === 'waiting'
      ? [
          {
            id: 'transfer',
            label: t('console.transfer.open'),
            onSelect: () => setDialog('transfer'),
          },
        ]
      : []),
    ...destructive.map((action) => ({
      id: action,
      label: t(`console.action.${action}`),
      onSelect: () => setDialog(action),
    })),
    ...(onAction && onBlock && visit.actions.includes('remove')
      ? [{ id: 'block', label: t('console.block.trigger'), onSelect: () => setDialog('block') }]
      : []),
  ];
  // Swipe right = the guest's next step, left = leaving, hold = this menu (iPhone redesign
  // slice 2). Each is a shortcut to a control that stays on screen; the database's
  // `allowed_actions` decide what each may do. Touch only, so a mouse drag never acts.
  const [swipeOn] = useSwipeEnabled();
  const forward = onAction ? forwardAction(visit.actions) : null;
  const canNoShow = destructive.includes('no_show');
  const caps = { forward: forward !== null, noShow: canNoShow, more: menuItems.length > 0 };
  const menuSlot = useRef<HTMLSpanElement>(null);
  const openMenu = () => {
    const trigger = menuSlot.current?.querySelector<HTMLButtonElement>('button[aria-haspopup]');
    if (trigger && trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
  };
  const {
    ref: swipeRef,
    offset,
    dragging,
    handlers: swipeHandlers,
    close: closeSwipe,
  } = useRowSwipe({
    swipe: Boolean(swipeOn && onAction && !sort && !pending),
    hold: Boolean(onAction && !sort && menuItems.length > 0),
    caps,
    onForward: () => forward && void onAction?.(visit, forward),
    onNoShow: () => void onAction?.(visit, 'no_show'),
    onHold: openMenu,
  });
  const quietMenu = isPhone && swipeOn && Boolean(onAction) && !sort;
  // However the menu opens (hold, More, the button), keep it above the dock.
  const hasMenu = menuItems.length > 0;
  useEffect(() => {
    const slot = menuSlot.current;
    if (!slot || !hasMenu) return;
    const observer = new MutationObserver(() => {
      const menu = slot.querySelector<HTMLElement>('[role="menu"]');
      if (menu && !menu.dataset.fitted) {
        menu.dataset.fitted = 'true';
        fitMenu(menu);
      }
    });
    observer.observe(slot, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [hasMenu]);
  // One flag on a phone row, the most urgent: text failed, late, booked, priority, then tags.
  const flag = isPhone
    ? phoneFlag({
        deliveryWarning,
        late: arrival === 'late',
        booked: visit.source === 'appointment' && state !== 'expected',
        priority: Boolean(priorityClass),
        tagged: (tags?.length ?? 0) > 0 || visit.tags.length > 0,
      })
    : null;
  const flagClass = (key: PhoneFlag) => (flag && flag !== key ? 'touch-app:hidden' : '');
  // On a calm phone row the one flag sits under the wait, on the right (as drawn); the other
  // flags stay in the name column, hidden, and wait in the guest sheet. Called and serving rows
  // keep the flag with the name.
  const moved = isPhone && !nowRow;
  const inName = {
    deliveryWarning: !(moved && flag === 'deliveryWarning'),
    late: !(moved && flag === 'late'),
    booked: !(moved && flag === 'booked'),
    priority: !(moved && flag === 'priority'),
    tagged: !(moved && flag === 'tagged'),
  };
  const flagBadge = (key: PhoneFlag): ReactNode => {
    switch (key) {
      case 'deliveryWarning':
        return <DeliveryWarning />;
      case 'late':
        return (
          <Badge tone="warning" data-testid="arrival-badge">
            {t('console.arrival.late')}
          </Badge>
        );
      case 'booked':
        return (
          <Badge tone="info" data-testid="appointment-badge">
            {t('console.appointment.badge')}
          </Badge>
        );
      case 'priority':
        return (
          <Badge tone="info" data-testid="priority-badge">
            {t('console.priority.badge', { name: priorityClass?.name ?? '' })}
          </Badge>
        );
      case 'tagged':
        return (
          <span className="flex flex-wrap justify-end gap-1">
            {tags?.map((n) => (
              <Badge key={n} tone="info" data-testid="guest-tag-chip">
                {n}
              </Badge>
            ))}
            <RowTags visit={visit} />
          </span>
        );
    }
  };
  const recall =
    isPhone && visit.status === 'called' && main !== 'recall' && primary.includes('recall');
  const sheetProps: PhoneSheetProps = {
    statusLine: [
      since,
      visit.service,
      visit.partySize > 1 ? t('console.party', { count: visit.partySize }) : null,
    ]
      .filter(Boolean)
      .join(' · '),
    forward,
    busy,
    onForward: () => {
      closeDialog();
      if (forward) void onAction?.(visit, forward);
    },
    onMove: onTransfer && visit.status === 'waiting' ? () => setDialog('transfer') : undefined,
    moreItems: menuItems.filter((i) => !SHEET_OWNED.has(i.id) && i.id !== forward),
    leaving: destructive.filter(
      (a): a is 'no_show' | 'remove' => a === 'no_show' || a === 'remove',
    ),
    onLeave: (action) => setDialog(action),
    textState,
  };
  // The touch layout draws the selected guest inline in the pane, from this row's own handlers.
  const inPane = selected && paneOpen && isPhone && !!paneTarget && !!onSaveNotes;

  return (
    <div
      ref={swipeRef}
      {...swipeHandlers}
      className={`relative touch-pan-y rounded-card pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]${offset !== 0 ? ' overflow-hidden' : ''}`}
    >
      {offset > 0 && forward ? (
        <div
          aria-hidden="true"
          className="absolute inset-y-0 left-0 flex items-center gap-2 bg-accent px-6 font-semibold text-on-accent"
          style={{ width: offset }}
        >
          <Icon icon={forward === 'complete' || forward === 'check_in' ? iconCheck : iconBell} />
          {t(`console.action.${forward}`)}
        </div>
      ) : null}
      {offset < 0 ? (
        <div
          className="absolute inset-y-0 right-0 flex"
          style={{ width: Math.max(-offset, panelWidth(caps)) }}
          data-testid="swipe-panel"
        >
          {caps.more ? (
            <Button
              variant="secondary"
              className="h-full flex-1 flex-col gap-0.5 rounded-none px-1 text-sm whitespace-nowrap"
              onClick={() => {
                closeSwipe();
                openMenu();
              }}
            >
              <Icon icon={iconEllipsis} size="sm" />
              {t('console.swipe.more')}
            </Button>
          ) : null}
          {canNoShow ? (
            <Button
              variant="destructive"
              className="h-full flex-1 flex-col gap-0.5 rounded-none px-1 text-sm whitespace-nowrap"
              aria-label={t('console.actionLabel.no_show', { ticket: visit.ticket })}
              onClick={() => {
                closeSwipe();
                void onAction?.(visit, 'no_show');
              }}
            >
              <Icon icon={iconX} size="sm" />
              {t('console.action.no_show')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <Card
        aria-current={selected ? 'true' : undefined}
        data-selected={selected ? 'true' : undefined}
        style={offset ? { transform: `translateX(${offset}px)` } : undefined}
        className={`relative flex items-center gap-4${isPhone && state !== 'called' ? ' touch-app:flex-nowrap touch-app:gap-3 touch-app:px-4 touch-app:py-2' : ' flex-wrap touch-app:gap-3 touch-app:p-4'}${dragging ? '' : ' motion-safe:transition-transform'}${visit.status === 'called' ? ' border-l-8 border-l-state-called-edge touch-app:border-2 touch-app:border-state-called-edge touch-app:bg-state-called-soft' : ''}${visit.status === 'serving' ? ' border-l-8 border-l-state-serving-edge touch-app:border-l' : ''}${sort?.dragging ? ' opacity-70 shadow-lg' : ''}${selected ? ' ring-4 ring-primary touch-app:bg-info-soft! touch-app:ring-0' : ''}`}
      >
        {sort && move ? (
          <div className="flex shrink-0 gap-1">
            {sort.grip}
            <Button
              variant="secondary"
              className="px-3"
              disabled={move.index === 0}
              aria-label={t('console.reorder.top', { ticket: visit.ticket })}
              onClick={() => move.to(0)}
            >
              {t('console.reorder.topGlyph')}
            </Button>
            <Button
              variant="secondary"
              className="px-3"
              disabled={move.index === 0}
              aria-label={t('console.reorder.up', { ticket: visit.ticket })}
              onClick={() => move.to(move.index - 1)}
            >
              {t('console.reorder.upGlyph')}
            </Button>
            <Button
              variant="secondary"
              className="px-3"
              disabled={move.index === move.total - 1}
              aria-label={t('console.reorder.down', { ticket: visit.ticket })}
              onClick={() => move.to(move.index + 1)}
            >
              {t('console.reorder.downGlyph')}
            </Button>
          </div>
        ) : null}
        <span
          className={`shrink-0 text-2xl font-bold tabular-nums touch-app:font-mono touch-app:text-sm touch-app:font-medium touch-app:text-muted sm:w-20${nowCard ? ' touch-app:order-2 touch-app:self-start touch-app:pt-3' : ''}`}
        >
          {visit.ticket}
        </span>
        {pending ? <Badge tone="warning">{t('console.offline.pending')}</Badge> : null}
        {nextUp && state === 'waiting' ? (
          <Badge tone="success" data-testid="next-badge" className="touch-app:hidden">
            {t('console.nextBadge')}
          </Badge>
        ) : null}
        {visit.status === 'called' && !nowCard ? (
          <StatusPill status="called">{calledLabel}</StatusPill>
        ) : null}
        <div
          className={`flex min-w-32 flex-1 flex-col${isPhone ? ` touch-app:min-w-0 touch-app:*:whitespace-nowrap${nowCard ? ' touch-app:order-1' : ''}` : ' touch-app:-order-1 touch-app:basis-full'}`}
        >
          {/* Tapping the name opens the guest sheet: every other action is one tap away there. */}
          {onSaveNotes ? (
            <Button
              variant="quiet"
              className="-ml-4 justify-start self-start truncate text-lg font-medium"
              onClick={() => {
                // A phone has no side pane, so nothing stays selected behind the sheet.
                if (!isPhone || paneOpen) onSelect?.(visit.id);
                if (!paneOpen) setDialog('detail');
              }}
            >
              {visit.name ?? nameless}
              {visit.partySize > 1 ? ` · ${t('console.party', { count: visit.partySize })}` : ''}
            </Button>
          ) : (
            <span className="truncate text-lg font-medium">
              {visit.name ?? nameless}
              {visit.partySize > 1 ? ` · ${t('console.party', { count: visit.partySize })}` : ''}
            </span>
          )}
          {line ? (
            <span className="text-sm text-muted" data-testid="line-badge">
              {t('console.lines.inLine', { line })}
            </span>
          ) : null}
          {groupWith.length > 0 ? (
            <Badge tone="info" data-testid="group-badge">
              {t('console.group', { tickets: groupWith.join(', ') })}
            </Badge>
          ) : null}
          {visit.source === 'appointment' && state !== 'expected' && inName.booked ? (
            <Badge tone="info" data-testid="appointment-badge" className={flagClass('booked')}>
              {t('console.appointment.badge')}
            </Badge>
          ) : null}
          {arrival && inName.late ? (
            <Badge
              tone={arrival === 'late' ? 'warning' : 'info'}
              data-testid="arrival-badge"
              className={arrival === 'late' ? flagClass('late') : 'touch-app:hidden'}
            >
              {t(`console.arrival.${arrival}`)}
            </Badge>
          ) : null}
          {state === 'waiting' &&
          visit.targetWaitMinutes != null &&
          minutes > visit.targetWaitMinutes ? (
            <Badge tone="warning" data-testid="over-target-badge">
              {t('console.overTarget', { count: minutes - visit.targetWaitMinutes })}
            </Badge>
          ) : null}
          {visit.onTheWay ? (
            <Badge tone="success" data-testid="on-the-way-badge">
              {t('console.onTheWay')}
            </Badge>
          ) : null}
          {priorityClass && inName.priority ? (
            <Badge tone="info" data-testid="priority-badge" className={flagClass('priority')}>
              {t('console.priority.badge', { name: priorityClass.name })}
            </Badge>
          ) : null}
          {deliveryWarning && inName.deliveryWarning ? <DeliveryWarning /> : null}
          <TextBadge state={textState} />
          {badge ? <ReturningBadge visit={visit} badge={badge} /> : null}
          {inName.tagged ? (
            <>
              {tags?.map((n) => (
                <Badge
                  key={n}
                  tone="info"
                  data-testid="guest-tag-chip"
                  className={flagClass('tagged')}
                >
                  {n}
                </Badge>
              ))}
              <span className={`contents ${flagClass('tagged')}`}>
                <RowTags visit={visit} />
              </span>
            </>
          ) : null}
          <ChatBadge visitId={visit.id} />
          {assignee ? (
            <Badge tone="info" data-testid="assignee-badge" className="touch-app:hidden">
              {t('console.assign.badge', { who: assignee })}
            </Badge>
          ) : null}
          <span className="truncate text-muted">
            {(nowRow
              ? [since, visit.counter, visit.service]
              : [visit.service, state !== 'waiting' && visit.counter]
            )
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        <div className={moved ? 'flex shrink-0 flex-col items-end gap-1' : 'contents'}>
          <span className={`shrink-0 text-muted tabular-nums${nowRow ? ' touch-app:hidden' : ''}`}>
            {since}
          </span>
          {moved && flag ? flagBadge(flag) : null}
        </div>
        {nowCard ? (
          <span aria-hidden="true" className="touch-app:order-3 touch-app:basis-full" />
        ) : null}
        {mainButton}
        {recall ? (
          <Button
            variant="secondary"
            className="touch-app:order-4 touch-app:flex-1"
            loading={busy}
            aria-label={t('console.actionLabel.recall', { ticket: visit.ticket })}
            onClick={call('recall')}
          >
            {t('console.action.recall')}
          </Button>
        ) : null}
        {menuItems.length > 0 ? (
          // The VoiceOver and keyboard path to everything a swipe or a hold does.
          // With swipes on, a phone hides it until it has focus: the row's width goes to the guest.
          <span ref={menuSlot} className={nowCard ? 'touch-app:order-4' : 'contents'}>
            <Menu
              label={t('console.moreActions', { ticket: visit.ticket })}
              triggerClassName={`md:min-h-target-big touch-app:min-w-target${quietMenu ? ' touch-app:sr-only touch-app:focus:not-sr-only' : ''}`}
              items={menuItems}
            />
          </span>
        ) : null}
        {inPane && onSaveNotes
          ? createPortal(
              <VisitDetail
                key={visit.id}
                inline
                visit={visit}
                suggestions={suggestions}
                open
                onClose={() => onSelect?.(visit.id)}
                onSave={onSaveNotes}
                phone={sheetProps}
              />,
              paneTarget,
            )
          : null}
        {dialog === 'detail' && onSaveNotes ? (
          <VisitDetail
            visit={visit}
            suggestions={suggestions}
            open
            onClose={() => closeDialog()}
            onSave={onSaveNotes}
            phone={sheetProps}
          />
        ) : null}
        {dialog === 'history' && timeZone ? (
          <HistoryDrawer
            visitId={visit.id}
            ticket={visit.ticket}
            timeZone={timeZone}
            onClose={() => closeDialog()}
          />
        ) : null}
        {dialog === 'priority' && onPriority && priorityClasses ? (
          <PriorityDialog
            visit={visit}
            classes={priorityClasses}
            onPriority={onPriority}
            onClose={() => closeDialog()}
          />
        ) : null}
        {dialog === 'assign' && onAssign && assignTargets ? (
          <AssignDialog
            visit={visit}
            targets={assignTargets}
            onAssign={onAssign}
            onClose={() => closeDialog()}
          />
        ) : null}
        {dialog === 'transfer' && onTransfer ? (
          <TransferDialog
            visit={visit}
            queues={queues}
            onTransfer={onTransfer}
            onClose={() => closeDialog()}
          />
        ) : null}
        {(dialog === 'no_show' || dialog === 'remove') && onAction ? (
          <Destructive
            visit={visit}
            action={dialog}
            onAction={onAction}
            onClose={() => closeDialog()}
          />
        ) : null}
        {dialog === 'block' && onBlock ? (
          <RemoveAndBlock visit={visit} onBlock={onBlock} onClose={() => closeDialog()} />
        ) : null}
      </Card>
    </div>
  );
}

/**
 * "Returning (n visits)" with an icon, so it never relies on colour. A tap opens a short summary
 * and a way to the full profile (2P-CRM4, #187).
 */
function ReturningBadge({ visit, badge }: { visit: ConsoleVisit; badge: GuestBadge }) {
  const guestId = visit.guestId;
  const { t, i18n } = useTranslation('staff');
  const [open, setOpen] = useState(false);
  const label = t('console.returning.badge', { count: badge.visitCount });
  return (
    <>
      <Button
        variant="secondary"
        className="self-start"
        data-testid="returning-badge"
        aria-label={t('console.returning.open', { ticket: visit.ticket, label })}
        onClick={() => setOpen(true)}
      >
        <Icon icon={iconRefresh} size="sm" className="mr-1 inline" />
        {label}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t('console.returning.title', { ticket: visit.ticket })}
        description={t('console.returning.body', {
          count: badge.visitCount,
          last: badge.lastVisitAt
            ? new Date(badge.lastVisitAt).toLocaleDateString(i18n.language)
            : '',
        })}
      >
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setOpen(false)}>
            {t('console.returning.close')}
          </Button>
          {guestId ? (
            <LinkButton
              render={(p) => <Link to="/admin/guests/$guestId" params={{ guestId }} {...p} />}
            >
              {t('console.returning.profile')}
            </LinkButton>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}

/** Menu entries the guest sheet already shows as buttons or rows, so More leaves them out. */
const SHEET_OWNED = new Set(['detail', 'transfer', 'no_show', 'remove']);

/** The one flag a phone row shows, most urgent first; the rest wait in the guest sheet. */
export type PhoneFlag = 'deliveryWarning' | 'late' | 'booked' | 'priority' | 'tagged';
const FLAG_ORDER: readonly PhoneFlag[] = [
  'deliveryWarning',
  'late',
  'booked',
  'priority',
  'tagged',
];
export function phoneFlag(present: Record<PhoneFlag, boolean>): PhoneFlag | null {
  return FLAG_ORDER.find((f) => present[f]) ?? null;
}

/** Early, on time or late, by comparing the database's thresholds to the clock. */
export function arrivalState(visit: ConsoleVisit, now: number): 'early' | 'onTime' | 'late' | null {
  if (!visit.earlyUntil || !visit.lateAfter) return null;
  if (now < Date.parse(visit.earlyUntil)) return 'early';
  return now > Date.parse(visit.lateAfter) ? 'late' : 'onTime';
}

/** Tags on today's visits, most used first: what staff are likely to reach for again. */
function tagSuggestions(visits: ConsoleVisit[]): string[] {
  const counts = new Map<string, number>();
  for (const v of visits) for (const tag of v.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
}

/** Group key → the tickets that share it, for the group badge (2A-J15B). */
function groupTickets(visits: ConsoleVisit[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const v of visits) {
    if (v.groupKey) groups.set(v.groupKey, [...(groups.get(v.groupKey) ?? []), v.ticket]);
  }
  return groups;
}

/** Loading failed and polling hasn't recovered yet. */
export function VisitListError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation('staff');
  return (
    <EmptyState
      title={t('console.error.title')}
      description={t('console.error.body')}
      action={<Button onClick={onRetry}>{t('console.error.retry')}</Button>}
    />
  );
}

/** The no-show or remove confirmation, opened from the row's overflow menu or a shortcut (I-9). */
function Destructive({
  visit,
  action,
  onAction,
  onClose,
}: {
  visit: ConsoleVisit;
  action: (typeof DESTRUCTIVE_ACTIONS)[number];
  onAction: OnVisitAction;
  onClose: () => void;
}) {
  const { t } = useTranslation('staff');
  const [reason, setReason] = useState('');
  const needsReason = action === 'remove';
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(`console.confirm.${action}.title`, { ticket: visit.ticket })}
      description={t(`console.confirm.${action}.body`)}
      confirmLabel={t(`console.confirm.${action}.confirm`)}
      cancelLabel={t('console.confirm.cancel')}
      confirmDisabled={needsReason && reason.trim() === ''}
      onConfirm={() => onAction(visit, action, needsReason ? reason.trim() : undefined)}
    >
      <GuestLine visit={visit} />
      {needsReason ? (
        <Input
          label={t('console.confirm.remove.reason')}
          hint={t('console.confirm.remove.reasonHint')}
          value={reason}
          maxLength={500}
          onChange={(event) => setReason(event.target.value)}
        />
      ) : null}
    </ConfirmDialog>
  );
}
