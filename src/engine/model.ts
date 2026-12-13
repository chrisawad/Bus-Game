import { rectangle, sweepDistance, type Polygon } from '../geometry';
import { BUS_SCALE, type YardSize } from '../yard';

export const PALETTE = {
  mint: { name: 'Lime', hex: '#27d92d', light: '#5bf238', symbol: '●' },
  coral: { name: 'Red', hex: '#ff3024', light: '#ff4b36', symbol: '♥' },
  blue: { name: 'Blue', hex: '#009bf8', light: '#22b9ff', symbol: '◆' },
  yellow: { name: 'Yellow', hex: '#ffca08', light: '#ffe12d', symbol: '★' },
  violet: { name: 'Purple', hex: '#a62bf4', light: '#bd4cff', symbol: '✿' },
  pink: { name: 'Pink', hex: '#ff63d2', light: '#ff87df', symbol: '▲' },
} as const;
export type BusColor = keyof typeof PALETTE;
export type Direction = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';
export type BusLocation =
  | { readonly status: 'yard'; readonly dock: null }
  | { readonly status: 'arriving'; readonly dock: number }
  | { readonly status: 'docked'; readonly dock: number }
  | { readonly status: 'leaving'; readonly dock: number }
  | { readonly status: 'gone'; readonly dock: null };
export type BusStatus = BusLocation['status'];
type BusDetails = {
  id: string; x: number; y: number; length: number; direction: Direction;
  color: BusColor; capacity: number; filled: number;
};
export type Bus = BusDetails & BusLocation;
export type DockedBus = Extract<Bus, { dock: number }>;

// Animations retain a reference to each bus. Update both fields together.
export function moveBus<L extends BusLocation>(bus: Bus, location: L): BusDetails & L {
  return Object.assign(bus, location);
}

export type Person = { id: number; color: BusColor; lane: 0 | 1 };
export type GameState = {
  level: number; seed: number; crowdSeed: number; yard: YardSize; buses: Bus[]; lines: [Person[], Person[]];
  queue: Person[]; nextLine: 0 | 1; moves: number; bumps: number; boarded: number;
  totalPassengers: number; phase: 'playing' | 'jammed' | 'won';
};
export type Collision = { blocker: Bus; distance: number };
export const STOP_COUNT = 5;
export const QUEUE_SIZE = 24;
export const CROWD_BATCH_SIZE = STOP_COUNT - 1;
export const VISIBLE_PER_LINE = 36;
export type BoardingWave = {
  boardings: { person: Person; bus: DockedBus }[];
  fullBuses: DockedBus[];
  refilled: Person[];
};
export const VECTOR: Record<Direction, { x: number; y: number }> = {
  N: { x: 0, y: -1 }, E: { x: 1, y: 0 }, S: { x: 0, y: 1 }, W: { x: -1, y: 0 },
  NE: { x: Math.SQRT1_2, y: -Math.SQRT1_2 }, SE: { x: Math.SQRT1_2, y: Math.SQRT1_2 },
  SW: { x: -Math.SQRT1_2, y: Math.SQRT1_2 }, NW: { x: -Math.SQRT1_2, y: -Math.SQRT1_2 },
};
export const directionAngle = (direction: Direction) => Math.atan2(-VECTOR[direction].x, -VECTOR[direction].y);
export const clone = <T>(value: T): T => structuredClone(value);

const shapes = new WeakMap<object, { key: string; shape: Polygon }>();
export function busShape(bus: Pick<Bus, 'x' | 'y' | 'direction' | 'length'>) {
  const key = [bus.x, bus.y, bus.direction, bus.length].join(',');
  let cached = shapes.get(bus);
  if (!cached || cached.key !== key) { cached = { key, shape: rectangle(bus, VECTOR[bus.direction], (bus.length - .1) * BUS_SCALE, .92 * BUS_SCALE) }; shapes.set(bus, cached); }
  return cached.shape;
}
export function bounds(bus: Pick<Bus, 'x' | 'y' | 'direction' | 'length'>) {
  const shape = busShape(bus);
  return { x: shape.left, y: shape.top, w: shape.right - shape.left, h: shape.bottom - shape.top };
}
export function collisionFor(bus: Bus, buses: Bus[]): Collision | null {
  const a = busShape(bus);
  let result: Collision | null = null;
  for (const other of buses) {
    if (other.id === bus.id || other.status !== 'yard') continue;
    const distance = sweepDistance(a, busShape(other), VECTOR[bus.direction]);
    if (distance !== null && (!result || distance < result.distance)) result = { blocker: other, distance };
  }
  return result;
}
