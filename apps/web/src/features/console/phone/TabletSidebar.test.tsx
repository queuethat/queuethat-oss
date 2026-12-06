// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TabletSidebar } from './TabletSidebar.tsx';

vi.mock('../../../lib/translation.tsx', () => ({
  useTranslation: () => ({
    t: (key: string) => key.split('.').pop() ?? key,
  }),
}));

vi.mock('../../../layouts/BrandLink.tsx', () => ({ BrandLink: () => <span>brand</span> }));
vi.mock('../../auth/LocationSwitcher.tsx', () => ({
  LocationSwitcher: () => <span>location</span>,
}));

const lines = [
  { id: 'a', name: 'Barber', waiting: 5, state: null },
  { id: 'b', name: 'Colour', waiting: 0, state: 'Paused' },
];

describe('TabletSidebar', () => {
  afterEach(cleanup);

  it('lists lines with their counts, marks the open one, and opens a line on the Queue screen', () => {
    const onLine = vi.fn();
    const onTab = vi.fn();
    render(<TabletSidebar tab="queue" onTab={onTab} lines={lines} lineId="a" onLine={onLine} />);
    expect(screen.getByRole('button', { name: /Barber/ }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(screen.getByRole('button', { name: /Barber/ }).textContent).toContain('5');
    expect(screen.getByRole('button', { name: /Colour/ }).textContent).toContain('Paused');
    fireEvent.click(screen.getByRole('button', { name: /Colour/ }));
    expect(onLine).toHaveBeenCalledWith('b');
    expect(onTab).toHaveBeenCalledWith('queue');
  });

  it('carries the brand and location at the top, in place of the shell header', () => {
    render(<TabletSidebar tab="queue" onTab={vi.fn()} lines={lines} lineId="a" onLine={vi.fn()} />);
    expect(screen.getByText('brand')).toBeTruthy();
    expect(screen.getByText('location')).toBeTruthy();
  });

  it('switches to Today, Inbox and More and marks the open desk screen', () => {
    const onTab = vi.fn();
    render(<TabletSidebar tab="inbox" onTab={onTab} lines={lines} lineId="a" onLine={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'inbox' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: /Barber/ }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'more' }));
    expect(onTab).toHaveBeenCalledWith('more');
  });
});
