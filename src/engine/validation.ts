import { MAX_YARD_SIDE, MAX_YARD_AREA, PARKING_CELL } from '../yard';
import { makeLevel } from './levels';
import { PALETTE, QUEUE_SIZE, STOP_COUNT, type GameState } from './model';

export function validState(input: unknown): input is GameState {
  try {
    const s = input as GameState;
    if (!validLevelMetadata(s)) return false;
    if (!Number.isInteger(s.crowdSeed) || s.crowdSeed < 0 || s.crowdSeed > 0xffffffff) return false;
    const initial = makeLevel(s.level, s.yard, s.crowdSeed);
    const people = [...initial.queue, ...initial.lines.flat()];
    return s.seed === initial.seed && s.buses.length === initial.buses.length &&
      s.totalPassengers === initial.totalPassengers && validProgress(s, initial.buses, people);
  } catch { return false; }
}

// A restored undo uses the already validated fleet, so it needn't generate a
// dense level on the main thread just to check the preceding boarding state.
export function validProgress(s: GameState, fleet: GameState['buses'], passengers: GameState['queue']): boolean {
  if (!Array.isArray(s.queue) ||
    s.queue.length !== Math.min(QUEUE_SIZE, s.totalPassengers - s.boarded) || !Array.isArray(s.lines) || s.lines.length !== 2 ||
    ![0, 1].includes(s.nextLine) || !['playing', 'jammed', 'won'].includes(s.phase)) return false;
  if (![s.moves, s.bumps, s.boarded].every(n => Number.isInteger(n) && n >= 0)) return false;
  const occupied = new Set<number>();
  for (let i = 0; i < s.buses.length; i++) {
    const b = s.buses[i], ref = fleet[i];
    if (!['yard', 'arriving', 'docked', 'leaving', 'gone'].includes(b.status) ||
      !Number.isInteger(b.filled) || b.filled < 0 || b.filled > b.capacity) return false;
    for (const key of ['id', 'x', 'y', 'length', 'direction', 'color', 'capacity'] as const) if (b[key] !== ref[key]) return false;
    if ((b.status === 'yard' || b.status === 'arriving') && b.filled !== 0) return false;
    if (b.status === 'docked' && b.filled === b.capacity) return false;
    if ((b.status === 'gone' || b.status === 'leaving') && b.filled !== b.capacity) return false;
    if (b.status === 'yard' || b.status === 'gone') { if (b.dock !== null) return false; }
    else {
      if (b.dock === null || !Number.isInteger(b.dock) || b.dock < 0 || b.dock >= STOP_COUNT || occupied.has(b.dock)) return false;
      occupied.add(b.dock);
    }
  }
  if (s.phase === 'jammed' && (occupied.size !== STOP_COUNT ||
    s.buses.some(bus => bus.status === 'arriving' || bus.status === 'leaving' ||
      (bus.status === 'docked' && s.queue.some(person => person.color === bus.color))))) return false;
  if ((s.phase === 'won') !== s.buses.every(bus => bus.status === 'gone')) return false;
  if (s.moves !== s.buses.filter(bus => bus.status !== 'yard').length) return false;
  const originalPeople = new Map(passengers.map(p => [p.id, p]));
  const people = [...s.queue, ...s.lines.flat()];
  const seen = new Set<number>();
  for (const p of people) {
    const ref = originalPeople.get(p.id);
    if (!ref || ref.color !== p.color || ref.lane !== p.lane || seen.has(p.id)) return false;
    seen.add(p.id);
  }
  const drawn = s.boarded + s.queue.length;
  if (s.nextLine !== drawn % 2 || s.queue.some(p => p.id >= drawn)) return false;
  for (const lane of [0, 1] as const) {
    const firstId = drawn + (lane === s.nextLine ? 0 : 1);
    if (s.lines[lane].some((p, i) => p.lane !== lane || p.id !== firstId + 2 * i)) return false;
  }
  if (s.boarded !== s.buses.reduce((n, b) => n + b.filled, 0)) return false;
  return Object.keys(PALETTE).every(color =>
    people.filter(p => p.color === color).length + s.buses.filter(b => b.color === color).reduce((n, b) => n + b.filled, 0)
    === fleet.filter(b => b.color === color).reduce((n, b) => n + b.capacity, 0));
}

export function validLevelMetadata(s: Pick<GameState, 'level' | 'yard'> | null | undefined): s is Pick<GameState, 'level' | 'yard'> {
  return !!s && Number.isInteger(s.level) && s.level >= 1 && s.level <= 9999 && !!s.yard &&
    (s.yard.busTarget === undefined || (Number.isInteger(s.yard.busTarget) && s.yard.busTarget >= 1 && s.yard.busTarget <= 100 &&
      s.yard.busTarget <= Math.floor(s.yard.width / PARKING_CELL) * Math.floor(s.yard.height / PARKING_CELL))) &&
    s.yard.width >= (s.yard.busTarget ? 5.5 : 6.5) && s.yard.height >= (s.yard.busTarget ? 4.5 : 6.5) &&
    [s.yard.width, s.yard.height].every(n => Number.isFinite(n) && n <= MAX_YARD_SIDE &&
      (s.yard.busTarget ? n === Math.round(n * 100) / 100 : n * 2 === Math.round(n * 2))) &&
    s.yard.width * s.yard.height <= MAX_YARD_AREA;
}
