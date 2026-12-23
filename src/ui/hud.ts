import { PALETTE, collisionFor, type Bus, type Game } from '../game';
import type { DepotScene } from '../scene';
import type { Save } from '../storage';
import { el, icon } from './dom';

const names = ['The morning shuffle', 'A colorful commute', 'Room for everyone', 'The scenic route', 'Rush-hour daydream', 'All aboard, again'];
let messageTimer: ReturnType<typeof setTimeout>;
export function say(text: string, warning = false, duration = 4000) {
  clearTimeout(messageTimer); el('#status').textContent = text;
  el('#status-strip').hidden = false;
  el('#status-strip').classList.toggle('warning', warning);
  if (duration) messageTimer = setTimeout(() => {
    el('#status-strip').classList.remove('warning');
    el('#status').textContent = ''; el('#status-strip').hidden = true;
  }, duration);
}
export function updatePreferences(progress: Pick<Save, 'sound' | 'winVoice' | 'fast'>) {
  el('#sound .setting-icon').innerHTML = icon(progress.sound ? 'sound' : 'mute');
  el('#sound-value').textContent = progress.sound ? 'On' : 'Off';
  el('#sound').setAttribute('aria-pressed', String(progress.sound));
  el('#win-voice').setAttribute('aria-pressed', String(progress.winVoice === true));
  el('#voice-value').textContent = progress.winVoice ? 'On' : 'Off';
  el('#speed-value').textContent = progress.fast ? '2×' : '1×';
  el('#speed').setAttribute('aria-pressed', String(progress.fast));
}

type View = Pick<DepotScene, 'screenDirection' | 'busScreenPosition'>;

function syncBusView(button: HTMLButtonElement, bus: Bus, scene: View) {
  const direction = scene.screenDirection(bus.direction);
  const arrow = { N: '↑', NE: '↗', E: '→', SE: '↘', S: '↓', SW: '↙', W: '←', NW: '↖' }[direction];
  const heading = { N: 'north', NE: 'northeast', E: 'east', SE: 'southeast', S: 'south', SW: 'southwest', W: 'west', NW: 'northwest' }[direction];
  const label = PALETTE[bus.color].symbol + ' ' + PALETTE[bus.color].name + ' ' + arrow + ' · ' +
    (bus.status === 'yard' ? bus.capacity + ' seats' : bus.filled + '/' + bus.capacity);
  if (button.textContent !== label) button.textContent = label;
  button.setAttribute('aria-label', PALETTE[bus.color].name + ' bus ' + (Number(bus.id.slice(4)) + 1) + ', facing ' +
    heading + ', ' + bus.capacity + ' seats, ' +
    (bus.status === 'yard' ? (button.dataset.clear === 'true' ? 'clear exit' : 'blocked exit') : bus.status));
  const screen = scene.busScreenPosition(bus.id);
  if (screen) { button.dataset.screenX = String(screen.x); button.dataset.screenY = String(screen.y); }
}

function setText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

export function createHud(selectBus: (id: string) => void) {
  const root = el('#bus-controls');
  const controls = new Map<string, HTMLButtonElement>();
  const board = el('#scene');
  const badge = el('#level-badge'), number = el('#current-level'), name = el('#level-name');
  const readouts = document.querySelectorAll<HTMLElement>('.stop-readout .count');
  const meters = document.querySelectorAll<HTMLElement>('.stop-readout .berths');
  const left = el('#buses-left'), boarded = el('#boarded'), total = el('#total');
  const bar = el('#progress-bar'), progress = el('.board-progress'), stops = el('#stops-status');
  const undo = el<HTMLButtonElement>('#undo');

  function reset() {
    controls.clear();
    root.replaceChildren();
  }

  function updateView(game: Game, scene: View) {
    for (const bus of game.state.buses) {
      const button = controls.get(bus.id);
      if (button && !button.hidden) syncBusView(button, bus, scene);
    }
  }

  function update(game: Game, scene: View, boarding: boolean, yardChanged: boolean) {
    const s = game.state;
    board.dataset.boarding = String(boarding);
    board.dataset.inTransit = String(s.buses.filter(bus => bus.status === 'arriving' || bus.status === 'leaving').length);
    undo.disabled = !game.history.length;
    const level = String(s.level).padStart(2, '0');
    setText(number, level);
    badge.setAttribute('aria-label', 'Level ' + level + ' · Change level');
    setText(name, names[(s.level - 1) % names.length]);
    setText(left, String(game.remaining));
    setText(boarded, String(s.boarded));
    setText(total, ' / ' + s.totalPassengers);
    const percent = s.boarded / s.totalPassengers * 100;
    bar.style.width = percent + '%';
    progress.setAttribute('aria-valuenow', String(Math.round(percent)));
    const count = game.availableStops.length;
    setText(stops, count + (count === 1 ? ' stop open' : ' stops open'));
    for (const label of readouts) setText(label, count + ' open');
    for (const meter of meters) {
      Array.from(meter.children).forEach((segment, i) => segment.classList.toggle('taken', i >= count));
    }

    const waiting = new Set(s.queue.map(person => person.color));
    const added = document.createDocumentFragment();
    for (const bus of s.buses) {
      let button = controls.get(bus.id);
      if (!button) {
        const id = bus.id;
        button = document.createElement('button');
        button.type = 'button';
        button.dataset.busId = id;
        button.dataset.color = bus.color;
        button.style.setProperty('--bus-color', PALETTE[bus.color].hex);
        button.addEventListener('click', () => selectBus(id));
        controls.set(id, button);
        added.append(button);
      }
      const matches = String(waiting.has(bus.color));
      if (button.dataset.matches !== matches) button.dataset.matches = matches;
      const clear = bus.status !== 'yard' ? 'false' : yardChanged || button.dataset.clear === undefined
        ? String(!collisionFor(bus, s.buses)) : button.dataset.clear;
      // A bus left in the yard keeps its screen position and seat count.
      if (button.dataset.clear === clear && button.dataset.status === bus.status &&
          (bus.status === 'yard' || bus.status === 'gone')) continue;
      button.dataset.clear = clear;
      button.dataset.status = bus.status;
      button.disabled = bus.status !== 'yard';
      button.hidden = bus.status === 'gone';
      syncBusView(button, bus, scene);
    }
    if (added.childNodes.length) root.append(added);
  }

  function highlight(id: string) {
    root.querySelector('.hinted')?.classList.remove('hinted');
    controls.get(id)?.classList.add('hinted');
  }
  return { reset, update, updateView, highlight };
}
