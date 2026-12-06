import { Button, Sheet } from '@qm/ui';
import { useTranslation } from '../../../lib/translation.tsx';

const STEPS = ['right', 'left', 'hold'] as const;

/**
 * The phone's three gestures on a sample row, shown once after the first-run tips are dismissed and
 * again from More. Every gesture is a shortcut: each action also has a button on the row.
 */
export function GestureGuide({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('staff');
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('console.guide.title')}
      detents={['half', 'full']}
      initial="full"
      resizeLabel={t('console.phone.sheetResize')}
      closeLabel={t('console.phone.sheetClose')}
      trailing={
        <Button variant="quiet" onClick={() => onOpenChange(false)}>
          {t('console.guide.done')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4 pb-4">
        <div
          aria-hidden="true"
          className="flex items-center justify-between rounded-card border border-border bg-surface px-4 py-3"
        >
          <span>
            <span className="block font-medium">{t('console.guide.sample')}</span>
            <span className="block text-muted">{t('console.guide.sampleSub')}</span>
          </span>
          <span className="text-muted">{t('console.guide.sampleWait')}</span>
        </div>
        <ol className="flex flex-col gap-3">
          {STEPS.map((step, i) => (
            <li key={step} className="flex gap-3">
              <span
                aria-hidden="true"
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary font-semibold"
              >
                {i + 1}
              </span>
              <span>
                <span className="block font-medium">{t(`console.guide.${step}.title`)}</span>
                <span className="block text-muted">{t(`console.guide.${step}.body`)}</span>
              </span>
            </li>
          ))}
        </ol>
        <p className="text-muted">{t('console.guide.buttons')}</p>
      </div>
    </Sheet>
  );
}
