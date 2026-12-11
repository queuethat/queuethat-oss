import { resolveStatusLabel } from '@qm/domain';
import { Button, ConfirmDestructive, EmptyState, StatusPill, useToast } from '@qm/ui';

import { useNow } from '../../../lib/now.ts';
import { useTranslation } from '../../../lib/translation.tsx';
import { JOB_STATES, useJobAction, type JobState, type JobVisit, type VisitAction } from './api.ts';

/** The forward step each state offers first, as the database allows it. */
const NEXT: Record<JobState, VisitAction[]> = {
  dropped_off: ['work', 'ready'],
  in_progress: ['ready'],
  ready: ['pickup', 'reopen'],
};

/** Whole minutes, hours or days since `iso`, in the shortest unit that is not zero. */
export function ageOf(
  iso: string,
  now: number,
): { unit: 'minutes' | 'hours' | 'days'; count: number } {
  const minutes = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (minutes >= 2 * 24 * 60 || (minutes >= 24 * 60 && minutes % (24 * 60) < 60))
    return { unit: 'days', count: Math.floor(minutes / (24 * 60)) };
  if (minutes >= 60) return { unit: 'hours', count: Math.floor(minutes / 60) };
  return { unit: 'minutes', count: minutes };
}

/**
 * The open jobs of one jobs line (drop-off and pickup), grouped by state. Buttons come from each
 * job's `allowed_actions`; the board never works out what is legal. Cancelling and picking up ask
 * first (I-9). Texts and the ready alert are the database's: marking a job ready sends it.
 */
export function JobsBoard({ jobs, statusLabels }: { jobs: JobVisit[]; statusLabels: unknown }) {
  const { t, i18n } = useTranslation('staff');
  const toast = useToast();
  const now = useNow(60_000);
  const act = useJobAction();
  const busy = act.isPending ? act.variables.job.id : null;
  const run = (job: JobVisit, action: VisitAction) =>
    act.mutateAsync({ job, action }).then(
      () =>
        toast.show({
          message: t(`console.done.${action as 'work'}`, { ticket: job.ticket }),
          tone: 'success',
        }),
      () => toast.show({ message: t('console.actionFailed'), tone: 'danger' }),
    );
  const label = (state: JobState) =>
    resolveStatusLabel(statusLabels, state, i18n.language, t(`console.status.${state}`));

  if (jobs.length === 0) return <EmptyState title={t('console.jobs.empty')} />;
  return (
    <div className="flex flex-col gap-6">
      {JOB_STATES.map((state) => {
        const rows = jobs.filter((j) => j.status === state);
        if (rows.length === 0) return null;
        return (
          <section key={state} aria-labelledby={`jobs-${state}`}>
            <h2 id={`jobs-${state}`} className="mb-2 text-lg font-semibold">
              {label(state)} ({rows.length})
            </h2>
            <ul className="flex flex-col gap-2">
              {rows.map((job) => {
                const age = ageOf(job.joinedAt, now);
                const forward = NEXT[state].filter((a) => job.actions.includes(a));
                return (
                  <li
                    key={job.id}
                    className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3"
                  >
                    <span className="text-lg font-semibold">{job.ticket}</span>
                    <StatusPill status={job.status}>{label(job.status)}</StatusPill>
                    <span className="min-w-0 flex-1 truncate">
                      {[job.name, job.service].filter(Boolean).join(' · ')}
                    </span>
                    <span className="text-sm text-muted">
                      {t(`console.jobs.age.${age.unit}`, { count: age.count })}
                    </span>
                    {forward.map((action, i) =>
                      action === 'pickup' ? (
                        <ConfirmDestructive
                          key={action}
                          triggerVariant="secondary"
                          triggerLabel={t('console.jobs.action.pickup')}
                          triggerAriaLabel={t('console.jobs.actionLabel.pickup', {
                            ticket: job.ticket,
                          })}
                          title={t('console.jobs.confirm.pickup.title', { ticket: job.ticket })}
                          description={t('console.jobs.confirm.pickup.body')}
                          confirmLabel={t('console.jobs.confirm.pickup.confirm')}
                          cancelLabel={t('console.confirm.cancel')}
                          disabled={busy === job.id}
                          onConfirm={() => run(job, action)}
                        />
                      ) : (
                        <Button
                          key={action}
                          variant={i === 0 ? 'primary' : 'secondary'}
                          disabled={busy === job.id}
                          aria-label={t(`console.jobs.actionLabel.${action as 'work'}`, {
                            ticket: job.ticket,
                          })}
                          onClick={() => void run(job, action)}
                        >
                          {t(`console.jobs.action.${action as 'work'}`)}
                        </Button>
                      ),
                    )}
                    {job.actions.includes('cancel') ? (
                      <ConfirmDestructive
                        triggerLabel={t('console.jobs.action.cancel')}
                        triggerAriaLabel={t('console.jobs.actionLabel.cancel', {
                          ticket: job.ticket,
                        })}
                        title={t('console.jobs.confirm.cancel.title', { ticket: job.ticket })}
                        description={t('console.jobs.confirm.cancel.body')}
                        confirmLabel={t('console.jobs.confirm.cancel.confirm')}
                        cancelLabel={t('console.confirm.cancel')}
                        disabled={busy === job.id}
                        onConfirm={() => run(job, 'cancel')}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
