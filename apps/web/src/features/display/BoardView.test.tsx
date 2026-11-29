import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadNamespaces } from '../../lib/i18n.ts';
import { BoardView, type BoardConfig } from './BoardView.tsx';
import { HIGHLIGHT_MS } from './highlight.ts';

beforeAll(() => loadNamespaces('display', 'guest'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete document.documentElement.dataset.theme;
});

type Over = { names?: boolean; called?: string[]; queues?: number };

const queue = (id: string, name: string, letter: string, over: Over) => ({
  id,
  name,
  state: 'open' as const,
  now_serving: (over.called ?? [`${letter}001`])
    .filter((ticket) => ticket.startsWith(letter))
    .map((ticket, i) => ({
      display_ticket: ticket,
      counter_label: 'Chair 2',
      first_name: over.names ? `Dana ${ticket}.` : null,
      called_at: `2026-10-25T09:5${i}:00Z`,
    })),
  next_up: [
    {
      display_ticket: `${letter}009`,
      counter_label: null,
      first_name: over.names ? 'Sam R.' : null,
      called_at: null,
    },
  ],
});

const snapshot = (over: Over = {}) => ({
  location_id: 'l',
  location_name: 'Main Street',
  names_enabled: over.names ?? false,
  as_of: '2026-10-25T10:00:00Z',
  queues: [
    queue('q1', 'Walk-ins', 'A', over),
    ...(over.queues === 2 ? [queue('q2', 'Colour', 'B', over)] : []),
  ],
});

const config = (over: Partial<BoardConfig> = {}): BoardConfig => ({
  layout: 'focus',
  theme: 'light',
  showQueueNames: true,
  orgName: 'Harbour Barbers',
  logoUrl: null,
  hideProductBranding: false,
  ...over,
});

describe('BoardView', () => {
  it('shows now serving with its counter and next up per queue', () => {
    render(<BoardView snapshot={snapshot()} timeZone="Asia/Kolkata" />);
    const queue = screen.getByRole('region', { name: 'Walk-ins' });
    expect(within(queue).getByTestId('now-serving').textContent).toContain('A001');
    expect(within(queue).getByTestId('now-serving').textContent).toContain('Chair 2');
    expect(within(queue).getByTestId('next-up').textContent).toContain('A009');
    // as_of is 10:00Z: shown in the location's zone (UTC+5:30), whatever the device's is.
    expect(screen.getByText(/Updated/).textContent).toMatch(/\b(15|03):30\b/);
  });

  it('leads with the short name when names are on, and keeps the ticket beside it', () => {
    const { rerender } = render(
      <BoardView snapshot={{ ...snapshot({ names: true }), names_enabled: false }} />,
    );
    expect(screen.queryByText('Dana A001.')).toBeNull();
    rerender(<BoardView snapshot={snapshot({ names: true })} />);
    const call = screen.getByText('Dana A001.').closest('li')!;
    expect(call.firstElementChild!.textContent).toBe('Dana A001.');
    expect(within(call).getByText('A001')).toBeTruthy();
  });

  it('highlights a new call, not the calls on screen at load, and lets it fade', () => {
    vi.useFakeTimers();
    const { rerender } = render(<BoardView snapshot={snapshot({ called: ['A001'] })} />);
    const item = (ticket: string) => screen.getByText(ticket).closest('li')!;
    expect(item('A001').dataset.highlight).toBe('false');

    rerender(<BoardView snapshot={snapshot({ called: ['A001', 'A002'] })} />);
    expect(item('A002').dataset.highlight).toBe('true');
    expect(item('A001').dataset.highlight).toBe('false');
    // Amber alone is colour; the label says it in words for anyone who can't tell the colour.
    expect(within(item('A002')).getByText('Called')).toBeTruthy();
    expect(within(item('A001')).queryByText('Called')).toBeNull();

    act(() => vi.advanceTimersByTime(HIGHLIGHT_MS + 1_000));
    expect(item('A002').dataset.highlight).toBe('false');
  });

  it('gives several queues equal columns at rest, and the big call only to a fresh call', () => {
    vi.useFakeTimers();
    const two = { queues: 2, called: ['A001', 'B001'] };
    const { rerender, container } = render(
      <BoardView snapshot={snapshot(two)} config={config()} />,
    );
    const body = () => container.querySelector('.qb-body') as HTMLElement;
    expect(body().dataset.arrange).toBe('columns');
    expect(screen.queryByTestId('call-hero')).toBeNull();

    rerender(
      <BoardView
        snapshot={snapshot({ ...two, called: ['A001', 'B001', 'B002'] })}
        config={config()}
      />,
    );
    expect(body().dataset.arrange).toBe('focus-call');
    expect(screen.getByTestId('call-hero').textContent).toContain('B002');
    // The queue name never goes in the big call.
    expect(screen.getByTestId('call-hero').textContent).not.toContain('Colour');

    act(() => vi.advanceTimersByTime(HIGHLIGHT_MS + 1_000));
    expect(body().dataset.arrange).toBe('columns');
  });

  it('arranges Spotlight calls centred and Board as rows; one queue sits on its own', () => {
    vi.useFakeTimers();
    const two = { queues: 2, called: ['A001'] };
    const { rerender, container } = render(
      <BoardView snapshot={snapshot(two)} config={config({ layout: 'spotlight' })} />,
    );
    const body = () => container.querySelector('.qb-body') as HTMLElement;
    rerender(
      <BoardView
        snapshot={snapshot({ ...two, called: ['A001', 'A002'] })}
        config={config({ layout: 'spotlight' })}
      />,
    );
    expect(body().dataset.arrange).toBe('spotlight-call');
    rerender(<BoardView snapshot={snapshot(two)} config={config({ layout: 'board' })} />);
    expect(body().dataset.arrange).toBe('rows');
    rerender(<BoardView snapshot={snapshot()} config={config()} />);
    expect(body().dataset.arrange).toBe('solo');
  });

  it('shows queue names only for several queues and when the screen allows them', () => {
    const { rerender } = render(<BoardView snapshot={snapshot()} config={config()} />);
    expect(screen.queryByRole('heading', { name: 'Walk-ins' })).toBeNull();
    rerender(<BoardView snapshot={snapshot({ queues: 2 })} config={config()} />);
    expect(screen.getByRole('heading', { name: 'Walk-ins' })).toBeTruthy();
    rerender(
      <BoardView snapshot={snapshot({ queues: 2 })} config={config({ showQueueNames: false })} />,
    );
    expect(screen.queryByRole('heading', { name: 'Walk-ins' })).toBeNull();
    // Still a named region for anyone using a screen reader.
    expect(screen.getByRole('region', { name: 'Walk-ins' })).toBeTruthy();
  });

  it('puts the business in the header, applies the theme, and honours the hidden product name', () => {
    const { rerender } = render(
      <BoardView snapshot={snapshot()} config={config({ theme: 'dark' })} />,
    );
    expect(screen.getByText('Harbour Barbers')).toBeTruthy();
    expect(screen.getByText('Main Street')).toBeTruthy();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(screen.getByTestId('product-line').textContent).toContain('QueueThat');
    rerender(<BoardView snapshot={snapshot()} config={config({ hideProductBranding: true })} />);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(screen.getByTestId('product-line').textContent).not.toContain('QueueThat');
  });

  it('keeps the product name hidden until the screen settings load', () => {
    render(<BoardView snapshot={snapshot()} />);
    expect(screen.getByTestId('product-line').textContent).not.toContain('QueueThat');
    // Without the business name yet, the location names the board.
    expect(screen.getByText('Main Street')).toBeTruthy();
  });
});
