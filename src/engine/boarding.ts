import { refillQueue } from './levels';
import { moveBus, type BoardingWave, type Bus, type DockedBus, type GameState } from './model';

// The hint preview and live game must use identical seat and queue rules.
export function boardWave(state: GameState): BoardingWave | null {
  const boardings: BoardingWave['boardings'] = [];
  const fullBuses: DockedBus[] = [];
  const selected = new Set<number>();
  const ready = state.buses.filter(bus => bus.status === 'docked').sort((a, b) => a.dock - b.dock);
  for (const bus of ready) {
    for (const person of state.queue) {
      if (person.color !== bus.color || selected.has(person.id) || bus.filled >= bus.capacity) continue;
      selected.add(person.id); boardings.push({ person, bus });
      bus.filled++; state.boarded++;
    }
    if (bus.filled === bus.capacity) fullBuses.push(moveBus(bus, { status: 'leaving', dock: bus.dock }));
  }
  if (!boardings.length) return null;
  state.queue = state.queue.filter(person => !selected.has(person.id));
  return { boardings, fullBuses, refilled: refillQueue(state) };
}

// A legal dispatch can only jam the depot when it takes the last stop.
// Treat in-flight arrivals as docked, then run waves until a bus fills or
// no passenger can board. Only buses and line arrays change in the preview.
export function safeHint(state: GameState, movable: Bus[], stops: number[]): Bus | null {
  const waiting = new Set(state.queue.map(person => person.color));
  const preferred = movable.filter(bus => waiting.has(bus.color));
  const fallback = movable.filter(bus => !waiting.has(bus.color)).reverse();
  const candidates = preferred.concat(fallback);
  if (stops.length > 1 || state.buses.some(bus => bus.status === 'leaving')) return candidates[0] ?? null;

  const occupied = state.buses.filter(bus => bus.status === 'arriving' || bus.status === 'docked');
  const tried = new Set<string>();
  for (const candidate of candidates) {
    const key = candidate.color + ':' + candidate.capacity;
    if (tried.has(key)) continue;
    tried.add(key);
    const preview: GameState = {
      ...state,
      buses: [
        ...occupied.map(bus => ({ ...bus, status: 'docked' as const })),
        { ...candidate, status: 'docked', dock: stops[0] },
      ],
      lines: [state.lines[0].slice(), state.lines[1].slice()],
    };
    let wave: BoardingWave | null;
    while ((wave = boardWave(preview))) {
      if (wave.fullBuses.length) return candidate;
    }
  }
  return null;
}
