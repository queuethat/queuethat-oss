import { resolveStatusLabel } from '@qm/domain';
import { useTranslation } from '../../lib/translation.tsx';

const STEPS = ['dropped_off', 'in_progress', 'ready', 'served'] as const;

/**
 * Where a dropped-off job is (#274): dropped off, in progress, ready, picked up. It replaces the
 * place in line, which a job does not have. The step names are the location's own state labels.
 * The status comes from the database; the component only marks the steps up to it.
 */
export function JobSteps({ status, labels }: { status: string; labels: unknown }) {
  const { t, i18n } = useTranslation('guest');
  const at = STEPS.indexOf(status as (typeof STEPS)[number]);
  return (
    <ol
      aria-label={t('status.job.progress')}
      className="flex w-full max-w-sm flex-col gap-2 text-left"
    >
      {STEPS.map((step, i) => (
        <li
          key={step}
          aria-current={i === at ? 'step' : undefined}
          className={i <= at ? 'font-semibold' : 'text-muted'}
          data-testid={`job-step-${step}`}
        >
          <span
            aria-hidden
            className={`mr-2 inline-block size-3 rounded-full border-2 border-current ${i <= at ? 'bg-current' : ''}`}
          />
          {resolveStatusLabel(labels, step, i18n.language, t(`status.state.${step}`))}
        </li>
      ))}
    </ol>
  );
}
