import {
  Button,
  Icon,
  LinkButton,
  Menu,
  Sheet,
  iconChevronDown,
  iconChevronRight,
  iconEllipsis,
  iconMessage,
  iconMove,
  iconPhone,
  type MenuItem,
} from '@qm/ui';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { formatLocalTime } from '@qm/domain';
import { useTranslation } from '../../../lib/translation.tsx';
import { useCurrentLocation } from '../../auth/current.ts';
import { useRevealPhone } from '../contact/api.ts';
import { useVisitNotifications } from '../messages/api.ts';
import { useVisitAnswers } from './answers/api.ts';
import { ChatPanel } from '../chat/ChatPanel.tsx';
import { MessagesSection } from '../messages/Messages.tsx';
import type { ForwardAction } from '../swipe/swipe.ts';
import type { TextState } from '../messages/api.ts';

export interface GuestSheetProps {
  visit: { id: string; ticket: string; name: string | null };
  /** "Waiting 8 min · Haircut · party of 2", already composed by the row. */
  statusLine: string;
  /** The guest's next step (the same helper a right swipe uses); null hides the filled button. */
  forward: ForwardAction | null;
  busy?: boolean;
  onForward: () => void;
  /** Moves the guest to another line; absent hides the button. */
  onMove?: () => void;
  /** The row's remaining actions, shown under More. */
  moreItems: MenuItem[];
  /** Leaving actions at the bottom, in danger colour; each opens its own confirmation. */
  leaving: ('no_show' | 'remove')[];
  onLeave: (action: 'no_show' | 'remove') => void;
  textState?: TextState;
  /** Repeat-guest summary, when the guest has visited before. */
  visitCount?: number;
  guestId?: string | null;
  /** First words of the staff note, for the Note row. */
  noteSummary: string;
  /** The notes and tags editor with its own Save. */
  noteEditor: ReactNode;
  /** Party size and payments. */
  extras: ReactNode;
  /** The WhatsApp button, shown with the chat. */
  whatsapp: ReactNode;
  /** Form answers and waiver. */
  forms: ReactNode;
  onClose: () => void;
}

/**
 * The phone guest sheet (iOS redesign 3b): a half-height card with the guest's next step as the one
 * filled button, four quick actions, grouped rows that expand in place, and leaving actions last.
 * Every control here already existed in the details dialog; this only lays them out.
 */
