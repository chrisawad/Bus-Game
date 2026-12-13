import { rectangle, sweepDistance, type Polygon } from '../geometry';
import { BUS_SCALE, DEFAULT_YARD, PARKING_CELL, type YardSize } from '../yard';
import { yieldToBrowser } from '../scheduling';
import {
  clone, busShape, collisionFor, CROWD_BATCH_SIZE, PALETTE, QUEUE_SIZE, VECTOR,
  type Bus, type BusColor, type Direction, type GameState, type Person,
} from './model';

function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const levelCache = new Map<string, GameState>();
// An irregular arrangement can strand the last few parking spaces. On those
// seeds, lay out a complete fleet in cells, working from the middle row out.
// The outward vertical exit is always available as each new row is added.
function packFleet(yard: YardSize, count: number, rng: () => number): Bus[] {
  const columns = Math.floor(yard.width / PARKING_CELL), rows = Math.floor(yard.height / PARKING_CELL);
  const dx = yard.width / columns, dy = yard.height / rows;
  const cells = Array.from({ length: columns * rows }, (_, i) => ({
    x: (i % columns + .5) * dx, y: (Math.floor(i / columns) + .5) * dy, order: rng(),
  })).sort((a, b) => a.order - b.order).slice(0, count)
    .sort((a, b) => Math.abs(a.y - yard.height / 2) - Math.abs(b.y - yard.height / 2));
  const buses: Bus[] = [], directions = Object.keys(VECTOR) as Direction[], colors = Object.keys(PALETTE) as BusColor[];
  for (const cell of cells) {
    const start = Math.floor(rng() * directions.length);
    const color = colors[Math.floor(rng() * colors.length)];
    let parked = false;
    for (const length of [2, 1.5]) {
      for (let i = 0; i < directions.length; i++) {
        const direction = directions[(start + i) % directions.length];
        const bus: Bus = { id: 'bus-' + buses.length, x: cell.x, y: cell.y, length, direction, color,
          capacity: length === 2 ? 12 : 8, filled: 0, status: 'yard', dock: null };
        const shape = rectangle(bus, VECTOR[direction], (length + .02) * BUS_SCALE, 1.02 * BUS_SCALE);
        if (shape.right - shape.left > dx - .025 || shape.bottom - shape.top > dy - .025 || collisionFor(bus, buses)) continue;
        buses.push(bus); parked = true; break;
      }
      if (parked) break;
    }
  }
  return buses;
}
function* generateLevel(level: number, yard: YardSize, crowdSeed: number): Generator<void, GameState> {
  const key = [level, yard.width, yard.height, yard.busTarget].join(':');
  if (levelCache.has(key)) return fillCrowd(clone(levelCache.get(key)!), crowdSeed);
  const seed = 9217 + level * 7919;
  const rng = random(seed);
  const colors = Object.keys(PALETTE) as BusColor[];
  const buses: Bus[] = [], parked: Polygon[] = [];
  let exposed: { shape: Polygon; forward: { x: number; y: number } }[] = [];
  const directions = Object.keys(VECTOR) as Direction[];
  // Grow a tightly packed, irregular jam from its center. Every new bus has
  // a clear forward exit at insertion, so reverse insertion is a solution.
  // Version-7 yards up to 200 square units retain their original seed layout.
  const busLimit = yard.busTarget ?? (84 + Math.ceil(Math.max(0, yard.width * yard.height - 200) / 2));
  const denseFleet = (yard.busTarget ?? 0) >= 60;
  const longBusCount = denseFleet ? 20 : 38;
  for (let index = 0; index < busLimit; index++) {
    let best: { bus: Bus; shape: Polygon; score: number } | undefined;
    const attempts = denseFleet && index >= busLimit * .85 ? 4800 : 1400;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt % 32 === 0) yield;
      const roll = rng(), length = index < longBusCount ? (roll < .08 ? 3 : 2) : (roll < .7 ? 1.5 : 2);
      const bus: Bus = { id: 'bus-' + index, x: .55 + rng() * (yard.width - 1.1), y: .55 + rng() * (yard.height - 1.1), length,
        direction: directions[Math.floor(rng() * directions.length)], color: colors[Math.floor(rng() * colors.length)],
        capacity: length === 3 ? 24 : length === 2 ? 12 : 8, filled: 0, status: 'yard', dock: null };
      const shape = rectangle(bus, VECTOR[bus.direction], (length + .02) * BUS_SCALE, 1.02 * BUS_SCALE);
      if (shape.left < .04 || shape.right > yard.width - .04 || shape.top < .04 || shape.bottom > yard.height - .04) continue;
      if (parked.some(other => sweepDistance(shape, other, VECTOR[bus.direction]) !== null)) continue;
      const wantsDiagonal = index % 3 !== 1;
      const body = busShape(bus);
      const blocks = exposed.filter(other => sweepDistance(other.shape, body, other.forward) !== null).length;
      const score = Math.hypot((bus.x / yard.width - .5) * 10, (bus.y / yard.height - .5) * 10) + ((bus.direction.length === 2) !== wantsDiagonal ? 1.75 : 0) - blocks * .2;
      if (!best || score < best.score) best = { bus, shape, score };
    }
    if (!best) break;
    buses.push(best.bus); parked.push(best.shape);
    const body = busShape(best.bus);
    exposed = exposed.filter(other => sweepDistance(other.shape, body, other.forward) === null);
    exposed.push({ shape: body, forward: VECTOR[best.bus.direction] });
  }
  if (yard.busTarget && buses.length < yard.busTarget) {
    buses.splice(0, buses.length, ...packFleet(yard, yard.busTarget, rng));
  }
  const state: GameState = {
    level, seed, crowdSeed, yard: { ...yard }, buses, lines: [[], []], queue: [], nextLine: 0, moves: 0, bumps: 0,
    boarded: 0, totalPassengers: 0, phase: 'playing',
  };
  if (levelCache.size >= 12) levelCache.delete(levelCache.keys().next().value!);
  levelCache.set(key, clone(state));
  return fillCrowd(state, crowdSeed);
}

