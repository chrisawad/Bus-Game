import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BUS_SCALE, PALETTE, VECTOR, directionAngle, type Bus, type BusColor, type DockedBus, type Direction, type GameState, type BoardingWave } from './game';
import { routeSymbol } from './route-symbols';
import { AnimationController } from './rendering/AnimationController';
import { PassengerRenderer } from './rendering/PassengerRenderer';
import { Traffic, createDepotLayout, DOCK_X, BAY_WIDTH, BAY_LENGTH, YARD_TOP, arrivalRoute, departureRoutes, yardPosition, type DepotLayout, type Point } from './traffic';
import { yieldToBrowser } from './scheduling';
import { distanceToOutline } from './picking';
import { CAMERA_RISE, CAMERA_RUN, FRAME_CENTER_Y, YARD_RIM, depotViewScale } from './yard';
const v = (x: number, z: number, y = 0) => new THREE.Vector3(x, y, z);
const particleGeometry = new THREE.BoxGeometry(.075, .075, .075);
const QUARTER_TURN = -Math.PI / 2;
const compass: Direction[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const ease = (t: number) => t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
const materialCache = new Map<string, THREE.MeshStandardMaterial>();
function material(color: string) {
  if (!materialCache.has(color)) materialCache.set(color, new THREE.MeshStandardMaterial({ color, roughness: .57, metalness: .015 }));
  return materialCache.get(color)!;
}
const geometryCache = new Map<string, THREE.BufferGeometry>();
const busTemplates = new Map<string, THREE.Group>();
const busStyle = (bus: Bus) => bus.color + ':' + bus.length;
function rounded(w: number, h: number, d: number, r = .08) {
  const key = [w, h, d, r].join(',');
  if (!geometryCache.has(key)) geometryCache.set(key, new RoundedBoxGeometry(w, h, d, 1, r));
  return geometryCache.get(key)!;
}
function box(parent: THREE.Object3D, w: number, h: number, d: number, color: string, x = 0, y = 0, z = 0, radius = .06) {
  const mesh = new THREE.Mesh(rounded(w, h, d, Math.min(radius, w / 2, h / 2, d / 2)), material(color));
  mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true;
  parent.add(mesh); return mesh;
}
function roadDashOffsets(span: number) {
  const count = Math.max(1, Math.round(span));
  const spacing = span / count;
  return Array.from({ length: count }, (_, i) => (i + .5) * spacing - span / 2);
}
function mergeStaticMeshes(parent: THREE.Object3D) {
  parent.updateMatrixWorld(true);
  const inverse = parent.matrixWorld.clone().invert();
  const buckets = new Map<THREE.MeshStandardMaterial, THREE.Mesh[]>();
  parent.traverse(object => {
    if (object instanceof THREE.Mesh && object.material instanceof THREE.MeshStandardMaterial) {
      const meshes = buckets.get(object.material) ?? [];
      meshes.push(object); buckets.set(object.material, meshes);
    }
  });
  for (const [mat, meshes] of buckets) {
    const geometries = meshes.map(mesh => {
      let geo = mesh.geometry.clone();
      if (geo.index) { const unindexed = geo.toNonIndexed(); geo.dispose(); geo = unindexed; }
      return geo.applyMatrix4(inverse.clone().multiply(mesh.matrixWorld));
    });
    const geometry = mergeGeometries(geometries);
    for (const geo of geometries) geo.dispose();
    if (!geometry) throw new Error('Could not merge depot geometry');
    geometry.userData.owned = true;
    const merged = new THREE.Mesh(geometry, mat);
    merged.castShadow = true; merged.receiveShadow = true;
    for (const mesh of meshes) mesh.removeFromParent();
    parent.add(merged);
  }
}
function releaseBus(group: THREE.Group) {
  group.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    if (object.geometry.userData.owned || object.material instanceof THREE.MeshBasicMaterial) object.geometry.dispose();
    if (object.material instanceof THREE.MeshBasicMaterial) {
      object.material.map?.dispose(); object.material.dispose();
    }
  });
}

function stopNumber(parent: THREE.Group, number: number, x: number, z: number) {
  const canvas = document.createElement('canvas');
  canvas.width = 128; canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#5e7763';
  ctx.font = '800 76px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(number).padStart(2, '0'), 64, 48);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.minFilter = THREE.LinearFilter;
  map.generateMipmaps = false;
  const paint = new THREE.Mesh(new THREE.PlaneGeometry(.9, .675),
    new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false }));
  paint.rotation.x = -Math.PI / 2;
  paint.position.set(x, .13, z);
  parent.add(paint);
  return paint;
}

