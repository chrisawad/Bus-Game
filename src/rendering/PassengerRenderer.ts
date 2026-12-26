import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BUS_SCALE, VISIBLE_PER_LINE, QUEUE_SIZE, PALETTE, type BusColor, type GameState, type Person, type BoardingWave } from '../game';
import { DOCK_X, type DepotLayout } from '../traffic';
import type { AnimationController, AnimationTrack } from './AnimationController';

const PERSON_SCALE = 1.75, HEAD_HEIGHT = .43;
const WAVE_DISPLAY_TIME = 1.05;
const v = (x: number, z: number, y = 0) => new THREE.Vector3(x, y, z);
const ease = (t: number) => t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

const personGeometry = mergeGeometries([
  new THREE.SphereGeometry(.105, 10, 8).translate(0, HEAD_HEIGHT, 0),
  new THREE.CapsuleGeometry(.079, .12, 3, 8).translate(0, .245, 0),
  new THREE.CapsuleGeometry(.033, .105, 2, 6).translate(-.05, .095, 0),
  new THREE.CapsuleGeometry(.033, .105, 2, 6).translate(.05, .095, 0),
  new THREE.CapsuleGeometry(.03, .12, 2, 6).rotateZ(.2).translate(-.105, .24, 0),
  new THREE.CapsuleGeometry(.03, .12, 2, 6).rotateZ(-.2).translate(.105, .24, 0),
])!;

type PersonVisual = { mesh: THREE.Object3D; color: BusColor; target: THREE.Vector3; boarding: boolean; queueSlot?: number };

