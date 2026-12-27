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
  let anchor: QueueTop | undefined;
  let previousFocus: HTMLElement | null = null;

  const colors = Object.keys(PALETTE) as BusColor[];

  // The queue is in canvas coordinates. Side lines may sit under a counter,
  // but never put the guide over passengers who can actually board.
  function position(point: QueueTop) {
    anchor = point;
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
      // Keep the pointer centered on the queue even with an even number of colors.
      const active = row.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      const tip = active ? active.offsetLeft + active.offsetWidth / 2 : width / 2;
      const left = Math.max(board.left, Math.min(board.left + point.x - tip, board.right - width));
      root.style.left = left + width / 2 + 'px';
      root.style.top = Math.max(bar.bottom - (tight ? 8 : 5), board.top + point.y - 54) + 'px';
    } else {
      // On a short screen, borrow the stats slot without moving the camera.
      const room = el('.header-actions').getBoundingClientRect().left - el('.brand').getBoundingClientRect().right;
      header.dataset.guide = width <= room ? 'stats' : 'all';
      root.style.left = center + 'px';
      root.style.top = bar.top + (bar.height - row.offsetHeight) / 2 + 'px';
    }
  }

  // Keep each color's button while people are boarding, so a refill cannot
  // interrupt a press or move keyboard focus to a different control.
  const counters = colors.map(color => {
    const button = document.createElement('button');
    button.type = 'button';
    const bubble = document.createElement('span');
    bubble.dataset.route = color;
    bubble.style.setProperty('--paint', PALETTE[color].hex);
    const number = document.createElement('strong');
    const suffix = document.createTextNode('');
    bubble.append(number, suffix);
    button.append(bubble);
    button.addEventListener('click', () => {
      if (selected === color) close();
      else select(color);
    });
    return { color, button, bubble, number, suffix };
  });
  const empty = document.createElement('button');
  empty.type = 'button';
  empty.textContent = '0 waiting';
  empty.setAttribute('aria-label', 'No passengers waiting. Dismiss match guide');
  empty.addEventListener('click', close);

  function render(keyboard = false) {
    if (!anchor) return;
    const focused = document.activeElement;
    const hadFocus = row.contains(focused);
    const visible = counters.filter(({ color }) => counts.has(color) && color !== selected);
    // Keep a selected zero visible after the last match boards.
    const active = counters.find(({ color }) => color === selected);
    if (active) visible.splice(Math.ceil(visible.length / 2), 0, active);
    const descriptions = visible.map(({ color, button, bubble, number, suffix }) => {
      const count = counts.get(color) ?? 0;
      const label = PALETTE[color].name + ', ' + count + ' waiting';
      const chosen = color === selected;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', String(chosen));
      bubble.toggleAttribute('data-selected', chosen);
      number.textContent = String(count);
      suffix.data = chosen ? ' waiting' : '';
      return (chosen ? 'Selected ' : '') + label;
    });
    const buttons = visible.length ? visible.map(item => item.button) : [empty];
    root.toggleAttribute('data-empty', !visible.length);
    if (row.childElementCount !== buttons.length || buttons.some((button, i) => row.children[i] !== button)) {
      row.replaceChildren(...buttons);
    }
    summary.textContent = descriptions.join('. ') || '0 waiting';
    position(anchor);
    if (keyboard || hadFocus) {
      const keep = !keyboard && buttons.find(button => button === focused);
      (keep || active?.button || buttons[0]).focus({ preventScroll: true });
    }
  }

  function update(queue: readonly Person[]) {
    const next = new Map<BusColor, number>();
    for (const { color } of queue) next.set(color, (next.get(color) ?? 0) + 1);
    const changed = colors.some(color => next.get(color) !== counts.get(color));
    counts = next;
    if (changed) render();
    return counts;
  }

  function select(color: BusColor | null, keyboard = false) {
    selected = color;
    onMatch(color);
    render(keyboard);
  }

  function open(point: QueueTop, color: BusColor | null, keyboard: boolean) {
    if (root.hidden) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // A tap over the toolbar should dismiss the guide without triggering an action.
      header.inert = actions.inert = true;
      root.hidden = false;
      if (native) root.showPopover();
    }
    anchor = point;
    select(color, keyboard);
  }

  function close() {
    if (root.hidden) return;
    const restore = root.contains(document.activeElement);
    if (native) root.hidePopover();
    root.hidden = true;
    header.inert = actions.inert = false;
    delete header.dataset.guide;
    anchor = undefined;
    select(null);
    if (restore) previousFocus?.focus({ preventScroll: true });
  }

  row.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const visible = colors.filter(color => counts.has(color));
    if (!visible.length) return;
    const index = selected ? visible.indexOf(selected) : -1;
    const offset = event.key === 'ArrowLeft' ? -1 : 1;
    const start = index < 0 && offset < 0 ? 0 : index;
    select(visible[(start + offset + visible.length) % visible.length], true);
  });
  return { update, open, close, position, select, isOpen: () => !root.hidden, get selected() { return selected; } };
}
