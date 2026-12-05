/**
 * Keeps a row's open actions menu on screen above the phone's Call next dock: when there is no
 * room below its trigger it opens upward, and a menu taller than the room scrolls inside.
 */
export function fitMenu(menu: HTMLElement): void {
  const docks = [...document.querySelectorAll<HTMLElement>('[data-testid="call-dock"]')]
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.height > 0)
    .map((r) => r.top);
  const floor = Math.min(window.innerHeight, ...docks) - 8;
  const rect = menu.getBoundingClientRect();
  if (rect.bottom <= floor) return;
  const anchor = (menu.parentElement ?? menu).getBoundingClientRect();
  const above = anchor.top - 8;
  const below = floor - anchor.bottom;
  if (above > below) {
    Object.assign(menu.style, { top: 'auto', bottom: '100%', marginTop: '0', marginBottom: '4px' });
  }
  const room = Math.max(above, below) - 4;
  if (rect.height > room) Object.assign(menu.style, { maxHeight: `${room}px`, overflowY: 'auto' });
}