/** Each passenger owns a transform. The scene renders shared batches. */
export class PassengerRenderer {
  readonly people = new Map<number, PersonVisual>();
  private readonly batches = new Map<BusColor | null, THREE.InstancedMesh>();
  private match: BusColor | null = null;
  // Upright copies of the roof symbol make the selected group readable
  // without color. At most one extra draw call, regardless of queue size.
  private readonly marks = new THREE.InstancedMesh(new THREE.PlaneGeometry(.24, .24),
    new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false }), QUEUE_SIZE);
  private readonly markPose = new THREE.Object3D();
  private queue?: Person[];
  private dirty = false;
  moving = false;

  constructor(scene: THREE.Scene, material: (color: string) => THREE.Material) {
    // A single neutral batch covers the feeders and other colors while
    // inspecting the middle. No per-person draw calls or material changes.
    const colors = Object.keys(PALETTE) as BusColor[];
    for (const color of [...colors, null]) {
      const paint = color === null ? '#b4c2bc' : PALETTE[color].hex;
      const batch = new THREE.InstancedMesh(personGeometry, material(paint), QUEUE_SIZE + VISIBLE_PER_LINE * 2);
      batch.count = 0; batch.castShadow = true; batch.frustumCulled = false;
      batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.batches.set(color, batch);
      scene.add(batch);
    }
    this.marks.count = 0;
    this.marks.visible = false;
    this.marks.frustumCulled = false;
    this.marks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.marks);
  }

  showMatches(color: BusColor | null, texture: THREE.Texture | null) {
    if (this.match === color) return;
    this.match = color;
    this.marks.visible = color !== null;
    this.marks.material.map = texture;
    this.dirty = true;
  }

  private queuePosition(layout: DepotLayout, index: number) {
    const columns = 2 * Math.round(4 * layout.plazaWidthRatio);
    const row = Math.floor(index / columns), column = index % columns;
    const x = (column - (columns - 1) / 2) * (row % 2 ? 1 : -1);
    return v(x * .5, layout.PLAZA_FRONT_Z - .55 - row * .34, .12);
  }
  private linePosition(layout: DepotLayout, lane: number, index: number, served: number) {
    const columns = Math.round(6 * layout.plazaWidthRatio);
    const rows = Math.ceil(VISIBLE_PER_LINE / columns);
    const col = (index + served) % columns, row = Math.floor(index / columns), side = lane === 0 ? -1 : 1;
    const bend = (1 - row / (rows - 1)) ** 2 * .2;
    const centerX = side * (4.8 - bend) * layout.plazaWidthRatio;
    const front = Math.min(2, 4.05 - (rows - 1) * .34);
    return v(centerX + (col - (columns - 1) / 2) * .4, layout.PLAZA_FRONT_Z - front - row * .34, .12);
  }

  sync(state: GameState, layout: DepotLayout, initial = false) {
    // The engine replaces the queue on each boarding wave. Ordinary bus
    // movement leaves it intact, so there are no new transforms to upload.
    if (!initial && this.queue === state.queue) return;
    if (initial) this.people.clear();
    this.queue = state.queue;
    this.moving = true;
    const visible = new Set<number>();
    const add = (person: Person, target: THREE.Vector3) => {
      visible.add(person.id);
      let visual = this.people.get(person.id);
      if (!visual) {
        const mesh = new THREE.Object3D(); mesh.scale.setScalar(PERSON_SCALE);
        mesh.position.copy(target);
        if (!initial) mesh.position.z -= .34;
        visual = { mesh, color: person.color, target, boarding: false }; this.people.set(person.id, visual);
      }
      if (!visual.boarding) visual.target.copy(target);
      return visual;
    };
    // Keep each waiting passenger in place. People from the sides take the
    // vacated spots, even when the departing group came from several rows.
    const occupied = new Set(state.queue.map(person => this.people.get(person.id)?.queueSlot));
    let nextSlot = 0;
    for (const person of state.queue) {
      let slot = this.people.get(person.id)?.queueSlot;
      if (slot === undefined) {
        while (occupied.has(nextSlot)) nextSlot++;
        slot = nextSlot++;
      }
      add(person, this.queuePosition(layout, slot)).queueSlot = slot;
    }
    state.lines.forEach((line, lane) => {
      // Each feeder starts with half the passengers. Its head advances through
      // six columns so the people behind it step forward in their own column.
      const served = state.totalPassengers / 2 - line.length;
      line.slice(0, VISIBLE_PER_LINE).forEach((person, i) => add(person, this.linePosition(layout, lane, i, served)));
    });
    for (const [id, visual] of this.people) if (!visible.has(id) && !visual.boarding) {
      this.people.delete(id);
    }
  }

  boardWave(boardings: BoardingWave['boardings'], layout: DepotLayout, animations: AnimationController, done: () => void) {
    const tracks: AnimationTrack[] = [];
    for (const [order, { person, bus }] of boardings.entries()) {
      const visual = this.people.get(person.id);
      if (!visual) continue;
      visual.boarding = true;
      const start = visual.mesh.position.clone();
      const end = v(DOCK_X[bus.dock] + .45 * BUS_SCALE, layout.DOCK_Z - .6 * BUS_SCALE, .12);
      const via = v(end.x, layout.PLAZA_FRONT_Z - .25, .12);
      const delay = order % 12 * .025, duration = .7 + delay;
      tracks.push({
        duration,
        update: progress => {
          const t = Math.max(0, (progress * duration - delay) / .7);
          if (t < .55) visual.mesh.position.lerpVectors(start, via, ease(t / .55));
          else visual.mesh.position.lerpVectors(via, end, ease((t - .55) / .45));
          visual.mesh.position.y += Math.sin(t * Math.PI * 6) * .025;
          visual.mesh.scale.setScalar(PERSON_SCALE * (t > .83 ? Math.max(.03, (1 - t) / .17) : 1));
          this.dirty = true;
        },
        done: () => this.people.delete(person.id),
      });
    }
    animations.playGroup(tracks, done, WAVE_DISPLAY_TIME);
  }

  update(dt: number, cameraRotation?: THREE.Quaternion) {
    const { marks, markPose } = this;
    if (this.match && cameraRotation && !markPose.quaternion.equals(cameraRotation)) {
      markPose.quaternion.copy(cameraRotation);
      this.dirty = true;
    }
    if (!this.moving && !this.dirty) return;
    marks.count = 0;
    this.moving = false;
    this.dirty = false;
    const step = 1 - Math.exp(-dt * 9);
    for (const batch of this.batches.values()) batch.count = 0;
    for (const visual of this.people.values()) {
      const position = visual.mesh.position;
      if (!visual.boarding && !position.equals(visual.target)) {
        position.lerp(visual.target, step);
        if (position.distanceToSquared(visual.target) <= .003 ** 2) position.copy(visual.target);
        else this.moving = true;
      }
      const muted = this.match !== null && (visual.color !== this.match || visual.queueSlot === undefined || visual.boarding);
      const batch = this.batches.get(muted ? null : visual.color)!;
      visual.mesh.updateMatrix();
      batch.setMatrixAt(batch.count++, visual.mesh.matrix);
      if (this.match && !muted) {
        markPose.position.copy(position);
        markPose.position.y += HEAD_HEIGHT * PERSON_SCALE;
        markPose.updateMatrix();
        marks.setMatrixAt(marks.count++, markPose.matrix);
      }
    }
    if (marks.count) marks.instanceMatrix.needsUpdate = true;
    for (const batch of this.batches.values()) {
      if (batch.count > 0) batch.instanceMatrix.needsUpdate = true;
    }
  }
}
