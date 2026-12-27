import { describe, expect, it, vi } from 'vitest';
import { InstancedMesh, MeshStandardMaterial, Scene } from 'three';
import { DEFAULT_YARD, Game } from '../src/game';
import { createDepotLayout, yardForLevel } from '../src/yard';
import { AnimationController } from '../src/rendering/AnimationController';
import { PassengerRenderer } from '../src/rendering/PassengerRenderer';

it('keeps settled passenger matrices unchanged during an unrelated bus trip', () => {
  const yard = yardForLevel(1, DEFAULT_YARD);
  const game = new Game(1, undefined, yard, 4);
  const layout = createDepotLayout(yard);
  const scene = new Scene();
  const passengers = new PassengerRenderer(scene, color => new MeshStandardMaterial({ color }));
  passengers.sync(game.state, layout, true);
  passengers.update(0);
  const batches = scene.children.filter((mesh): mesh is InstancedMesh => mesh instanceof InstancedMesh);
  const versions = () => batches.map(mesh => mesh.instanceMatrix.version);
  expect(batches.reduce((total, mesh) => total + mesh.count, 0)).toBe(passengers.people.size);
  const before = versions();
  expect(before.some(version => version > 0)).toBe(true);
  expect(game.dispatch(game.movable[0].id).type).toBe('drive');
  passengers.sync(game.state, layout);
  passengers.update(.1);
  expect(versions()).toEqual(before);
  expect(passengers.moving).toBe(false);
});

it('highlights only the matching middle passengers and restores the original batches at rest', () => {
  const game = new Game(1, undefined, yardForLevel(1, DEFAULT_YARD), 4);
  const scene = new Scene();
  const passengers = new PassengerRenderer(scene, color => new MeshStandardMaterial({ color }));
  passengers.sync(game.state, createDepotLayout(game.state.yard), true);
  passengers.update(0);
  const batches = scene.children.filter((mesh): mesh is InstancedMesh => mesh instanceof InstancedMesh);
  const sizes = () => batches.map(batch => batch.count);
  const before = sizes();
  const { queue } = game.state;
  for (const color of new Set(queue.map(person => person.color))) {
    passengers.showMatches(color);
    passengers.update(0);
    const matching = queue.filter(person => person.color === color).length;
    expect(sizes().filter(Boolean).sort((a, b) => a - b)).toEqual([matching, passengers.people.size - matching]);
    const versions = batches.map(mesh => mesh.instanceMatrix.version);
    passengers.update(.1);
    expect(batches.map(mesh => mesh.instanceMatrix.version)).toEqual(versions);
  }
  passengers.showMatches(null);
  passengers.update(0);
  expect(sizes()).toEqual(before);
});

it('keeps the focused color on the walk to the bus and applies it to the refill', () => {
  const game = new Game(1, undefined, yardForLevel(1, DEFAULT_YARD), 4);
  const layout = createDepotLayout(game.state.yard);
  const scene = new Scene();
  const passengers = new PassengerRenderer(scene, color => new MeshStandardMaterial({ color }));
  const animations = new AnimationController(false, vi.fn());
  const bus = game.movable.find(bus => game.state.queue.some(person => person.color === bus.color))!;
  const waiting = () => game.state.queue.filter(person => person.color === bus.color).length;
  passengers.sync(game.state, layout, true);
  passengers.showMatches(bus.color);
  passengers.update(0);
  const highlighted = scene.children.find((mesh): mesh is InstancedMesh =>
    mesh instanceof InstancedMesh && mesh.count === waiting())!;
  const before = waiting();
  expect(before).toBeGreaterThan(0);
  expect(game.dispatch(bus.id).type).toBe('drive');
  game.arrive(bus.id);
  const wave = game.boardAvailable()!;
  expect(wave.boardings.length).toBeGreaterThan(0);
  passengers.boardWave(wave.boardings, layout, animations, () => passengers.sync(game.state, layout));
  animations.advance(.35);
  passengers.update(.35);
  expect(highlighted.count).toBe(before);
  animations.advance(1);
  passengers.update(1);
  expect(highlighted.count).toBe(waiting());
});

describe('scene animation clock', () => {
  it('reveals a refill only after every passenger finishes, even on a long frame', () => {
    const wake = vi.fn(), animations = new AnimationController(false, wake);
    const events: string[] = [];
    animations.playGroup([
      { duration: .7, update: vi.fn(), done: () => events.push('first') },
      { duration: 1.2, update: vi.fn(), done: () => events.push('last') },
    ], () => events.push('refill'), 1.05);
    expect(wake).toHaveBeenCalledOnce();
    animations.advance(1.1);
    expect(events).toEqual(['first']);
    expect(animations.active).toBe(true);
    animations.advance(.5);
    animations.advance(.5);
    expect(events).toEqual(['first', 'last', 'refill']);
    expect(animations.active).toBe(false);
  });

  it.each([false, true])('preserves the wave cadence with reduced motion %s', reduced => {
    const animations = new AnimationController(reduced, vi.fn());
    const person = vi.fn(), refill = vi.fn();
    animations.playGroup([{ duration: .7, update: person }], refill, 1.05);
    animations.advance(reduced ? .21 : 1);
    expect(refill).not.toHaveBeenCalled();
    animations.advance(.06);
    expect(person).toHaveBeenLastCalledWith(1);
    expect(refill).toHaveBeenCalledOnce();
    expect(animations.active).toBe(false);
  });

  it('cancels interrupted bumps and drops unfinished callbacks on reset', () => {
    const animations = new AnimationController(false, vi.fn());
    const bump = vi.fn(), boarded = vi.fn(), depart = vi.fn();
    const cancel = animations.play(.5, bump);
    animations.playGroup([{ duration: .7, update: boarded }], depart, 1.05);
    cancel();
    animations.advance(.2);
    expect(bump).not.toHaveBeenCalled();
    expect(boarded).toHaveBeenCalledOnce();
    animations.clear();
    animations.advance(2);
    expect(boarded).toHaveBeenCalledOnce();
    expect(depart).not.toHaveBeenCalled();
    expect(animations.active).toBe(false);
  });

  it('starts chained motion on the next frame and ignores work cancelled mid-frame', () => {
    const animations = new AnimationController(false, vi.fn());
    const next = vi.fn(), stale = vi.fn();
    animations.play(.1, vi.fn(), () => {
      animations.clear();
      animations.play(.5, next);
    });
    animations.play(.1, stale);
    animations.advance(.1);
    expect(stale).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    animations.advance(.25);
    expect(next).toHaveBeenCalledExactlyOnceWith(.5);
  });
});
