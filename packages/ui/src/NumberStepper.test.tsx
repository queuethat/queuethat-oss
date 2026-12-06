import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { NumberStepper } from './NumberStepper.tsx';

function Host({ min, max }: { min?: number; max?: number }) {
  const [n, setN] = useState(2);
  return (
    <NumberStepper
      label="Party size"
      value={n}
      min={min}
      max={max}
      onChange={setN}
      decreaseLabel="Fewer people"
      increaseLabel="More people"
    />
  );
}

describe('NumberStepper', () => {
  it('steps by one and stops at the limits', () => {
    render(<Host min={1} max={3} />);
    fireEvent.click(screen.getByRole('button', { name: 'More people' }));
    expect(screen.getByRole('status').textContent).toBe('3');
    expect(
      (screen.getByRole('button', { name: 'More people' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Fewer people' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fewer people' }));
    expect(screen.getByRole('status').textContent).toBe('1');
    expect(
      (screen.getByRole('button', { name: 'Fewer people' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
