import { PALETTE, type BusColor, type Person } from '../game';
import { el } from './dom';

type QueueTop = { x: number; y: number };

export function createWaitingBoard(onMatch: (color: BusColor | null) => void) {
  const root = el('#waiting');
  const row = el('.waiting-colors');
  const summary = el('#waiting-total');
  const header = el('.site-header');
  const actions = el('.bottom-actions');
  const native = Object.hasOwn(HTMLElement.prototype, 'popover');
  if (!native) root.removeAttribute('popover');
  let counts = new Map<BusColor, number>();
  let selected: BusColor | null = null;
  let previousFocus: HTMLElement | null = null;

  const colors = Object.keys(PALETTE) as BusColor[];

  // The queue is in canvas coordinates. Side lines may sit under a counter,
  // but never put the guide over passengers who can actually board.
  function position(point: QueueTop) {
    const board = el('#scene').getBoundingClientRect();
    const bar = header.getBoundingClientRect();
    const width = row.offsetWidth;
    const clearance = board.top + point.y - bar.bottom;
    const center = bar.left + bar.width / 2;
    const byQueue = clearance >= 34;
    const tight = byQueue && clearance < 43;
    root.toggleAttribute('data-compact', clearance < 52);
    root.toggleAttribute('data-tight', tight);
    root.toggleAttribute('data-header', !byQueue);
    if (byQueue) {
      delete header.dataset.guide;
      // Leave room for the outer bubbles when rotation puts the queue at one side.
      const inset = Math.min(board.width / 2, width / 2 + 8);
      root.style.left = Math.max(board.left + inset, Math.min(board.left + point.x, board.right - inset)) + 'px';
      root.style.top = Math.max(bar.bottom - (tight ? 8 : 5), board.top + point.y - 54) + 'px';
    } else {
      // On a short screen, borrow the stats slot without moving the camera.
      const room = el('.header-actions').getBoundingClientRect().left - el('.brand').getBoundingClientRect().right;
      header.dataset.guide = width <= room ? 'stats' : 'all';
      root.style.left = center + 'px';
      root.style.top = bar.top + (bar.height - row.offsetHeight) / 2 + 'px';
    }
  }

  // Each color owns one button for the whole game, even when its count is zero.
  // Boarding can change the numbers without moving a tap target or losing focus.
  const counters = colors.map(color => {
    const button = document.createElement('button');
    button.type = 'button';
    const bubble = document.createElement('span');
    bubble.dataset.route = color;
    bubble.style.setProperty('--paint', PALETTE[color].hex);
    const number = document.createElement('strong');
    bubble.append(number);
    button.append(bubble);
    button.addEventListener('click', () => select(selected === color ? null : color));
    row.append(button);
    return { color, button, bubble, number };
  });

  function render() {
    if (root.hidden) return;
    const descriptions = counters.map(({ color, button, bubble, number }) => {
      const count = counts.get(color) ?? 0;
      const label = PALETTE[color].name + ', ' + count + ' waiting';
      const chosen = color === selected;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', String(chosen));
      bubble.toggleAttribute('data-selected', chosen);
      bubble.toggleAttribute('data-zero', count === 0);
      if (number.textContent !== String(count)) number.textContent = String(count);
      return (chosen ? 'Selected ' : '') + label;
    });
    summary.textContent = descriptions.join('. ');
  }

  function update(queue: readonly Person[]) {
    const next = new Map<BusColor, number>();
    for (const { color } of queue) next.set(color, (next.get(color) ?? 0) + 1);
    const changed = colors.some(color => next.get(color) !== counts.get(color));
    counts = next;
    if (changed) render();
    return counts;
  }

  function select(color: BusColor | null) {
    selected = color;
    // Counts alone leave the toolbar usable. During a highlight, the first
    // tap over a control still dismisses the guide without firing the action.
    header.inert = actions.inert = color !== null;
    onMatch(color);
    render();
  }

  function open(point: QueueTop, keyboard: boolean) {
    if (root.hidden) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      root.hidden = false;
      if (native) root.showPopover();
    }
    select(null);
    position(point);
    if (keyboard) counters[0].button.focus({ preventScroll: true });
  }

  function close() {
    if (root.hidden) return;
    const restore = root.contains(document.activeElement);
    if (native) root.hidePopover();
    root.hidden = true;
    delete header.dataset.guide;
    select(null);
    if (restore) previousFocus?.focus({ preventScroll: true });
  }

  row.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    // Follow the visible order. Only activating a button chooses its color.
    const index = counters.findIndex(({ button }) => button === document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const offset = event.key === 'ArrowLeft' ? -1 : 1;
    counters[(index + offset + counters.length) % counters.length].button.focus({ preventScroll: true });
  });
  return { update, open, close, position, isOpen: () => !root.hidden };
}
