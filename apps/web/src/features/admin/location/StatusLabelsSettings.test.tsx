import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadNamespaces } from '../../../lib/i18n.ts';
import { StatusLabelsSettings, cleanLabels } from './StatusLabelsSettings.tsx';

beforeAll(() => loadNamespaces('admin'));
afterEach(cleanup);

function Harness({ initial = {} }: { initial?: Record<string, Record<string, string>> }) {
  const [value, setValue] = useState({ statusLabels: initial });
  return (
    <>
      <StatusLabelsSettings value={value} readOnly={false} onChange={setValue} />
      <output data-testid="out">{JSON.stringify(cleanLabels(value.statusLabels))}</output>
    </>
  );
}

describe('StatusLabelsSettings', () => {
  it('shows the default as placeholder and a live preview of an override', async () => {
    render(<Harness />);
    const input = screen.getByTestId('status-label-called') as HTMLInputElement;
    expect(input.placeholder).toBe('Called');
    await userEvent.type(input, 'Your car is ready');
    expect(screen.getByText('Your car is ready')).toBeTruthy();
    expect(screen.getByTestId('out').textContent).toBe('{"called":{"en":"Your car is ready"}}');
  });

  it('edits one language at a time and uses that language default as placeholder', async () => {
    render(<Harness initial={{ called: { en: 'Your car is ready' } }} />);
    await userEvent.selectOptions(screen.getByRole('combobox'), 'es');
    const input = screen.getByTestId('status-label-called') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('Llamado');
  });

  it('rejects template syntax in a label', async () => {
    render(<Harness />);
    await userEvent.type(screen.getByTestId('status-label-called'), '{{{{ticket}}');
    expect(screen.getByText(/without braces/i)).toBeTruthy();
  });
});

describe('cleanLabels', () => {
  it('drops blank entries so clearing a field restores the default', () => {
    expect(cleanLabels({ called: { en: '  ', es: 'Listo' }, served: { en: '' } })).toEqual({
      called: { es: 'Listo' },
    });
  });
});