function rail(parent: THREE.Object3D, points: THREE.Vector3[], color = '#fbf9ef', thickness = .045) {
  const curve = new THREE.CatmullRomCurve3(points);
  const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, thickness, 6, false), material(color));
  mesh.castShadow = true; parent.add(mesh);
}
const routeMarks = new Map<BusColor, THREE.SpriteMaterial>();
function routeMark(color: BusColor) {
  let material = routeMarks.get(color);
  if (!material) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const ctx = canvas.getContext('2d')!;
    const shape = new Path2D(routeSymbol(color).path);
    ctx.scale(4, 4);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#fffdf2';
    ctx.lineWidth = 3;
    ctx.stroke(shape);
    ctx.fillStyle = '#143432';
    ctx.fill(shape, 'evenodd');
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    // Face the player even as the depot turns. A depth test would clip
    // the bottom half of the upright sticker against the sloping roof.
    material = new THREE.SpriteMaterial({ map, depthTest: false, depthWrite: false, toneMapped: false });
    routeMarks.set(color, material);
  }
  return material;
}

function roofMark(bus: Bus) {
  const mark = new THREE.Sprite(routeMark(bus.color));
  mark.scale.setScalar(bus.length < 2 ? .36 : .43);
  mark.position.set(0, .81, (bus.length - .18) / 2 - .36);
  return mark;
}

function busPaint(color: BusColor) {
  return color === 'yellow' ? { hex: '#f4c207', light: '#efc41a' } : PALETTE[color];
}

function createBus(bus: Bus) {
  const cached = busTemplates.get(busStyle(bus));
  if (cached) return cached.clone();
  const group = new THREE.Group();
  const color = busPaint(bus.color), length = bus.length - .18;
  box(group, .79, .5, length, color.hex, 0, .43, 0, .13);
  box(group, .73, .13, length - .08, color.light, 0, .735, 0, .065);
  box(group, .63, .27, .025, '#284e5b', 0, .54, -length / 2 - .004, .035);
  box(group, .62, .2, .025, '#284e5b', 0, .54, length / 2 + .004, .025);
  box(group, .62, .065, .04, '#f7f3df', 0, .26, -length / 2, .02);
  for (const x of [-.25, .25]) box(group, .14, .075, .03, '#fff6cb', x, .36, -length / 2 - .02, .025);
  for (const x of [-.26, .26]) box(group, .1, .07, .03, '#e9544f', x, .32, length / 2 + .02, .02);
  const windowCount = bus.length >= 2.8 ? 5 : bus.length >= 1.8 ? 3 : 2;
  for (let i = 0; i < windowCount; i++) {
    const z = -length / 2 + .35 + i * (length - .7) / (windowCount - 1);
    for (const x of [-.398, .398]) {
      box(group, .025, .245, .255, '#315967', x, .55, z, .035);
      box(group, .027, .022, .21, '#81aeb6', x, .61, z, .005);
    }
  }
  const wheelGeometry = new THREE.CylinderGeometry(.145, .145, .09, 12);
  wheelGeometry.rotateZ(Math.PI / 2);
  const hubGeometry = new THREE.CylinderGeometry(.073, .073, .098, 10);
  hubGeometry.rotateZ(Math.PI / 2);
  for (const x of [-.4, .4]) for (const z of [-length / 2 + .32, length / 2 - .32]) {
    const wheel = new THREE.Mesh(wheelGeometry, material('#294a48'));
    wheel.position.set(x, .2, z); group.add(wheel);
    const hub = new THREE.Mesh(hubGeometry, material('#bed0c8'));
    hub.position.copy(wheel.position); group.add(hub);
  }
  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(-.065, -.3); arrowShape.lineTo(.065, -.3);
  arrowShape.lineTo(.065, .08); arrowShape.lineTo(.2, .08);
  arrowShape.lineTo(0, .34); arrowShape.lineTo(-.2, .08);
  arrowShape.lineTo(-.065, .08); arrowShape.closePath();
  // Direction must remain legible even on the shaded side of a golden roof.
  const arrow = new THREE.Mesh(new THREE.ShapeGeometry(arrowShape),
    new THREE.MeshBasicMaterial({ color: '#fffdf2', toneMapped: false }));
  arrow.rotation.x = -Math.PI / 2; arrow.position.set(0, .808, -.18); group.add(arrow);
  if (bus.length < 2) arrow.scale.setScalar(.8);
  if (bus.color === 'yellow' || bus.color === 'pink') {
    const outline = new THREE.Mesh(arrow.geometry.clone(),
      new THREE.MeshBasicMaterial({ color: '#634608', toneMapped: false }));
    outline.rotation.copy(arrow.rotation); outline.position.copy(arrow.position); outline.position.y -= .002;
    outline.scale.copy(arrow.scale).multiplyScalar(1.2); group.add(outline);
  }
  group.add(roofMark(bus));
  mergeStaticMeshes(group);
  wheelGeometry.dispose(); hubGeometry.dispose();
  group.scale.setScalar(BUS_SCALE);
  group.userData.length = length * BUS_SCALE;
  busTemplates.set(busStyle(bus), group);
  return group.clone();
}
// Clones share template materials. Swap only the painted panels of this
// instance so that highlighting never recolors a template or the scenery.
function busAppearance(group: THREE.Group, color: BusColor) {
  const { hex, light } = busPaint(color);
  const body = material(hex), roof = material(light);
  const panels = group.children.filter((child): child is THREE.Mesh => child instanceof THREE.Mesh &&
    (child.material === body || child.material === roof));
  const paint = panels.map(mesh => ({
    mesh, original: mesh.material, muted: material(mesh.material === body ? '#889b96' : '#adbfba'),
  }));
  const mark = group.children.find(child => child instanceof THREE.Sprite)!;
  return (guide: boolean, muted: boolean) => {
    mark.visible = guide && !muted;
    for (const panel of paint) panel.mesh.material = muted ? panel.muted : panel.original;
  };
}

