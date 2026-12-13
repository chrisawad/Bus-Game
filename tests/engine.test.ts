import { describe, expect, it } from 'vitest';
import { Game, clone, validCheckpoint, validState, type GameState } from '../src/game';
import { fitYard, yardForLevel } from '../src/yard';

const yard = yardForLevel(1, fitYard(390, 670));
const opening = [8, 11, 13, 7, 6, 18, 1];

function drive(game: Game, id: string) {
  expect(game.dispatch(id).type).toBe('drive');
  game.arrive(id);
  for (let wave = game.boardAvailable(); wave; wave = game.boardAvailable()) {
    for (const bus of wave.fullBuses) game.depart(bus.id);
  }
}

function replay(moves: number[]) {
  const game = new Game(1, undefined, yard, 4);
  for (const number of moves) drive(game, 'bus-' + number);
  return game;
}

describe('dispatch history and hints', () => {
  it('replays a seeded route and avoids an immediate jam on the last stop', () => {
    const game = replay(opening);
    const original = clone(game.state);
    expect(game.availableStops).toHaveLength(1);
    expect(replay([...opening, 0]).state.phase).toBe('jammed');
    const hint = game.hint();
    expect(hint?.id).toBe('bus-14');
    expect(game.hint()?.id).toBe(hint?.id);
    expect(game.state).toEqual(original);
    expect(game.history).toHaveLength(opening.length);
    drive(game, hint!.id);
    expect(game.state.phase).toBe('playing');
    expect(game.availableStops).toHaveLength(1);
    expect(game.state).toEqual(replay([...opening, 14]).state);
  }, 30_000);

  it('restores one compact checkpoint after reloading a jammed route', () => {
    const game = replay([...opening, 0]);
    const saved = JSON.parse(JSON.stringify({ active: game.state, undo: game.undoCheckpoint }));
    expect(JSON.stringify(saved.undo).length).toBeLessThan(JSON.stringify(saved.active).length / 10);
    expect(validState(saved.active)).toBe(true);
    const restored = new Game(1, saved.active);
    expect(restored.restoreUndo(saved.undo)).toBe(true);
    expect(restored.undo()).toBe(true);
    expect(restored.state).toEqual(replay(opening).state);
    expect(restored.undo()).toBe(false);
  });

  it('ignores stale or corrupt checkpoints without touching the active route', () => {
    const game = replay(opening);
    const checkpoint = game.undoCheckpoint!;
    const before = clone(game.state);
    for (const value of [
      null, { ...checkpoint, crowdSeed: 5 }, { ...checkpoint, moves: -1 },
      { ...checkpoint, dispatched: 'bus-999' }, { ...checkpoint, queue: [99, 99] },
      { ...checkpoint, stops: [...checkpoint.stops, checkpoint.stops[0]] },
    ]) expect(game.restoreUndo(value)).toBe(false);
    expect(game.state).toEqual(before);
    expect(game.undoCheckpoint).toEqual(checkpoint);
    drive(game, 'bus-0');
    expect(validCheckpoint(checkpoint, game.state)).toBe(false);
  });

  it('rewinds an entire route including departures, refills and a win', () => {
    const game = replay([]);
    const prior: GameState[] = [];
    for (const bus of [...game.state.buses].reverse()) {
      prior.push(clone(game.state));
      drive(game, bus.id);
      expect(validCheckpoint(game.undoCheckpoint, game.state)).toBe(true);
    }
    expect(game.state.phase).toBe('won');
    for (const state of prior.reverse()) {
      expect(game.undo()).toBe(true);
      expect(game.state).toEqual(state);
    }
  });

  it('settles concurrent arrivals and departures before restoring a checkpoint', () => {
    const game = replay([]);
    const fleet = [...game.state.buses].reverse();
    const batch = fleet.slice(0, 4);
    for (const bus of batch) {
      game.dispatch(bus.id);
      game.arrive(bus.id);
    }
    while (batch.some(bus => bus.status === 'docked')) expect(game.boardAvailable()).not.toBeNull();
    for (const bus of batch.slice(1)) game.depart(bus.id);
    expect(batch[0].status).toBe('leaving');
    game.dispatch(fleet[4].id);
    const previous = new Game(1, game.state);
    game.dispatch(fleet[5].id);
    const restored = new Game(1, game.state);
    expect(restored.restoreUndo(game.undoCheckpoint)).toBe(true);
    expect(restored.undo()).toBe(true);
    expect(restored.state).toEqual(previous.state);
  });

  it('rejects an empty middle when the feeders have passengers and a spurious jam', () => {
    const { state } = replay([]);
    expect(validState({ ...state, phase: 'jammed' })).toBe(false);
    for (const person of state.queue.splice(0).reverse()) state.lines[person.lane].unshift(person);
    expect(validState(state)).toBe(false);
  });
});
