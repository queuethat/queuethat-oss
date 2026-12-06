import { Button, LinkButton, Menu, Sheet, type MenuItem } from '@qm/ui';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { errorCode } from '@qm/domain';
import { useTranslation } from '../../../lib/translation.tsx';
import { useLogManualContact } from '../contact/api.ts';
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
  /** Party, payments and WhatsApp: everything the sheet showed before the redesign. */
  extras: ReactNode;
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
            {t('console.guestSheet.message')}
          </Button>
          <PhoneButton visitId={visit.id} />
          {props.onMove ? (
            <Button variant="secondary" className="min-h-target-big" onClick={props.onMove}>
              {t('console.guestSheet.move')}
            </Button>
          ) : null}
          <Menu
            label={t('console.moreActions', { ticket: visit.ticket })}
            items={props.moreItems}
            trigger={t('console.guestSheet.more')}
            triggerVariant="secondary"
            triggerClassName="min-h-target-big w-full"
          />
        </div>
        {panel === 'message' ? <ChatPanel visitId={visit.id} /> : null}
        <div className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface">
          <Row
            label={t('console.guestSheet.note')}
            value={props.noteSummary}
            open={panel === 'note'}
            onToggle={() => toggle('note')}
          >
            {props.noteEditor}
          </Row>
          <Row
            label={t('console.guestSheet.texts')}
            value={
              props.textState && props.textState !== 'none'
                ? t(`console.texts.${props.textState}` as never)
                : ''
            }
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
            value=""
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
                className="min-h-target-big justify-start text-danger-strong"
                onClick={() => props.onLeave(action)}
              >
                <span className="w-full text-left">{t(`console.guestSheet.leave.${action}`)}</span>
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
          <span className="truncate text-muted">{value}</span>
        </span>
      </Button>
      {open ? <div className="flex flex-col gap-4 px-4 pb-4">{children}</div> : null}
    </div>
  );
}

/**
 * The number stays hidden until the tap. The database hands it back through the audited contact
 * call (an opted-out guest is refused there), and it is shown, never logged (I-13).
 */
function PhoneButton({ visitId }: { visitId: string }) {
  const { t } = useTranslation('staff');
  const log = useLogManualContact();
  const [error, setError] = useState<'noPhone' | 'optedOut' | 'failed' | null>(null);
  const number = log.data;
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
  return (
    <div className="flex flex-col">
      <Button
        variant="secondary"
        className="min-h-target-big"
        loading={log.isPending}
        disabled={error === 'noPhone' || error === 'optedOut'}
        onClick={() => {
          setError(null);
          log.mutate(visitId, {
            onError: (e) => {
              const code = errorCode(e);
              setError(
                code === 'suppressed' ? 'optedOut' : code === 'no_contact' ? 'noPhone' : 'failed',
              );
            },
          });
        }}
      >
        {t('console.guestSheet.phone')}
      </Button>
      {error ? (
        <p role="status" className="text-sm text-muted">
          {t(`console.guestSheet.phoneError.${error}`)}
        </p>
      ) : null}
    </div>
  );
}
