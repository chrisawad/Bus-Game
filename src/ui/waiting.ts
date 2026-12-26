import { PALETTE, type BusColor, type Person } from '../game';
import { routeSymbol } from '../route-symbols';
import { el } from './dom';

export function createWaitingBoard(onMatch: (color: BusColor | null) => void) {
  const root = el('#waiting');
  let selected: BusColor | null = null;

  // Keep all six targets in place while a boarding wave changes the counts.
  const controls = (Object.keys(PALETTE) as BusColor[]).map(color => {
    const { name, hex } = PALETTE[color];
    const symbol = routeSymbol(color);
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.route = color;
    button.style.setProperty('--route-color', hex);
    button.setAttribute('aria-pressed', 'false');
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path id="route-${color}" fill-rule="evenodd" d="${symbol.path}"/></svg><span></span>`;
    button.addEventListener('click', () => select(selected === color ? null : color));
    root.append(button);
    return { button, color, label: name + ' ' + symbol.name, value: button.querySelector('span')! };
  });

  function select(color: BusColor | null) {
    if (selected === color) return;
    selected = color;
    for (const item of controls) item.button.setAttribute('aria-pressed', String(item.color === color));
    onMatch(color);
  }

  function update(queue: readonly Person[]) {
    const counts = new Map<BusColor, number>();
    for (const { color } of queue) counts.set(color, (counts.get(color) ?? 0) + 1);
    if (selected && !counts.has(selected)) select(null);
    for (const { button, color, label, value } of controls) {
      const count = counts.get(color) ?? 0;
      if (value.textContent === String(count)) continue;
      button.disabled = count === 0;
      value.textContent = String(count);
      button.setAttribute('aria-label', `${label}, ${count} waiting`);
      button.title = `${label} · ${count} waiting` + (count ? ' · Highlight buses' : '');
    }
    return counts;
  }

  return { update, clear: () => select(null) };
}
