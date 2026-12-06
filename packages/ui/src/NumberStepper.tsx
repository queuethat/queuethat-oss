import { useId } from 'react';
import { Button } from './Button.tsx';
import { cx } from './cx.ts';
import { Icon } from './Icon.tsx';
import { iconPlus } from './icons.ts';

export interface NumberStepperProps {
  /** Name of the value, already through t(): "Party size". */
  label: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (value: number) => void;
  /** Accessible names of the two buttons, already through t(): "Fewer people", "More people". */
  decreaseLabel: string;
  increaseLabel: string;
  className?: string;
}

/**
 * A whole number changed with a minus and a plus, 48px each, for a phone sheet where a browser
 * spinner is too small to hit. The value is announced politely as it changes.
 */
export function NumberStepper({
  label,
  value,
  min = 1,
  max = 99,
  onChange,
  decreaseLabel,
  increaseLabel,
  className,
}: NumberStepperProps) {
  const id = useId();
  return (
    <div className={cx('flex min-h-target-big items-center justify-between gap-3', className)}>
      <span id={id}>{label}</span>
      <div role="group" aria-labelledby={id} className="flex items-center gap-2">
        <Button
          variant="secondary"
          className="min-h-target-big min-w-target-big"
          aria-label={decreaseLabel}
          disabled={value <= min}
          onClick={() => onChange(Math.max(min, value - 1))}
        >
          <span aria-hidden="true">−</span>
        </Button>
        <output aria-live="polite" className="min-w-8 text-center tabular-nums">
          {value}
        </output>
        <Button
          variant="secondary"
          className="min-h-target-big min-w-target-big"
          aria-label={increaseLabel}
          disabled={value >= max}
          onClick={() => onChange(Math.min(max, value + 1))}
        >
          <Icon icon={iconPlus} size="sm" />
        </Button>
      </div>
    </div>
  );
}
