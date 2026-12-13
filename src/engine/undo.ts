import { makePassengers } from './levels';
import { collisionFor, QUEUE_SIZE, STOP_COUNT, type Bus, type GameState } from './model';
import { validProgress } from './validation';

// Only one bus changes from yard to dispatched between history entries.
// The seed reproduces the original line order. Retain just the people still
// waiting in the middle and the handful of stops that were in use.
export interface UndoCheckpoint {
  crowdSeed: number;
  moves: number;
  dispatched: string;
  stops: { id: string; dock: number; filled: number }[];
  queue: number[];
}

export function checkpoint(state: GameState, dispatched: string): UndoCheckpoint {
  const stops: UndoCheckpoint['stops'] = [];
  for (const bus of state.buses) {
    if (bus.status === 'arriving' || bus.status === 'docked') {
      stops.push({ id: bus.id, dock: bus.dock, filled: bus.filled });
    }
  }
  return {
    crowdSeed: state.crowdSeed, moves: state.moves, dispatched, stops,
    queue: state.queue.map(person => person.id),
  };
}

export function rewind(state: GameState, previous: UndoCheckpoint, passengers = makePassengers(state.buses, state.crowdSeed)): GameState {
  const buses = state.buses.map((bus): Bus => {
    if (bus.id === previous.dispatched || bus.status === 'yard') return { ...bus, status: 'yard', dock: null, filled: 0 };
    const stop = previous.stops.find(entry => entry.id === bus.id);
    if (stop) return { ...bus, status: 'docked', dock: stop.dock, filled: stop.filled };
    return { ...bus, status: 'gone', dock: null, filled: bus.capacity };
  });
  const boarded = buses.reduce((sum, bus) => sum + bus.filled, 0);
  const queue = previous.queue.map(id => passengers[id]);
  // IDs are assigned in the same alternating order that refillQueue consumes.
  const drawn = boarded + queue.length;
  const lines: GameState['lines'] = [[], []];
  for (const person of passengers.slice(drawn)) lines[person.lane].push(person);
  return { ...state, buses, queue, lines, boarded, moves: previous.moves, nextLine: drawn % 2 ? 1 : 0, phase: 'playing' };
}

export function validCheckpoint(input: unknown, state: GameState): input is UndoCheckpoint {
  try {
    const saved = input as UndoCheckpoint;
    if (!saved || saved.crowdSeed !== state.crowdSeed || saved.moves !== state.moves - 1 ||
        !Array.isArray(saved.stops) || saved.stops.length >= STOP_COUNT ||
        !Array.isArray(saved.queue) || saved.queue.length > QUEUE_SIZE ||
        !saved.queue.every(id => Number.isInteger(id) && id >= 0 && id < state.totalPassengers)) return false;
    const index = state.buses.findIndex(bus => bus.id === saved.dispatched);
    if (index < 0 || state.buses[index].status === 'yard') return false;
    if (new Set(saved.stops.map(stop => stop.id)).size !== saved.stops.length) return false;
    for (const stop of saved.stops) {
      const bus = state.buses.find(bus => bus.id === stop.id);
      if (!bus || bus.status === 'yard' || bus.id === saved.dispatched || stop.filled > bus.filled ||
          (bus.dock !== null && bus.dock !== stop.dock)) return false;
    }
    const passengers = makePassengers(state.buses, state.crowdSeed);
    const before = rewind(state, saved, passengers);
    return before.buses.every((bus, i) => bus.filled <= state.buses[i].filled) &&
      !collisionFor(before.buses[index], before.buses) && validProgress(before, state.buses, passengers);
  } catch { return false; }
}