type BusVisual = {
  group: THREE.Group; halo: THREE.Mesh; tag: HTMLDivElement; style: string;
  appearance: ReturnType<typeof busAppearance>;
};
type Particle = { mesh: THREE.Mesh; velocity: THREE.Vector3; life: number; max: number };
export class DepotScene {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.OrthographicCamera(-10, 10, 10, -10, .1, 100);
  world = new THREE.Group();
  private readonly stopNumbers: THREE.Mesh[] = [];
  buses = new Map<string, BusVisual>();
  private readonly passengers: PassengerRenderer;
  get people() { return this.passengers.people; }
  layout: DepotLayout;
  traffic: Traffic;
  trips = new Map<string, { group: THREE.Group; end: Point; done: () => void }>();
  bumping = new Set<string>();
  particles: Particle[] = [];
  mount: HTMLElement;
  overlays: HTMLDivElement;
  state: GameState;
  raycaster = new THREE.Raycaster();
  pointer = new THREE.Vector2();
  hovered: string | null = null;
  presses = new Map<number, { id?: string; x: number; y: number }>();
  private readonly bumpMotions = new Map<string, () => void>();
  private match: BusColor | null = null;
  private guide = true;
  private hinted: string | null = null;
  onHintEnd?: () => void;
  hintUntil = 0;
  elapsed = 0;
  onWake?: () => void;
  private invalidated = true;

  get dirty() { return this.invalidated; }
  set dirty(value: boolean) {
    const wake = value && !this.invalidated;
    this.invalidated = value;
    if (wake) this.onWake?.();
  }

  get needsViewFrame() { return this.dirty || !!this.turn; }
  private get animating() {
    const pulsing = !this.reduced && (!!this.hovered || !!this.hinted || this.presses.size > 0);
    return this.passengers.moving || this.animations.active || this.traffic.routes.size > 0 ||
      this.particles.length > 0 || pulsing;
  }
  // In reduced motion a hint still expires on the game clock without redrawing.
  get needsFrame() { return this.needsViewFrame || this.animating || !!this.hinted; }

