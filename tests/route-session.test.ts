import { afterEach, expect, it, vi } from 'vitest';
import { Game } from '../src/game';
import { RouteSession, type RouteEvent } from '../src/engine/route-session';
import { createFrameLoop } from '../src/scheduling';
import { fitYard, yardForLevel } from '../src/yard';

afterEach(() => vi.unstubAllGlobals());

it('sleeps between actions and coalesces wakeups without charging for idle time', () => {
  const queue: FrameRequestCallback[] = [];
  vi.stubGlobal('document', { hidden: false });
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => queue.push(frame));
  const ticks: number[] = [];
  const loop = createFrameLoop(seconds => { ticks.push(seconds); return ticks.length === 1; });
  loop.wake();
  loop.wake();
  expect(queue).toHaveLength(1);
  queue.shift()!(1500);
  queue.shift()!(1520);
  expect(queue).toHaveLength(0);
  loop.wake();
  queue.shift()!(90_000);
  expect(ticks).toEqual([0, .02, 0]);
  expect(queue).toHaveLength(0);
});

it('drives a whole route through animation acknowledgements without polling an idle board', () => {
  const game = new Game(1, undefined, yardForLevel(1, fitYard(390, 670)), 4);
  const events: RouteEvent[] = [];
  const session = new RouteSession(game, event => events.push(event));
  expect(session.needsFrame).toBe(false);
  for (const bus of [...game.state.buses].reverse()) {
    expect(session.dispatch(bus.id).type).toBe('drive');
    const drive = events.shift();
    if (drive?.type !== 'dispatched') throw new Error('Missing drive');
    drive.arrive();
    drive.arrive();
    expect(events.shift()?.type).toBe('arrived');
    expect(events).toHaveLength(0);
    while (session.needsFrame) {
      const waiting = session.waitingPassengers;
      session.advance(1);
      const board = events.shift();
      if (!board) break;
      if (board.type !== 'boarding') throw new Error('Expected boarding');
      expect(session.boarding).toBe(true);
      const boarding = new Set(board.wave.boardings.map(({ person }) => person.id));
      expect(session.waitingPassengers).toEqual(waiting.filter(person => !boarding.has(person.id)));
      session.advance(5);
      expect(events).toHaveLength(0);
      board.finish();
      board.finish();
      expect(session.waitingPassengers).toEqual(game.state.queue);
      const refill = events.shift();
      if (refill?.type !== 'refilled') throw new Error('Missing refill');
      for (const trip of refill.departures) {
        trip.depart();
        expect(events.shift()?.type).toBe('departed');
      }
      expect(events).toHaveLength(0);
    }
  }
  expect(game.state.phase).toBe('won');
  expect(game.state.boarded).toBe(game.state.totalPassengers);
});
