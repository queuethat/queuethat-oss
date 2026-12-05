import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sheet, detentHeight, settleSheet, type SheetDetent, type SheetProps } from './Sheet.tsx';

afterEach(cleanup);

function Harness(props: Partial<SheetProps> & { onClosed?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) props.onClosed?.();
        }}
        title="Ana R."
        resizeLabel="Resize"
        closeLabel="Close"
        {...props}
      >
        <input aria-label="Note" />
      </Sheet>
    </>
  );
}

async function openSheet(props: Partial<SheetProps> & { onClosed?: () => void } = {}) {
  const user = userEvent.setup();
  render(<Harness {...props} />);
  await user.click(screen.getByRole('button', { name: 'Open' }));
  return { user, dialog: screen.getByRole('dialog', { name: 'Ana R.' }) };
}

describe('settleSheet', () => {
  const geo = { viewport: 800, detents: ['half', 'full'] satisfies SheetDetent[] };

  it('snaps to the detent nearest the released height', () => {
    expect(settleSheet(geo, 'half', -150)).toBe('full');
    expect(settleSheet(geo, 'half', -40)).toBe('half');
    expect(settleSheet(geo, 'full', 80)).toBe('full');
    expect(settleSheet(geo, 'full', 300)).toBe('half');
  });

  it('closes below a quarter of the viewport', () => {
    const half = detentHeight('half', 800);
    expect(settleSheet(geo, 'half', half - 199)).toBe('closed');
    expect(settleSheet(geo, 'half', half - 201)).toBe('half');
  });

  it('a flick moves one step in its direction, whatever the distance', () => {
    expect(settleSheet(geo, 'half', -20, -0.8)).toBe('full');
    expect(settleSheet(geo, 'full', 20, 0.8)).toBe('half');
    expect(settleSheet(geo, 'half', 20, 0.8)).toBe('closed');
    expect(settleSheet(geo, 'full', -20, -0.8)).toBe('full');
    expect(settleSheet({ viewport: 800, detents: ['full'] }, 'full', 20, 0.8)).toBe('closed');
    // A fast long drag is not held back to one step.
    expect(settleSheet(geo, 'full', 700, 2)).toBe('closed');
    // Below the flick speed the distance decides.
    expect(settleSheet(geo, 'full', 20, 0.3)).toBe('full');
  });

  it('never rests at a detent the sheet does not allow', () => {
    expect(settleSheet({ viewport: 800, detents: ['full'] }, 'full', 300)).toBe('full');
  });
});

describe('Sheet', () => {
  it('is a labelled modal dialog that opens at the initial height', async () => {
    const { dialog } = await openSheet({ initial: 'full' });
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog.getAttribute('data-detent')).toBe('full');
    expect((dialog as HTMLDialogElement).open).toBe(true);
  });

  it('starts focus on the title, so a screen reader announces the sheet, not the grabber', async () => {
    await openSheet();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Ana R.' }));
  });

  it('the grabber button toggles half and full height', async () => {
    const { user, dialog } = await openSheet();
    const grabber = screen.getByRole('button', { name: 'Resize' });
    expect(dialog.getAttribute('data-detent')).toBe('half');
    expect(grabber.getAttribute('aria-expanded')).toBe('false');
    await user.click(grabber);
    expect(dialog.getAttribute('data-detent')).toBe('full');
    expect(grabber.getAttribute('aria-expanded')).toBe('true');
    await user.click(grabber);
    expect(dialog.getAttribute('data-detent')).toBe('half');
  });

  it('has no resize button with a single detent', async () => {
    await openSheet({ detents: ['full'] });
    expect(screen.queryByRole('button', { name: 'Resize' })).toBeNull();
  });

  it('Escape closes it', async () => {
    const onClosed = vi.fn();
    const { dialog } = await openSheet({ onClosed });
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the close button is there for keyboard and screen reader users without a leading action', async () => {
    const onClosed = vi.fn();
    const { user } = await openSheet({ onClosed });
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('shows leading and trailing actions instead of the close button', async () => {
    await openSheet({
      leading: <button type="button">Cancel</button>,
      trailing: <button type="button">Add</button>,
    });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  it('dismissGuard returning false keeps it open', async () => {
    const guard = vi.fn(() => false);
    const onClosed = vi.fn();
    const { user, dialog } = await openSheet({ dismissGuard: guard, onClosed });
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(guard).toHaveBeenCalledTimes(2);
    expect(onClosed).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('focuses the given element on open', async () => {
    function WithFocus() {
      const [open, setOpen] = useState(true);
      return (
        <Sheet
          open={open}
          onOpenChange={setOpen}
          title="Add a guest"
          resizeLabel="Resize"
          closeLabel="Close"
          initialFocusRef={{
            get current() {
              return document.getElementById('name');
            },
          }}
        >
          <input id="name" aria-label="Name" />
        </Sheet>
      );
    }
    render(<WithFocus />);
    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
  });

  it('a drag down on the header past the close line closes it', async () => {
    const onClosed = vi.fn();
    const { dialog } = await openSheet({ onClosed });
    const header = screen.getByRole('button', { name: 'Resize' }).parentElement!;
    fireEvent.pointerDown(header, { pointerId: 1, button: 0, clientY: 300 });
    fireEvent.pointerMove(header, { pointerId: 1, clientY: 600 });
    expect(dialog.style.transform).toMatch(/translateY/);
    fireEvent.pointerUp(header, { pointerId: 1, clientY: 900 });
    expect(onClosed).toHaveBeenCalledTimes(1);
  });
});
