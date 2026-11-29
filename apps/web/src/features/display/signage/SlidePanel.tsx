import { useTranslation } from '../../../lib/translation.tsx';
import type { DisplaySlide } from './api.ts';
import { useSlideRotation } from './useSlideRotation.ts';

/**
 * The lower panel of the TV: the location's slides in turn, between calls. While a call is fresh
 * the board itself announces it, so the panel steps aside (`calling`) and its rotation pauses,
 * then resumes where it was. The "now serving" board sits above and is never part of this panel.
 */
export function SlidePanel({
  slides,
  calling,
}: {
  slides: readonly DisplaySlide[];
  calling: boolean;
}) {
  const { t } = useTranslation('display');
  const index = useSlideRotation(
    slides.map((s) => s.durationS),
    calling,
  );
  if (calling) return null;
  const slide = slides[index];
  if (!slide) return null;
  return (
    <section
      data-testid="slide-panel"
      aria-label={t('signage.label')}
      className="flex min-h-64 items-center justify-center overflow-hidden rounded-card border border-border bg-surface p-6 text-center"
    >
      {slide.kind === 'image' && slide.imageUrl ? (
        <img src={slide.imageUrl} alt="" className="max-h-96 w-auto object-contain" />
      ) : slide.body ? (
        <p className="whitespace-pre-line text-5xl font-light">{slide.body}</p>
      ) : null}
    </section>
  );
}
