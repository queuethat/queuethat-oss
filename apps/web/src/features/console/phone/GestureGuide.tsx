import { Button, Icon, Sheet, iconCheck } from '@qm/ui';
import { useState } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import { PANEL_WIDTH } from '../swipe/swipe.ts';
import { useRowSwipe } from '../swipe/useRowSwipe.ts';

const STEPS = ['right', 'left', 'hold'] as const;
type Step = (typeof STEPS)[number];

/**
 * The phone's three gestures, tried on a sample row that uses the real row gestures with actions
 * that do nothing; each step is ticked when the person does it. Shown once after the first-run tips
 * and again from More. "Got it" and the text keep it usable without a touch screen.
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
      initial="half"
      resizeLabel={t('console.phone.sheetResize')}
      closeLabel={t('console.phone.sheetClose')}
      trailing={
        <Button variant="quiet" onClick={() => onOpenChange(false)}>
          {t('console.guide.done')}
        </Button>
      }
    >
      {open ? <Practice /> : null}
    </Sheet>
  );
}

function Practice() {
  const { t } = useTranslation('staff');
  const [done, setDone] = useState<Record<Step, boolean>>({
    right: false,
    left: false,
    hold: false,
  });
  const mark = (step: Step) => setDone((d) => ({ ...d, [step]: true }));
  const { ref, offset, dragging, open, handlers } = useRowSwipe({
    swipe: true,
    hold: true,
    caps: { forward: true, noShow: true, more: true },
    onForward: () => mark('right'),
    onNoShow: () => mark('left'),
    onHold: () => mark('hold'),
  });
  // A short swipe left rests open on More and No-show: that counts as the leaving gesture.
  if (open && !done.left) mark('left');
  return (
    <div className="flex flex-col gap-4 pb-4">
      <div className="relative overflow-hidden rounded-card border border-border bg-surface">
        <div
          aria-hidden="true"
          className="absolute inset-y-0 left-0 flex w-1/2 items-center bg-accent px-4 font-semibold text-on-primary"
        >
          {t('console.guide.sampleForward')}
        </div>
        <div
          aria-hidden="true"
          className="absolute inset-y-0 right-0 flex text-center text-sm font-semibold"
          style={{ width: PANEL_WIDTH * 2 }}
        >
          <span className="flex flex-1 items-center justify-center bg-secondary">
            {t('console.guide.sampleMore')}
          </span>
          <span className="flex flex-1 items-center justify-center bg-danger-strong text-on-primary">
            {t('console.guide.sampleNoShow')}
          </span>
        </div>
        <div
          ref={ref}
          {...handlers}
          data-testid="guide-row"
          className="relative flex select-none items-center justify-between bg-surface px-4 py-4 [-webkit-touch-callout:none] [touch-action:pan-y]"
          style={{
            transform: `translateX(${offset}px)`,
            transition: dragging ? 'none' : 'transform 200ms ease-out',
          }}
        >
          <span>
            <span className="block font-medium">{t('console.guide.sample')}</span>
            <span className="block text-muted">{t('console.guide.sampleSub')}</span>
          </span>
          <span className="text-muted">{t('console.guide.sampleWait')}</span>
        </div>
      </div>
      <p className="text-muted">{t('console.guide.tryIt')}</p>
      <ol className="flex flex-col gap-3">
        {STEPS.map((step, i) => (
          <li key={step} className="flex gap-3" data-done={done[step] || undefined}>
            <span
              aria-hidden="true"
              className={`flex size-8 shrink-0 items-center justify-center rounded-full font-semibold ${done[step] ? 'bg-accent text-on-primary' : 'bg-secondary'}`}
            >
              {done[step] ? <Icon icon={iconCheck} /> : i + 1}
            </span>
            <span>
              <span className="block font-medium">
                {t(`console.guide.${step}.title`)}
                {done[step] ? (
                  <span className="sr-only"> {t('console.guide.stepDone')}</span>
                ) : null}
              </span>
              <span className="block text-muted">{t(`console.guide.${step}.body`)}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="text-muted">{t('console.guide.buttons')}</p>
    </div>
  );
}