export function makeLevel(level: number, yard: YardSize = DEFAULT_YARD, crowdSeed = 9217 + level * 7919): GameState {
  const work = generateLevel(level, yard, crowdSeed);
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

export async function makeLevelAsync(level: number, yard: YardSize = DEFAULT_YARD, crowdSeed = 9217 + level * 7919): Promise<GameState> {
  const work = generateLevel(level, yard, crowdSeed);
  let deadline = performance.now() + 8, step = work.next();
  while (!step.done) {
    if (performance.now() >= deadline) { await yieldToBrowser(); deadline = performance.now() + 8; }
    step = work.next();
  }
  return step.value;
}

function fillCrowd(state: GameState, crowdSeed: number): GameState {
  const passengers = makePassengers(state.buses, crowdSeed);
  state.crowdSeed = crowdSeed;
  for (const person of passengers) state.lines[person.lane].push(person);
  state.totalPassengers = passengers.length;
  refillQueue(state);
  return state;
}

// Passenger order depends only on fleet and crowd seed, so undo can rebuild
// the two feeder lines without re-running collision-heavy yard generation.
export function makePassengers(buses: Bus[], crowdSeed: number): Person[] {
  const rng = random(crowdSeed), solution = [...buses].reverse();
  const passengers: Person[] = [];
  // Independently shuffled feeders mix nearby solution batches. Limiting a
  // batch to four buses leaves room at the five stops: dispatching one batch,
  // then letting it board and depart, is always a winning strategy.
  for (let start = 0; start < solution.length; start += CROWD_BATCH_SIZE) {
    const batch: [BusColor[], BusColor[]] = [[], []];
    for (const bus of solution.slice(start, start + CROWD_BATCH_SIZE)) {
      for (let seat = 0; seat < bus.capacity; seat++) batch[seat % 2].push(bus.color);
    }
    for (const line of batch) for (let i = line.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1)); [line[i], line[j]] = [line[j], line[i]];
    }
    for (let i = 0; i < batch[0].length; i++) for (const lane of [0, 1] as const)
      passengers.push({ id: passengers.length, color: batch[lane][i], lane });
  }
  return passengers;
}

export function refillQueue(state: GameState): Person[] {
  const added: Person[] = [];
  while (state.queue.length < QUEUE_SIZE && (state.lines[0].length || state.lines[1].length)) {
    const lane = state.lines[state.nextLine].length ? state.nextLine : (1 - state.nextLine) as 0 | 1;
    const person = state.lines[lane].shift()!;
    state.queue.push(person);
    added.push(person);
    state.nextLine = (1 - lane) as 0 | 1;
  }
  return added;
}