  viewWidth = 1;
  viewHeight = 1;
  private space = { width: 0, height: 0, centerOffset: 0 };
  private viewportWidth = 0;
  private viewAngle = 0;
  private targetAngle = 0;
  private turn?: { from: number; start: number };
  onViewSettled?: () => void;
  reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly animations = new AnimationController(this.reduced, () => this.onWake?.());
  onSelect: (id: string) => void;
  onHover?: (bus: Bus | null) => void;
  resizeObserver: ResizeObserver;
  disposed = false;
  constructor(mount: HTMLElement, state: GameState, onSelect: (id: string) => void,
    readonly playArea: () => { width: number; height: number; centerOffset: number }) {
    this.mount = mount; this.state = state; this.onSelect = onSelect;
    this.layout = createDepotLayout(state.yard); this.traffic = new Traffic(this.layout);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = .95;
    this.renderer.setClearColor('#eaf2eb', 0);
    this.renderer.domElement.setAttribute('aria-label', '3D bus depot. Match buses to passengers in the middle. Select a bus to follow its arrow. For keyboard controls, open Bus list in Settings.');
    this.renderer.domElement.setAttribute('role', 'img');
    this.renderer.domElement.hidden = true;
    mount.appendChild(this.renderer.domElement);
    this.overlays = document.createElement('div'); this.overlays.className = 'scene-overlays';
    this.overlays.setAttribute('aria-hidden', 'true'); mount.appendChild(this.overlays);
    this.scene.add(this.world);
    this.scene.add(new THREE.HemisphereLight('#fff9e8', '#9cbdb0', 1.6));
    const sun = new THREE.DirectionalLight('#fff8e6', 2);
    sun.position.set(-8, 18, 9); sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 19, bottom: -19, near: .5, far: 70 });
    sun.shadow.normalBias = .025; sun.shadow.bias = -.0001;
    this.scene.add(sun);
    this.passengers = new PassengerRenderer(this.scene, material);
    this.buildEnvironment(); mergeStaticMeshes(this.world);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(mount); this.resize();
    this.renderer.domElement.addEventListener('pointermove', this.pointerMove);
    this.renderer.domElement.addEventListener('pointerleave', this.pointerLeave);
    this.renderer.domElement.addEventListener('pointerup', this.pointerUp);
    this.renderer.domElement.addEventListener('pointerdown', this.pointerDown);
    this.renderer.domElement.addEventListener('pointercancel', this.pointerCancel);
    this.renderer.domElement.addEventListener('lostpointercapture', this.pointerCancel);
    this.renderer.domElement.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      mount.dispatchEvent(new CustomEvent('graphicslost', { bubbles: true }));
    });
  }
  buildEnvironment() {
    const world = this.world;
    const worldDepth = this.layout.WORLD_SOUTH_Z - this.layout.WORLD_NORTH_Z;
    box(world, this.layout.frameWidth, .38, worldDepth, '#d9e8d9', 0, -.28, this.layout.WORLD_CENTER_Z, .6);
    box(world, this.layout.frameWidth - .4, .1, worldDepth - .5, '#e4ecdf', 0, -.07, this.layout.WORLD_CENTER_Z, .55);
    const roadDepth = this.layout.ROAD_SOUTH_Z - this.layout.ROAD_NORTH_Z;
    const islandZ = YARD_TOP + this.state.yard.height / 2;
    box(world, this.layout.ROAD_WIDTH, .08, roadDepth, '#aabbb7', 0, -.005, islandZ, .6);
    const islandWidth = this.state.yard.width + 2 * YARD_RIM, islandDepth = this.state.yard.height + 2 * YARD_RIM;
    box(world, islandWidth, .075, islandDepth, '#e1e4d2', 0, .028, islandZ, .16);
    box(world, islandWidth - .1, .08, islandDepth - .1, '#cbd7cd', 0, .032, islandZ, .13);
    // The driving path allows extra clearance for turns. Center the paint between the visible curbs.
    const markingWidth = (this.layout.ROAD_WIDTH + islandWidth) / 2;
    const markingDepth = (roadDepth + islandDepth) / 2;
    for (const offset of roadDashOffsets(markingDepth)) {
      for (const x of [-markingWidth / 2, markingWidth / 2]) box(world, .045, .012, .38, '#f6f5e5', x, .05, islandZ + offset, .012);
    }
    for (const x of roadDashOffsets(markingWidth)) {
      for (const z of [islandZ - markingDepth / 2, islandZ + markingDepth / 2]) box(world, .38, .012, .045, '#f6f5e5', x, .05, z, .012);
    }
    const apronDepth = this.layout.ROAD_NORTH_Z - this.layout.PLAZA_FRONT_Z;
    box(world, this.layout.frameWidth - .6, .08, apronDepth, '#d1dcd1', 0, .015, this.layout.ROAD_NORTH_Z - apronDepth / 2, .22);
    DOCK_X.forEach((x, i) => {
      box(world, BAY_WIDTH, .035, BAY_LENGTH, '#f4f4df', x, .07, this.layout.DOCK_Z, .16);
      box(world, BAY_WIDTH - .08, .04, BAY_LENGTH - .1, '#bed0c0', x, .075, this.layout.DOCK_Z, .14);
      box(world, BAY_WIDTH - .16, .045, BAY_LENGTH - .2, '#d7e3d3', x, .08, this.layout.DOCK_Z, .12);
      this.stopNumbers[i] = stopNumber(world, i + 1, x, this.layout.DOCK_Z);
      box(world, .055, .8, .055, '#74948b', x + .72, .4, this.layout.DOCK_Z - .75, .015);
      box(world, .34, .3, .07, '#426e5b', x + .72, .84, this.layout.DOCK_Z - .75, .045);
      box(world, .2, .09, .075, '#fff8df', x + .72, .86, this.layout.DOCK_Z - .75, .018);
    });
    const plaza = new THREE.Group(); plaza.position.z = this.layout.PLAZA_FRONT_Z; world.add(plaza);
    plaza.scale.x = this.layout.plazaWidthRatio;
    box(plaza, Math.min((this.layout.frameWidth - .6) / plaza.scale.x, 14.4), .11, 4.3, '#f3edda', 0, .015, -2.15, .45);
    box(plaza, 4.9, .014, 1.25, '#e8e1c9', 0, .085, -.95, .3);
    for (const side of [-1, 1]) {
      rail(plaza, [v(side * 6.25, -3.9, .25), v(side * 6.15, -2.4, .25), v(side * 5.7, -1.65, .25), v(side * 3.5, -1.1, .25)]);
      rail(plaza, [v(side * 3.25, -3.9, .25), v(side * 3.25, -2.4, .25), v(side * 3.3, -1.75, .25)]);
      for (const x of [side * 6.2, side * 3.25]) for (const z of [-3.7, -2.8])
        box(plaza, .055, .23, .055, '#b1bdaa', x, .14, z, .015);
    }
    rail(plaza, [v(-2.4, -1.5, .23), v(-2.5, -.6, .23), v(-2.1, -.2, .23), v(2.2, -.2, .23)]);
    rail(plaza, [v(2.4, -1.5, .23), v(2.5, -.6, .23), v(2.2, -.2, .23)]);
    if (this.layout.frameWidth >= 14) {
      for (const x of [-5.5, 5.5]) {
        box(world, 1.6, .025, 2.3, '#d9e8d9', x, .07, this.layout.DOCK_Z, .25);
        for (const offset of [-.55, .55]) this.planter(x, this.layout.DOCK_Z + offset);
      }
      for (const x of [-6.55, 6.55]) this.lamp(x, this.layout.DOCK_Z);
    }
    for (const x of [-1.1, 1.1]) box(plaza, .07, 1.35, .07, '#87a28d', x, .7, -3.7, .02);
    box(plaza, 2.85, .13, .85, '#82a797', 0, 1.44, -3.7, .15);
    box(plaza, 1.9, .07, .36, '#b59879', 0, .41, -3.6, .04);
  }
  planter(x: number, z: number) {
    box(this.world, .65, .25, .9, '#becbb4', x, .11, z, .16);
    box(this.world, .54, .22, .78, '#92b47c', x, .3, z, .16);
    const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(.35, 1), material('#9fbd83'));
    leaf.scale.set(.8, 1.15, 1.3); leaf.position.set(x, .54, z); leaf.castShadow = true; this.world.add(leaf);
    for (let i = 0; i < 3; i++) {
      const flower = new THREE.Mesh(new THREE.SphereGeometry(.055, 7, 5), material(i % 2 ? '#f8cf80' : '#f0a49a'));
      flower.position.set(x + (i - 1) * .13, .72, z + (i - 1) * .2); this.world.add(flower);
    }
  }
  lamp(x: number, z: number) {
    box(this.world, .2, .08, .2, '#8da69a', x, .08, z);
    box(this.world, .06, 1.55, .06, '#89a397', x, .8, z, .02);
    box(this.world, .5, .055, .08, '#89a397', x + .22, 1.58, z, .025);
    box(this.world, .25, .08, .2, '#fff5ce', x + .39, 1.55, z, .025);
  }
  async reset(state: GameState) {
    const changed = state.yard.width !== this.layout.yard.width || state.yard.height !== this.layout.yard.height ||
      state.yard.busTarget !== this.layout.yard.busTarget;
    if (changed) {
      releaseBus(this.world); this.world.clear();
      this.layout = createDepotLayout(state.yard); this.traffic = new Traffic(this.layout);
    }
    this.clearHint();
    this.state = state; this.animations.clear(); this.hovered = null; this.presses.clear(); this.dirty = true;
    if (changed) { this.buildEnvironment(); mergeStaticMeshes(this.world); }
    this.traffic.clear(); this.trips.clear(); this.bumping.clear(); this.bumpMotions.clear();
    const incoming = new Map(state.buses.map(bus => [bus.id, bus]));
    for (const [id, visual] of this.buses) {
      if (incoming.has(id) && visual.style === busStyle(incoming.get(id)!)) continue;
      // Bus templates own shared geometry and materials for the scene's life.
      this.scene.remove(visual.group, visual.halo); (visual.halo.material as THREE.Material).dispose(); visual.tag.remove();
      this.buses.delete(id);
    }
    for (const p of this.particles) this.scene.remove(p.mesh);
    this.particles = [];
    let deadline = performance.now() + 8;
    for (const bus of state.buses) {
      let visual = this.buses.get(bus.id);
      const creating = !visual;
      if (!visual) {
        const group = createBus(bus);
        const halo = new THREE.Mesh(rounded(.96, .035, bus.length + .03, .12),
          new THREE.MeshBasicMaterial({ color: '#fff9c7', transparent: true, opacity: .85 }));
        halo.scale.set(BUS_SCALE, 1, BUS_SCALE);
        const tag = document.createElement('div'); tag.className = 'bus-tag';
        this.overlays.appendChild(tag); this.scene.add(group, halo);
        visual = { group, halo, tag, style: busStyle(bus), appearance: busAppearance(group, bus.color) };
        this.buses.set(bus.id, visual);
      }
      const { group, halo, tag } = visual;
      group.rotation.set(0, 0, 0); group.scale.setScalar(BUS_SCALE);
      if (bus.status === 'yard') {
        const p = yardPosition(bus, this.layout); group.position.copy(v(p.x, p.z, .08));
        group.rotation.y = directionAngle(bus.direction);
      } else {
        group.position.copy(v(DOCK_X[bus.dock ?? 0], this.layout.DOCK_Z, .08));
      }
      group.visible = bus.status !== 'gone';
      halo.position.copy(group.position); halo.position.y = .1; halo.rotation.y = group.rotation.y;
      halo.visible = false; tag.hidden = true;
      if (creating && performance.now() >= deadline) { await yieldToBrowser(); deadline = performance.now() + 8; }
    }
    this.refreshBusAppearance();
    this.syncPeople(true);
    this.resize(changed);
  }
  resize(snap = false) {
    const width = this.mount.clientWidth, height = this.mount.clientHeight;
    if (!width || !height) return;
    const initial = !this.space.width;
    const keyboardResize = this.viewportWidth === window.innerWidth && document.activeElement?.id === 'level-number';
    this.viewportWidth = window.innerWidth;
    if (width !== this.viewWidth || height !== this.viewHeight) this.renderer.setSize(width, height);
    this.viewWidth = width; this.viewHeight = height;
    this.space = this.playArea();
    if (!keyboardResize || initial || snap) {
      // Derive the home view from the saved depot, even when reopening on
      // another screen. Only an orientation change turns an existing route.
      const wideDepot = this.layout.frameWidth > this.layout.frameHeight;
      const landscape = matchMedia('(orientation: landscape)').matches;
      const next = wideDepot === landscape ? 0 : QUARTER_TURN;
      if (next !== this.targetAngle) {
        this.presses.clear(); this.pointerLeave();
        this.targetAngle = next;
        this.turn = { from: this.viewAngle, start: performance.now() };
      }
    }
    if (initial || snap || this.reduced) { this.viewAngle = this.targetAngle; this.turn = undefined; }
    this.fitCamera();
  }
  advanceView(now: number) {
    if (!this.turn) return;
    const t = THREE.MathUtils.clamp((now - this.turn.start) / 340, 0, 1);
    this.viewAngle = THREE.MathUtils.lerp(this.turn.from, this.targetAngle, ease(t));
    if (t === 1) { this.viewAngle = this.targetAngle; this.turn = undefined; }
    this.fitCamera();
  }
  screenDirection(direction: Direction) {
    const offset = Math.round(this.viewAngle / (Math.PI / 4));
    return compass[(compass.indexOf(direction) + offset + 8) % 8];
  }
  private fitCamera() {
    const { WORLD_CENTER_Z } = this.layout;
    const { width, height, centerOffset } = this.space;
    this.camera.position.set(Math.sin(this.viewAngle) * CAMERA_RUN, CAMERA_RISE, WORLD_CENTER_Z + Math.cos(this.viewAngle) * CAMERA_RUN);
    this.camera.lookAt(0, 0, WORLD_CENTER_Z);
    for (const number of this.stopNumbers) number.rotation.z = this.viewAngle;
    this.camera.updateMatrixWorld();
    const scale = depotViewScale(this.layout, this.viewAngle, width, height);
    const centerY = FRAME_CENTER_Y + centerOffset / scale;
    this.camera.left = -this.viewWidth / (2 * scale); this.camera.right = -this.camera.left;
    this.camera.top = centerY + this.viewHeight / (2 * scale); this.camera.bottom = centerY - this.viewHeight / (2 * scale);
    this.camera.updateProjectionMatrix();
    this.dirty = true;
    if (!this.turn) this.onViewSettled?.();
  }
  hit(event: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    let hit: string | undefined, nearest = Infinity;
    const candidates: { id: string; group: THREE.Group; length: number }[] = [];
    // A simple solid body is both cheaper and easier to tap than thousands of
    // rounded triangles, windows, wheels, and one-sided arrow faces.
    for (const bus of this.state.buses) {
      const group = this.buses.get(bus.id)?.group;
      if (!group?.visible || bus.status === 'gone') continue;
      group.updateWorldMatrix(true, false);
      const ray = this.raycaster.ray.clone().applyMatrix4(group.matrixWorld.clone().invert());
      const body = new THREE.Box3(new THREE.Vector3(-.46, .12, -bus.length / 2), new THREE.Vector3(.46, .85, bus.length / 2));
      const point = ray.intersectBox(body, new THREE.Vector3());
      if (point) {
        const distance = point.applyMatrix4(group.matrixWorld).distanceToSquared(this.raycaster.ray.origin);
        if (distance < nearest) { nearest = distance; hit = bus.id; }
      }
      if (bus.status === 'yard') candidates.push({ id: bus.id, group, length: bus.length });
    }
    if (hit) return hit;
    // A small screen-space tolerance helps finger taps on tiny diagonal roofs.
    // Exact body hits always win, so this never steals a neighboring bus's tap.
    let distance = event.pointerType === 'touch' ? 9 : 3;
    for (const candidate of candidates) {
      const outline = [[-.43, -1], [.43, -1], [.43, 1], [-.43, 1]].map(([x, z]) =>
        this.project(new THREE.Vector3(x, .78, z * (candidate.length - .18) / 2).applyMatrix4(candidate.group.matrixWorld)));
      const gap = distanceToOutline({ x: event.clientX - rect.left, y: event.clientY - rect.top }, outline);
      if (gap < distance) { distance = gap; hit = candidate.id; }
    }
    return hit;
  }
  pointerMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    const hovered = this.hit(event) ?? null;
    if (this.hovered !== hovered) this.dirty = true;
    this.hovered = hovered;
    this.renderer.domElement.style.cursor = this.hovered ? 'pointer' : 'default';
    this.onHover?.(this.state.buses.find(b => b.id === this.hovered) ?? null);
  };
  pointerLeave = () => { this.hovered = null; this.dirty = true; this.onHover?.(null); };
  pointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || (!event.isPrimary && event.pointerType !== 'touch')) return;
    this.presses.set(event.pointerId, { id: this.hit(event), x: event.clientX, y: event.clientY });
    this.dirty = true;
    this.renderer.domElement.setPointerCapture(event.pointerId);
  };
  pointerCancel = (event: PointerEvent) => { this.presses.delete(event.pointerId); this.dirty = true; };
  pointerUp = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const pressed = this.presses.get(event.pointerId);
    if (!pressed) return;
    this.presses.delete(event.pointerId); this.dirty = true;
    if (Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 12) return;
    if (this.renderer.domElement.hasPointerCapture(event.pointerId)) this.renderer.domElement.releasePointerCapture(event.pointerId);
    const id = pressed.id;
    if (id) this.onSelect(id);
  };
  // A match keeps the whole color group visible. Hint singles out just
  // one bus in the yard, even when several buses share the same symbol.
  private refreshBusAppearance() {
    for (const bus of this.state.buses) {
      const muted = this.hinted
        ? this.guide && bus.status === 'yard' && bus.id !== this.hinted
        : this.match !== null && bus.color !== this.match;
      this.buses.get(bus.id)?.appearance(this.guide, muted);
    }
    this.dirty = true;
  }
  showMatches(color: BusColor | null, guide = this.guide) {
    if (this.match === color && this.guide === guide) return;
    this.match = color;
    this.guide = guide;
    this.passengers.showMatches(color, color ? routeMark(color).map : null);
    if (this.hinted) this.clearHint();
    else this.refreshBusAppearance();
  }
  hint(id: string) {
    this.hinted = id;
    this.hintUntil = this.elapsed + 5;
    this.refreshBusAppearance();
  }
  clearHint() {
    if (!this.hinted) return;
    this.hinted = null;
    this.onHintEnd?.();
    this.refreshBusAppearance();
  }
  follow(bus: Bus, points: Point[], done: () => void, reverseFirst = false, delay = 0) {
    this.trips.set(bus.id, { group: this.buses.get(bus.id)!.group, end: points.at(-1)!, done });
    this.traffic.start(bus.id, bus.length, points, reverseFirst, delay, this.reduced);
    this.onWake?.();
  }
  planArrival(bus: Bus, stops: number[]) {
    const origin = yardPosition(bus, this.layout), position = this.buses.get(bus.id)!.group.position;
    const rewinding = Math.hypot(position.x - origin.x, position.z - origin.z) > .01;
    return this.traffic.planArrival(bus, stops, rewinding ? .12 : 0, this.reduced);
  }
  drive(bus: DockedBus, done: () => void, points = arrivalRoute(bus, this.layout)) {
    this.clearHint();
    const visual = this.buses.get(bus.id)!;
    const end = v(DOCK_X[bus.dock], this.layout.DOCK_Z, .08);
    const origin = v(points[0].x, points[0].z, .08);
    const rewinding = visual.group.position.distanceToSquared(origin) > .0001;
    this.follow(bus, points, () => {
      visual.group.position.copy(end); visual.group.rotation.y = 0; done();
    }, false, rewinding ? .12 : 0);
    if (rewinding) {
      // Reserve the origin and whole trip immediately, while finishing a
      // short, continuous rewind. Following buses see this reservation too.
      const start = visual.group.position.clone();
      this.animations.play(.12, t => visual.group.position.lerpVectors(start, origin, ease(t)));
    }
  }
  bump(bus: Bus, distance: number, onImpact: () => void, done: () => void) {
    this.clearHint();
    this.bumping.add(bus.id);
    const group = this.buses.get(bus.id)!.group;
    const start = group.position.clone();
    const vector = VECTOR[bus.direction];
    // Include the physical gap between meshes, while stopping short of the blocker.
    const travel = Math.max(0, distance - .025);
    let sparked = false;
    const cancel = this.animations.play(.52 + travel * .09, t => {
      const impactT = .43;
      let move: number;
      if (t < impactT) move = ease(t / impactT) * travel;
      else {
        if (!sparked) {
          const front = start.clone().add(v(vector.x * (travel + (bus.length - .18) * BUS_SCALE / 2), vector.y * (travel + (bus.length - .18) * BUS_SCALE / 2), .55));
          this.burst(front, '#f6c55c', 9); sparked = true; onImpact();
        }
        move = (1 - ease((t - impactT) / (1 - impactT))) * travel;
      }
      group.position.copy(start).add(v(vector.x * move, vector.y * move));
      const wobble = this.reduced ? 0 : Math.sin(t * 38) * .04 * Math.sin(t * Math.PI);
      group.rotation.z = wobble;
    }, () => {
      group.position.copy(start); group.rotation.z = 0; this.bumping.delete(bus.id); this.bumpMotions.delete(bus.id); done();
    });
    this.bumpMotions.set(bus.id, cancel);
  }
  cancelBump(bus: Bus) {
    const cancel = this.bumpMotions.get(bus.id);
    if (!cancel) return;
    cancel();
    this.buses.get(bus.id)!.group.rotation.z = 0;
    this.bumping.delete(bus.id); this.bumpMotions.delete(bus.id);
  }
  departure(bus: DockedBus, done: () => void) {
    const group = this.buses.get(bus.id)!.group;
    const start = group.position.clone();
    // Reverse gently out of the bay, turn onto the road, then head off the map.
    this.burst(start.clone().add(v(0, .6, .2)), '#d7ead8', 7);
    const points = departureRoutes(bus, this.layout).map(points => ({ points, arrival: this.traffic.estimate(bus.id, bus.length, points, true) }))
      .sort((a, b) => a.arrival - b.arrival)[0].points;
    this.follow(bus, points, () => { group.visible = false; done(); }, true);
  }
  syncPeople(initial = false) {
    this.passengers.sync(this.state, this.layout, initial);
    this.mount.dataset.people = String(this.people.size);
    this.dirty = true;
  }
  boardWave(boardings: BoardingWave['boardings'], done: () => void) {
    this.passengers.boardWave(boardings, this.layout, this.animations, done);
  }
  burst(position: THREE.Vector3, color: string, count: number) {
    if (this.reduced) return;
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(particleGeometry, material(color));
      mesh.position.copy(position); this.scene.add(mesh);
      const life = .45 + Math.random() * .35;
      this.particles.push({ mesh, velocity: new THREE.Vector3((Math.random() - .5) * 3, 1.2 + Math.random() * 2, (Math.random() - .5) * 3), life, max: life });
    }
  }
  project(position: THREE.Vector3) {
    const p = position.clone().project(this.camera);
    return { x: (p.x + 1) * this.viewWidth / 2, y: (-p.y + 1) * this.viewHeight / 2 };
  }
  busScreenPosition(id: string) {
    const bus = this.buses.get(id);
    if (!bus) return null;
    return this.project(bus.group.position.clone().add(new THREE.Vector3(0, .84 * BUS_SCALE, 0)));
  }
  update(dt: number) {
    this.elapsed += dt;
    if (this.hinted && this.elapsed >= this.hintUntil) this.clearHint();
    if (this.hovered && this.state.buses.find(bus => bus.id === this.hovered)?.status !== 'yard') { this.hovered = null; this.dirty = true; }
    if (!this.dirty && !this.animating) return;
    const finished = this.traffic.update(dt, this.reduced);
    for (const route of this.traffic.routes.values()) {
      const group = this.trips.get(route.id)!.group;
      group.position.set(route.position.x, .08, route.position.z);
      const angle = Math.atan2(Math.sin(route.heading - group.rotation.y), Math.cos(route.heading - group.rotation.y));
      group.rotation.y += angle * (1 - Math.exp(-dt * 18));
    }
    for (const id of finished) {
      const trip = this.trips.get(id)!; this.trips.delete(id);
      trip.group.position.set(trip.end.x, .08, trip.end.z); trip.done();
    }
    this.mount.dataset.traffic = String(this.traffic.routes.size);
    this.animations.advance(dt);
    this.passengers.update(dt, this.camera.quaternion);
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]; p.life -= dt;
      if (p.life <= 0) { this.scene.remove(p.mesh); this.particles.splice(i, 1); continue; }
      p.velocity.y -= dt * 4;
      p.mesh.position.addScaledVector(p.velocity, dt);
      p.mesh.rotation.x += dt * 4; p.mesh.rotation.z += dt * 5;
      p.mesh.scale.setScalar(p.life / p.max);
    }
    this.render();
  }
  render() {
    const pressedIds = new Set([...this.presses.values()].map(press => press.id));
    for (const bus of this.state.buses) {
      const visual = this.buses.get(bus.id)!;
      const hinted = bus.id === this.hinted;
      const matching = bus.color === this.match;
      visual.halo.visible = bus.status === 'yard' && (pressedIds.has(bus.id) || bus.id === this.hovered || hinted || matching);
      if (visual.halo.visible) {
        visual.halo.position.copy(visual.group.position); visual.halo.position.y = .095;
        const pulse = this.reduced || matching ? 0 : Math.sin(this.elapsed * 5) * .025;
        const scale = (matching || hinted ? 1.08 : 1) + pulse;
        visual.halo.scale.set(scale * BUS_SCALE, 1, scale * BUS_SCALE);
      }
      const show = bus.status === 'docked' || bus.status === 'leaving';
      visual.tag.hidden = !show;
      if (show) {
        const screen = this.project(visual.group.position.clone().add(new THREE.Vector3(0, 1.28 * BUS_SCALE, 0)));
        visual.tag.style.transform = 'translate(' + screen.x + 'px,' + screen.y + 'px) translate(-50%, -50%)';
        visual.tag.style.setProperty('--bus-color', PALETTE[bus.color].hex);
        visual.tag.textContent = (bus.status === 'leaving' ? '✓ ' : '') + bus.filled + '/' + bus.capacity;
      }
    }
    this.renderer.render(this.scene, this.camera);
    this.dirty = false;
  }
}
