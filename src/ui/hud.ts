import { PALETTE, collisionFor, type Bus, type BusColor, type Game } from '../game';
import type { RouteSession } from '../engine/route-session';
import type { DepotScene } from '../scene';
import type { Save } from '../storage';
import { createWaitingBoard } from './waiting';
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
export function updatePreferences(progress: Pick<Save, 'sound' | 'winVoice' | 'fast' | 'matchGuide'>) {
  const guide = progress.matchGuide ?? true;
  el('#match-guide').setAttribute('aria-pressed', String(guide));
  el('#match-value').textContent = guide ? 'On' : 'Off';
  el('#waiting').hidden = !guide;
  el('#sound .setting-icon').innerHTML = icon(progress.sound ? 'sound' : 'mute');
  el('#sound-value').textContent = progress.sound ? 'On' : 'Off';
  el('#sound').setAttribute('aria-pressed', String(progress.sound));
  el('#win-voice').setAttribute('aria-pressed', String(progress.winVoice === true));
  el('#voice-value').textContent = progress.winVoice ? 'On' : 'Off';
  el('#speed-value').textContent = progress.fast ? '2×' : '1×';
  el('#speed').setAttribute('aria-pressed', String(progress.fast));
}

type View = Pick<DepotScene, 'screenDirection' | 'busScreenPosition'>;

function createBusControl({ id, color }: Bus, selectBus: (id: string) => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.busId = id;
  button.dataset.color = color;
  button.style.setProperty('--bus-color', PALETTE[color].hex);
  button.addEventListener('click', () => selectBus(id));
  const title = document.createElement('strong');
  const direction = document.createElement('span');
  title.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><use href="#route-${color}"/></svg>${PALETTE[color].name}`;
  title.append(direction);
  const seats = document.createElement('span');
  const waiting = document.createElement('span');
  waiting.id = id + '-waiting';
  waiting.className = 'bus-waiting';
  button.setAttribute('aria-describedby', waiting.id);
  button.append(title, seats, waiting);
  return { button, direction, seats, waiting };
}

function syncBusView(control: ReturnType<typeof createBusControl>, bus: Bus, scene: View) {
  const { button, seats } = control;
  const direction = scene.screenDirection(bus.direction);
  const arrow = { N: '↑', NE: '↗', E: '→', SE: '↘', S: '↓', SW: '↙', W: '←', NW: '↖' }[direction];
  const heading = { N: 'north', NE: 'northeast', E: 'east', SE: 'southeast', S: 'south', SW: 'southwest', W: 'west', NW: 'northwest' }[direction];
  setText(control.direction, arrow);
  setText(seats, bus.status === 'yard' ? bus.capacity + ' seats' : bus.filled + '/' + bus.capacity);
  button.setAttribute('aria-label', PALETTE[bus.color].name + ' bus ' + (Number(bus.id.slice(4)) + 1) + ', facing ' +
    heading + ', ' + bus.capacity + ' seats, ' +
    (bus.status === 'yard' ? (button.dataset.clear === 'true' ? 'clear exit' : 'blocked exit') : bus.status));
  const screen = scene.busScreenPosition(bus.id);
  if (screen) { button.dataset.screenX = String(screen.x); button.dataset.screenY = String(screen.y); }
}

function setText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

export function createHud(selectBus: (id: string) => void, onMatch: (color: BusColor | null) => void) {
  const root = el('#bus-controls');
  const waiting = createWaitingBoard(onMatch);
  const controls = new Map<string, ReturnType<typeof createBusControl>>();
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
      const control = controls.get(bus.id);
      if (control && !control.button.hidden) syncBusView(control, bus, scene);
    }
  }

  function update(session: RouteSession, scene: View, yardChanged: boolean) {
    const { game } = session;
    const s = game.state;
    board.dataset.boarding = String(session.boarding);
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

    const counts = waiting.update(session.waitingPassengers);
    // A docked bus can still have a match in the incoming refill. Keep its
    // pending boarding state separate from the count visible to the player.
    const matchable = session.boarding ? new Set(s.queue.map(person => person.color)) : counts;
    const added = document.createDocumentFragment();
    for (const bus of s.buses) {
      let control = controls.get(bus.id);
      if (!control) {
        control = createBusControl(bus, selectBus);
        controls.set(bus.id, control);
        added.append(control.button);
      }
      const { button } = control;
      const count = counts.get(bus.color) ?? 0;
      setText(control.waiting, count + ' waiting');
      control.waiting.classList.toggle('has-passengers', count > 0);
      const matches = String(matchable.has(bus.color));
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
      syncBusView(control, bus, scene);
    }
    if (added.childNodes.length) root.append(added);
  }

  let hintMessage = '';
  function clearHint() {
    root.querySelector('.hinted')?.classList.remove('hinted');
    if (el('#status').textContent === hintMessage) el('#status-strip').hidden = true;
    hintMessage = '';
  }

  function highlight(id: string, message: string) {
    controls.get(id)?.button.classList.add('hinted');
    hintMessage = message;
    say(message);
  }
  return { reset, update, updateView, highlight, clearHint, clearMatch: waiting.clear };
}
