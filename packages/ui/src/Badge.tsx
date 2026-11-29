import type { HTMLAttributes } from 'react';
import { cx } from './cx.ts';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const tones: Record<Tone, string> = {
  neutral: 'bg-neutral-soft text-neutral-strong',
  info: 'bg-info-soft text-info-strong',
  success: 'bg-success-soft text-success-strong',
  warning: 'bg-warning-soft text-warning-strong',
  danger: 'bg-danger-soft text-danger-strong',
};

export function Badge({
  tone = 'neutral',
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      className={cx(
        // w-fit: in a column of rows the tag sizes to its text instead of stretching across it.
        'inline-flex w-fit max-w-full items-center rounded-full px-2.5 py-0.5 text-sm font-semibold',
        tones[tone],
        className,
      )}
      {...rest}
    />
  );
}
