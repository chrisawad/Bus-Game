import { DEFAULT_YARD, type YardSize } from './yard';
import { boardWave, safeHint } from './engine/boarding';
import { makeLevel } from './engine/levels';
import {
  clone, collisionFor, moveBus, STOP_COUNT,
  type BoardingWave, type Bus, type Collision, type DockedBus, type GameState,
} from './engine/model';
import { checkpoint, rewind, validCheckpoint, type UndoCheckpoint } from './engine/undo';

export { BUS_SCALE, DEFAULT_YARD, type YardSize } from './yard';
export * from './engine/model';
export { makeLevel, makeLevelAsync, refillQueue } from './engine/levels';
export { validState, validLevelMetadata } from './engine/validation';
export { validCheckpoint, type UndoCheckpoint } from './engine/undo';

export type DispatchResult =
  | { type: 'drive'; bus: DockedBus }
  | { type: 'bump'; bus: Bus; collision: Collision }
  | { type: 'full' }
  | { type: 'busy' };

export class Game {
  state: GameState;
  readonly history: UndoCheckpoint[] = [];
  constructor(level = 1, restored?: GameState, yard: YardSize = DEFAULT_YARD, crowdSeed?: number) {
    this.state = restored ? normalizeRestored(clone(restored)) : makeLevel(level, yard, crowdSeed);
  }
  get availableStops() {
    return Array.from({ length: STOP_COUNT }, (_, i) => i).filter(i =>
      !this.state.buses.some(bus => bus.status !== 'gone' && bus.dock === i));
  }
  get remaining() { return this.state.buses.filter(bus => bus.status !== 'gone').length; }
  get activeAnimations() { return this.state.buses.some(bus => bus.status === 'arriving' || bus.status === 'leaving'); }
  get movable() { return this.state.buses.filter(bus => bus.status === 'yard' && !collisionFor(bus, this.state.buses)); }
  get undoCheckpoint() { return this.history.at(-1); }
  restoreUndo(saved: unknown): boolean {
    if (!validCheckpoint(saved, this.state)) return false;
    this.history.splice(0, this.history.length, clone(saved));
    return true;
  }
  dispatch(id: string, preferredDock?: number): DispatchResult {
    const bus = this.state.buses.find(bus => bus.id === id);
    if (!bus || bus.status !== 'yard' || this.state.phase !== 'playing') return { type: 'busy' };
    const stops = this.availableStops;
    if (!stops.length) return { type: 'full' };
    const collision = collisionFor(bus, this.state.buses);
    if (collision) {
      this.state.bumps++;
      return { type: 'bump', bus, collision };
    }
    this.history.push(checkpoint(this.state, id));
    if (this.history.length > 40) this.history.shift();
    const dock = preferredDock !== undefined && stops.includes(preferredDock) ? preferredDock : stops[0];
    this.state.moves++;
    return { type: 'drive', bus: moveBus(bus, { status: 'arriving', dock }) };
  }
  arrive(id: string) {
    const bus = this.state.buses.find(bus => bus.id === id);
    if (bus?.status === 'arriving') moveBus(bus, { status: 'docked', dock: bus.dock });
  }
  boardAvailable(): BoardingWave | null {
    if (this.state.phase !== 'playing') return null;
    const wave = boardWave(this.state);
    if (!wave) this.checkEnd();
    return wave;
  }
  depart(id: string) {
    const bus = this.state.buses.find(bus => bus.id === id);
    if (bus?.status === 'leaving') moveBus(bus, { status: 'gone', dock: null });
    this.checkEnd();
  }
  checkEnd() {
    if (this.state.buses.every(bus => bus.status === 'gone')) this.state.phase = 'won';
    else if (!this.activeAnimations && !this.availableStops.length &&
      !this.state.buses.some(bus => bus.status === 'docked' && this.state.queue.some(person => person.color === bus.color) && bus.filled < bus.capacity)) {
      this.state.phase = 'jammed';
    }
  }
  undo() {
    const previous = this.history.pop();
    if (!previous) return false;
    this.state = rewind(this.state, previous);
    return true;
  }
  hint() {
    const stops = this.availableStops;
    return stops.length ? safeHint(this.state, this.movable, stops) : null;
  }
}

export function normalizeRestored(state: GameState) {
  for (const bus of state.buses) {
    if (bus.status === 'arriving') moveBus(bus, { status: 'docked', dock: bus.dock });
    if (bus.status === 'leaving') moveBus(bus, { status: 'gone', dock: null });
  }
  if (state.buses.every(bus => bus.status === 'gone')) state.phase = 'won';
  return state;
}