export function GuestSheet(props: GuestSheetProps) {
  const { t } = useTranslation('staff');
  const { visit, forward, leaving } = props;
  const who = visit.name ?? visit.ticket;
  const [panel, setPanel] = useState<string | null>(null);
  const { location } = useCurrentLocation();
  const sent = useVisitNotifications(visit.id).data?.at(-1);
  const fields = useVisitAnswers(visit.id).data?.fields.filter((f) => f.type !== 'heading');
  // What the row would show once opened, so staff can skip opening it.
  const textsValue = sent?.status
    ? [
        t(`console.messages.status.${sent.status}` as never),
        sent.created_at ? formatLocalTime(sent.created_at, location?.tz ?? 'UTC') : '',
      ]
        .filter(Boolean)
        .join(' ')
    : props.textState && props.textState !== 'none'
      ? t(`console.texts.${props.textState}` as never)
      : '';
  const toggle = (id: string) => setPanel((p) => (p === id ? null : id));
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={t('console.detail.title', { ticket: visit.ticket })}
      hideTitle
      detents={['half', 'full']}
      initial="half"
      resizeLabel={t('console.guestSheet.resize')}
      closeLabel={t('console.guestSheet.close')}
    >
      <div className="flex flex-col gap-4 px-4 pb-6">
        <div>
          <p className="flex items-baseline gap-3">
            <span className="font-mono text-sm text-muted">{visit.ticket}</span>
            <span className="truncate text-2xl font-semibold">
              {visit.name ?? t('console.noName')}
            </span>
          </p>
          <p className="text-muted" data-testid="guest-sheet-status">
            {props.statusLine}
          </p>
        </div>
        {forward ? (
          <Button
            className="min-h-target-big w-full"
            loading={props.busy}
            onClick={props.onForward}
          >
            {t(`console.guestSheet.forward.${forward}`, { who })}
          </Button>
        ) : null}
        <div className="grid grid-flow-col auto-cols-fr gap-2">
          <Button
            variant="secondary"
            className="min-h-target-big"
            aria-expanded={panel === 'message'}
            onClick={() => toggle('message')}
          >
            <QuickLabel icon={iconMessage}>{t('console.guestSheet.message')}</QuickLabel>
          </Button>
          <PhoneButton visitId={visit.id} />
          {props.onMove ? (
            <Button variant="secondary" className="min-h-target-big" onClick={props.onMove}>
              <QuickLabel icon={iconMove}>{t('console.guestSheet.move')}</QuickLabel>
            </Button>
          ) : null}
          <Menu
            label={t('console.moreActions', { ticket: visit.ticket })}
            items={props.moreItems}
            trigger={<QuickLabel icon={iconEllipsis}>{t('console.guestSheet.more')}</QuickLabel>}
            triggerVariant="secondary"
            triggerClassName="min-h-target-big w-full"
          />
        </div>
        {panel === 'message' ? (
          <>
            <ChatPanel visitId={visit.id} />
            {props.whatsapp}
          </>
        ) : null}
        <div className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface">
          <Row
            label={t('console.guestSheet.note')}
            value={props.noteSummary || t('console.guestSheet.noteNone')}
            open={panel === 'note'}
            onToggle={() => toggle('note')}
          >
            {props.noteEditor}
          </Row>
          <Row
            label={t('console.guestSheet.texts')}
            value={textsValue}
            open={panel === 'texts'}
            onToggle={() => toggle('texts')}
          >
            {panel === 'texts' ? <MessagesSection visitId={visit.id} /> : null}
          </Row>
          {props.visitCount && props.visitCount > 1 && props.guestId ? (
            <div className="flex min-h-target items-center justify-between gap-3 px-4">
              <span>{t('console.guestSheet.visits')}</span>
              <LinkButton
                variant="quiet"
                render={(p) => (
                  <Link to="/admin/guests/$guestId" params={{ guestId: props.guestId! }} {...p} />
                )}
              >
                {t('console.guestSheet.visitCount', { count: props.visitCount })}
              </LinkButton>
            </div>
          ) : null}
          <Row
            label={t('console.guestSheet.forms')}
            value={
              fields?.length ? t('console.guestSheet.formCount', { count: fields.length }) : ''
            }
            open={panel === 'forms'}
            onToggle={() => toggle('forms')}
          >
            {props.forms}
          </Row>
          <Row
            label={t('console.guestSheet.details')}
            value=""
            open={panel === 'extras'}
            onToggle={() => toggle('extras')}
          >
            {props.extras}
          </Row>
        </div>
        {leaving.length > 0 ? (
          <div className="flex flex-col rounded-card border border-border bg-surface">
            {leaving.map((action) => (
              <Button
                key={action}
                variant="quiet"
                className="min-h-target-big"
                onClick={() => props.onLeave(action)}
              >
                <span className="w-full text-left font-medium text-danger">
                  {t(`console.guestSheet.leave.${action}`)}
                </span>
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

/** A grouped row that opens its content below it, so no screen is pushed (tabs and sheets only). */
function Row({
  label,
  value,
  open,
  onToggle,
  children,
}: {
  label: string;
  value: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div>
      <Button
        variant="quiet"
        className="min-h-target w-full justify-between rounded-none px-4"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="flex w-full items-center justify-between gap-3">
          <span>{label}</span>
          <span className="flex min-w-0 items-center gap-1 text-muted">
            <span className="truncate">{value}</span>
            <Icon icon={open ? iconChevronDown : iconChevronRight} size="sm" />
          </span>
        </span>
      </Button>
      {open ? <div className="flex flex-col gap-4 px-4 pb-4">{children}</div> : null}
    </div>
  );
}

/** A quick action: icon above its label, as drawn. */
function QuickLabel({ icon, children }: { icon: string; children: ReactNode }) {
  return (
    <span className="flex flex-col items-center gap-1 text-sm">
      <Icon icon={icon} size="sm" />
      {children}
    </span>
  );
}

/**
 * The number stays hidden until the tap, then shows as a call link. It is read, not logged: a phone
 * call is not a WhatsApp tap, and the number never goes to the console log (I-13).
 */
function PhoneButton({ visitId }: { visitId: string }) {
  const { t } = useTranslation('staff');
  const reveal = useRevealPhone();
  const number = reveal.data;
  if (number) {
    return (
      <LinkButton
        variant="secondary"
        className="min-h-target-big"
        href={`tel:${number}`}
        aria-label={t('console.guestSheet.callNumber', { number })}
      >
        {number}
      </LinkButton>
    );
  }
  const error = reveal.isError ? 'failed' : reveal.isSuccess ? 'noPhone' : null;
  return (
    <div className="flex flex-col">
      <Button
        variant="secondary"
        className="min-h-target-big"
        loading={reveal.isPending}
        disabled={error === 'noPhone'}
        onClick={() => reveal.mutate(visitId)}
      >
        <QuickLabel icon={iconPhone}>{t('console.guestSheet.phone')}</QuickLabel>
      </Button>
      {error ? (
        <p role="status" className="text-sm text-muted">
          {t(`console.guestSheet.phoneError.${error}`)}
        </p>
      ) : null}
    </div>
  );
}
