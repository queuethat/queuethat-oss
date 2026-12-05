import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadNamespaces } from '../../../lib/i18n.ts';
import { PhoneHeader, type HeaderLine } from './PhoneHeader.tsx';

beforeAll(() => loadNamespaces('staff'));
afterEach(cleanup);

const ana: HeaderLine = { id: 'a', name: 'Ana', waiting: 2, state: null };
const ben: HeaderLine = { id: 'b', name: 'Ben', waiting: 0, state: 'Paused' };

function setup(props: Partial<Parameters<typeof PhoneHeader>[0]> = {}) {
  const onLine = vi.fn();
  const onView = vi.fn();
  render(
    <PhoneHeader
      line={ana}
      lines={[ana, ben]}
      onLine={onLine}
      linesView={null}
      onLinesView={vi.fn()}
      view="queue"
      onView={onView}
      connection="live"
      onScan={vi.fn()}
      onSearch={vi.fn()}
      onRefresh={vi.fn()}
      {...props}
    />,
  );
  return { onLine, onView, user: userEvent.setup() };
}

describe('PhoneHeader', () => {
  it('names the line and counts the people waiting', () => {
    setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Ana' })).toBeTruthy();
    expect(screen.getByText('2 waiting')).toBeTruthy();
  });

  it('lists every line as a radio item, checks the open one and switches on select', async () => {
    const { user, onLine } = setup();
    await user.click(screen.getByRole('button', { name: /switch line or view/ }));
    const items = screen.getAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual([
      'Ana · 2 waiting',
      'Ben · 0 waiting · Paused',
    ]);
    expect(items[0]!.getAttribute('aria-checked')).toBe('true');
    expect(items[1]!.getAttribute('aria-checked')).toBe('false');
    await user.click(items[1]!);
    expect(onLine).toHaveBeenCalledWith('b');
  });

  it('shows the state badge for a line that is not simply open', () => {
    setup({ line: ben });
    expect(screen.getByText('Paused')).toBeTruthy();
  });

  it('offers no queue controls and no waiting count when there is no line', async () => {
    const { user } = setup({ line: undefined, lines: [] });
    await user.click(screen.getByRole('button', { name: /switch line or view/ }));
    expect(screen.queryByRole('menuitem', { name: 'Queue controls' })).toBeNull();
    expect(screen.queryByText(/waiting/)).toBeNull();
  });

  it('switches between the queue and the timeline from the menu', async () => {
    const { user, onView } = setup();
    await user.click(screen.getByRole('button', { name: /switch line or view/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Timeline' }));
    expect(onView).toHaveBeenCalledWith('timeline');
  });

  it('offers Refresh in the menu and Search as an icon, without the gesture', async () => {
    const onRefresh = vi.fn();
    const onSearch = vi.fn();
    const { user } = setup({ onRefresh, onSearch });
    await user.click(screen.getByRole('button', { name: 'Find a guest' }));
    expect(onSearch).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: /switch line or view/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Refresh' }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });
});
