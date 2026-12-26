import type { BoardingWave, DockedBus, Game } from '../game';
import type { Point } from '../traffic';

type ArrivalPlan = { dock: number; points: Point[] };
export type RouteEvent =
  | { type: 'dispatched'; bus: DockedBus; points?: Point[]; arrive: () => void }
  | { type: 'arrived' }
  | { type: 'boarding'; wave: BoardingWave; finish: () => void }
  | { type: 'refilled'; departures: { bus: DockedBus; depart: () => void }[] }
  | { type: 'departed' }
  | { type: 'jammed' };

// Only the model decides readiness. The view acknowledges when each visual trip
// is complete, so a change to the animation speed cannot change the game rules.
export class RouteSession {
  private untilBoarding: number | null;
  private wave?: BoardingWave;

  constructor(readonly game: Game, private emit: (event: RouteEvent) => void) {
    // A saved trip can be normalized to an occupied stop during restore.
    this.untilBoarding = game.state.buses.some(bus => bus.status === 'docked') ? .15 : null;
  }

  private get playing() { return this.game.state.phase === 'playing'; }
  get boarding() { return !!this.wave; }

  // The model saves a complete wave atomically. The refill is appended to
  // the queue, but only enters the visible middle after the boarding trip.
  get waitingPassengers() {
    const { queue } = this.game.state;
    const incoming = this.wave?.refilled.length ?? 0;
    return incoming ? queue.slice(0, -incoming) : queue;
  }

  get needsFrame() { return this.untilBoarding !== null; }

  dispatch(id: string, plan?: ArrivalPlan) {
    const result = this.game.dispatch(id, plan?.dock);
    if (result.type === 'drive') {
      const { bus } = result;
      this.emit({ type: 'dispatched', bus, points: plan?.points, arrive: () => {
        if (bus.status !== 'arriving' || !this.game.state.buses.includes(bus)) return;
        this.game.arrive(bus.id);
        if (!this.wave) this.untilBoarding ??= .15;
        this.emit({ type: 'arrived' });
      } });
    }
    return result;
  }

  advance(seconds: number) {
    if (this.untilBoarding === null) return;
    this.untilBoarding -= seconds;
    if (this.untilBoarding > 0) return;
    this.untilBoarding = null;
    if (!this.playing) return;
    const wave = this.game.boardAvailable();
    if (!wave) {
      if (this.game.state.phase === 'jammed') this.emit({ type: 'jammed' });
      return;
    }
    this.wave = wave;
    this.emit({ type: 'boarding', wave, finish: () => {
      if (this.wave !== wave) return;
      this.wave = undefined;
      // Give the next group time to walk to their places in the middle.
      this.untilBoarding = .8;
      const departures = wave.fullBuses.map(bus => ({ bus, depart: () => {
        if (bus.status !== 'leaving' || !this.game.state.buses.includes(bus)) return;
        this.game.depart(bus.id);
        this.emit({ type: 'departed' });
      } }));
      this.emit({ type: 'refilled', departures });
    } });
  }
}
