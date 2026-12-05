import { afterEach, describe, expect, it } from 'vitest';
import { fitMenu } from './fitMenu.ts';

const box = (top: number, height: number) =>
  ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top }) as DOMRect;

function setUp(anchorTop: number, menuHeight: number) {
  document.body.innerHTML =
    '<div data-testid="call-dock"></div><div id="anchor"><div role="menu"></div></div>';
  const dock = document.querySelector<HTMLElement>('[data-testid="call-dock"]')!;
  const anchor = document.getElementById('anchor')!;
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
  dock.getBoundingClientRect = () => box(700, 80);
  anchor.getBoundingClientRect = () => box(anchorTop, 48);
  menu.getBoundingClientRect = () => box(anchorTop + 52, menuHeight);
  return menu;
}

describe('fitMenu', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });
  it('leaves a menu that fits above the dock alone', () => {
    const menu = setUp(100, 300);
    fitMenu(menu);
    expect(menu.style.bottom).toBe('');
  });
  it('opens upward when the room below runs under the dock', () => {
    const menu = setUp(600, 300);
    fitMenu(menu);
    expect(menu.style.bottom).toBe('100%');
    expect(menu.style.maxHeight).toBe('');
  });
  it('scrolls inside when even the bigger side is too short', () => {
    const menu = setUp(300, 500);
    fitMenu(menu);
    expect(menu.style.maxHeight).not.toBe('');
    expect(menu.style.overflowY).toBe('auto');
  });
});
