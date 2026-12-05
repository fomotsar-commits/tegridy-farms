// The Liquidity Room's picture: three.js on WebGPU, on WebGL 2 where the browser has no WebGPU.
//
// Nothing here reads the chain or decides a number. It draws what roomLayout.ts worked out:
// a landscape whose height is the liquidity in use at each price, a green sheet at the pool's
// price, a slab for each of the wallet's positions, and one spark per real swap. A spark flies
// in from the side its swap pushed the price from, and at the price it splits the way the fee
// does: the positions' part sinks into the landscape, the venue's part rises to the venue mark.
//
// Two looks draw the same numbers. 'terrain' is the wireframe hills. 'farm' is a wheat field: a
// stalk stands at each price, as tall as the liquidity in use there, bare soil where there is none.
// The wind moves it; a swap works it. When a swap reaches the price a harvest wave runs through
// the crop the way that swap pushed the price (a buy to the dearer side, a sell to the cheaper),
// as far and as strong as the swap was large against the others shown, and the wheat it
// crosses catches the light for a moment. The fee still splits in front of you: the positions' part
// drops into the field, the venue's part lifts off to the silo. A stalk's height is the reading;
// the sway, the wave and the light are motion only and never change what is read.
//
// The field is lit as at the end of a day: a low sun behind it, the sky warm at the horizon, each
// price's wheat throwing a shadow as long as it is tall, dust in the air. The price is a windmill
// standing behind the field on a thin green line through it; a swap spins it up, throws chaff
// from the wheat at the price, and lays that wheat flat for a moment (laid over, not shortened:
// it stands back up to the same height). All of it is scenery around the same reading.
//
// In the field a swap arrives as a combine harvester: it drives up the lane in front of the
// wheat from the side its swap pushed from, turns in at the price and works through to the far
// side. A range is a wooden fence round its stretch of the field, the one being picked with a
// gate post at each end to drag; the land runs on to a barn and a tree line under the sunset.
//
// The range being picked is a taller block with a post at each edge. The scene only says which
// post a press is on (`grab`) and where on the floor a point of the canvas is (`fractionAt`);
// what a drag does to the range is the form's own rule, kept outside this file.
//
// This file is only ever loaded by LiquidityRoom.tsx, which is itself lazy: a visitor who never
// opens the room never downloads three.js.
import * as THREE from 'three/webgpu';
import { EDITORIAL_GREEN, EDITORIAL_INK } from '../../../lib/editorial';
import { ROOM_COLUMNS, type RoomGhost, type RoomLayout, type RoomSpark } from '../../../lib/solana/clmm/roomLayout';

/** The floor, in scene units: wide by price, deep for the eye only, and the tallest hill. */
const W = 10;
const D = 4.4;
const H = 2.4;
const ROWS = 30;
/** Sparks drawn at once; each swap uses two (the positions' part and the venue's). */
const SPARKS = 14;
const FLIGHT_S = 2.8;
const SPLIT_AT = 0.58;
const LAUNCH_EVERY_S = 0.85;
const REPLAY_REST_S = 5;
const TURN_LIMIT = 1.05;
/** The picked range's block and its two posts. */
const GHOST_TALL = H * 1.08;
const POST_TALL = H * 1.32;
/** A press this near a post, in CSS pixels, takes hold of it. */
const GRAB_PX = 30;
const AMBER = '#f59e0b';
/** The farm look: crops front to back at each price, and how a harvest wave runs. */
const FIELD_ROWS = 22;
const CROP_DEEP = '#6b3d0e';
const CROP_TIP = '#f2a93b';
const CROP_RIPE = '#fff0c9';
const SOIL = '#1a1107';
/** The end-of-day sky: the room's own black overhead, warm at the horizon. */
const SKY_TOP = '#05080f';
const SKY_LOW = '#7a3410';
const SUN = '#ffb347';
/** The windmill at the price. */
const MILL_TALL = 2.95;
const MILL_BLADE = 0.8;
/** Dust that drifts all the time, and chaff a swap throws up. */
const MOTES = 70;
const CHAFF = 200;
const CHAFF_S = 1.7;
/** A fence stands just outside the rows; the gate posts of the range being picked stand in its front line. */
const FENCE_Z = D / 2 + 0.14;
const FENCE_RAILS = [0.3, 0.62];
const FENCE_PICKETS = 96;
const GATE_TALL = 1.55;
const WOOD = '#c39a5b';
const WOOD_OLD = '#7a5f38';
/** The lane a harvester drives up, in front of the fence. */
const LANE_Z = FENCE_Z + 0.6;
const LAND = '#0c0804';
const FAR = '#070403';
const WAVE_S = 1.9;
const WAVE_REACH = W * 0.55;

export type RoomLook = 'terrain' | 'farm';

/** The range being picked, as drawn: `faint` before any is picked, `held` while an edge is dragged. */
export type RoomGhostView = RoomGhost & { faint: boolean; held: 'lo' | 'hi' | null };

export interface RoomSceneInput {
  layout: RoomLayout;
  sparks: RoomSpark[];
  /** The venue's share of each fee, 0 to 1, as the tier account reads today. */
  venueShare: number;
  /** The range being picked; null where the room only looks. */
  ghost: RoomGhostView | null;
}

/** Where two marks stand on the canvas, in CSS pixels from its top left, for the labels over it. */
export interface RoomMarks {
  now: { x: number; y: number };
  venue: { x: number; y: number };
}

export interface RoomScene {
  engine: 'webgpu' | 'webgl2';
  set(input: RoomSceneInput): void;
  resize(width: number, height: number, pixelRatio: number): void;
  /** Off while the room is off screen or the tab is hidden: nothing is drawn. */
  setRunning(on: boolean): void;
  /** Turn the view by a drag of `dx` pixels. */
  turn(dx: number): void;
  /** The post of the picked range under a point of the canvas (CSS pixels from its top left), if any. */
  grab(x: number, y: number): 'lo' | 'hi' | null;
  /** How far along the floor (0 to 1) the point of the canvas is, measured where the posts stand. */
  fractionAt(x: number, y: number): number | null;
  /** While an edge is held the view keeps still: a post must not sway under the finger. */
  hold(on: boolean): void;
  dispose(): void;
}

const xAt = (fraction: number) => (fraction - 0.5) * W;
/** The hill's cross-section front to back: full at the middle, down to the floor at both edges. */
const ridge = (row: number) => Math.pow(Math.cos(((row / (ROWS - 1)) * 2 - 1) * (Math.PI / 2)), 1.6);
const ease = (t: number) => t * t * (3 - 2 * t);

interface Flight {
  spark: RoomSpark;
  startedAt: number;
  /** Set once it has reached the price and split. */
  split?: boolean;
}

/** One harvest wave: where and when it started, which way it runs, and how large the swap was. */
interface Wave {
  at: number;
  x: number;
  dir: 1 | -1;
  size: number;
}

/** A fixed number from 0 to 1 for a crop, so the field looks planted by hand and never flickers. */
const seedOf = (i: number) => {
  const v = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
};

export async function createRoomScene(canvas: HTMLCanvasElement, opts: { still: boolean; look?: RoomLook; onFrame: (marks: RoomMarks) => void }): Promise<RoomScene> {
  const farm = opts.look === 'farm';
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: true });
  await renderer.init();
  renderer.setClearColor(0x000000, 0);
  const engine: RoomScene['engine'] = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
  const ink = new THREE.Color(EDITORIAL_INK);
  const green = new THREE.Color(EDITORIAL_GREEN);
  const dark = new THREE.Color('#0b1220');

  scene.add(new THREE.HemisphereLight(0xfff4d6, 0x05080f, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-4, 7, 5);
  scene.add(sun);

  // ── the landscape ──────────────────────────────────────────────────────────────────
  const cols = ROOM_COLUMNS;
  const positions = new Float32Array(cols * ROWS * 3);
  const colors = new Float32Array(cols * ROWS * 3);
  const index: number[] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < cols; c++) {
      const i = (r * cols + c) * 3;
      positions[i] = xAt((c + 0.5) / cols);
      positions[i + 1] = 0;
      positions[i + 2] = (r / (ROWS - 1) - 0.5) * D;
    }
  }
  for (let r = 0; r < ROWS - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      index.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
    }
  }
  const land = new THREE.BufferGeometry();
  land.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  land.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  land.setIndex(index);
  const landMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.62, metalness: 0.08, side: THREE.DoubleSide });
  const landMesh = new THREE.Mesh(land, landMaterial);
  landMesh.visible = !farm;
  scene.add(landMesh);
  const wireMaterial = new THREE.MeshBasicMaterial({ color: ink, wireframe: true, transparent: true, opacity: 0.13 });
  const wire = new THREE.Mesh(land, wireMaterial);
  wire.position.y = 0.004;
  wire.visible = !farm;
  scene.add(wire);

  // ── the field (farm look) ──────────────────────────────────────────────────────────
  const cropCount = farm ? cols * FIELD_ROWS : 0;
  // A stalk of wheat, one unit tall with its foot on the soil: a thin stem, then the ear, fat in
  // the middle and drawn to a point. Turned from its outline, five sides round.
  const outline = [
    [0.011, 0],
    [0.008, 0.72],
    [0.026, 0.77],
    [0.034, 0.85],
    [0.026, 0.93],
    [0, 1],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const cropGeometry = new THREE.LatheGeometry(outline, 5);
  // Dark at the foot, lit at the ear: the field reads as stalks with depth, not as a gold wall.
  const bladeY = cropGeometry.attributes.position!;
  const bladeShade = new Float32Array(bladeY.count * 3);
  for (let i = 0; i < bladeY.count; i++) bladeShade.fill(0.16 + 0.84 * Math.pow(bladeY.getY(i), 1.9), i * 3, i * 3 + 3);
  cropGeometry.setAttribute('color', new THREE.BufferAttribute(bladeShade, 3));
  const cropMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });
  const crops = new THREE.InstancedMesh(cropGeometry, cropMaterial, Math.max(1, cropCount));
  crops.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  crops.frustumCulled = false;
  crops.visible = farm;
  scene.add(crops);
  // Wider than the rows, so the shadows and the silo have ground under them.
  const soilGeometry = new THREE.PlaneGeometry(W + 4.4, D + 3.4);
  const soilMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(SOIL) });
  const soil = new THREE.Mesh(soilGeometry, soilMaterial);
  soil.rotation.x = -Math.PI / 2;
  soil.position.y = -0.004;
  soil.visible = farm;
  scene.add(soil);
  // Furrows: one line along the field for each row of crops.
  const furrowPoints: number[] = [];
  for (let r = 0; r < FIELD_ROWS; r++) {
    const z = ((r + 0.5) / FIELD_ROWS - 0.5) * D;
    furrowPoints.push(-W / 2, 0, z, W / 2, 0, z);
  }
  const furrowGeometry = new THREE.BufferGeometry();
  furrowGeometry.setAttribute('position', new THREE.Float32BufferAttribute(furrowPoints, 3));
  const furrowMaterial = new THREE.LineBasicMaterial({ color: new THREE.Color(CROP_DEEP), transparent: true, opacity: 0.55 });
  const furrows = new THREE.LineSegments(furrowGeometry, furrowMaterial);
  furrows.visible = farm;
  scene.add(furrows);
  const waves: Wave[] = [];

  const grid = new THREE.GridHelper(W * 1.5, 30, ink, ink);
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.07;
  grid.position.y = -0.01;
  scene.add(grid);

  // ── the pool's price ───────────────────────────────────────────────────────────────
  const sheetGeometry = new THREE.PlaneGeometry(D, H * 1.18);
  const sheetMaterial = new THREE.MeshBasicMaterial({ color: green, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  const sheet = new THREE.Mesh(sheetGeometry, sheetMaterial);
  sheet.rotation.y = Math.PI / 2;
  sheet.position.y = (H * 1.18) / 2;
  scene.add(sheet);
  const edgeMaterial = new THREE.LineBasicMaterial({ color: green });
  const sheetEdge = new THREE.LineSegments(new THREE.EdgesGeometry(sheetGeometry), edgeMaterial);
  sheet.add(sheetEdge);
  // In the field the price is the windmill; the sheet lies down as a green line across the soil.
  sheetEdge.visible = !farm;
  if (farm) {
    sheet.scale.y = 0.02;
    sheet.position.y = 0.035;
  }
  /** Things only one look makes, for the tear-down. */
  const extras: { dispose(): void }[] = [];

  // ── the venue's mark ───────────────────────────────────────────────────────────────
  // The terrain's is a gem in the air. The farm's is a silo on the ground at the end of the
  // field the price is not at, out in the open: the point the venue's part of a fee flies to is
  // the top of its roof.
  const SILO_OUT = W / 2 + 1.5;
  const SILO_TALL = 2.1;
  const venueAt = farm ? new THREE.Vector3(SILO_OUT, SILO_TALL, D / 2 - 0.3) : new THREE.Vector3(W / 2 - 0.9, H + 0.75, -D / 2 + 0.4);
  let venueGeometry: THREE.BufferGeometry;
  let venueMaterial: THREE.MeshBasicMaterial;
  if (farm) {
    // The drum, hung from the roof's point so the whole silo stands on the soil.
    venueGeometry = new THREE.CylinderGeometry(0.34, 0.34, SILO_TALL - 0.4, 16, 1);
    venueGeometry.translate(0, -0.4 - (SILO_TALL - 0.4) / 2, 0);
    venueMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#8f7f5c') });
  } else {
    venueGeometry = new THREE.OctahedronGeometry(0.26);
    venueMaterial = new THREE.MeshBasicMaterial({ color: ink, wireframe: true });
  }
  const venue = new THREE.Mesh(venueGeometry, venueMaterial);
  venue.position.copy(venueAt);
  scene.add(venue);
  if (farm) {
    const roofGeometry = new THREE.ConeGeometry(0.4, 0.4, 16, 1);
    roofGeometry.translate(0, -0.2, 0);
    const roofMaterial = new THREE.MeshBasicMaterial({ color: ink });
    venue.add(new THREE.Mesh(roofGeometry, roofMaterial));
    // Two hoops round the drum, so it reads as a silo at any size.
    const hoopGeometry = new THREE.CylinderGeometry(0.346, 0.346, 0.035, 16, 1);
    const hoopMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#5f5238') });
    for (const y of [-0.85, -1.3, -1.75]) {
      const hoop = new THREE.Mesh(hoopGeometry, hoopMaterial);
      hoop.position.y = y;
      venue.add(hoop);
    }
    extras.push(roofGeometry, roofMaterial, hoopGeometry, hoopMaterial);
  }

  // ── the end of the day (farm look) ─────────────────────────────────────────────────
  // The windmill: a tower behind the field at the price, a green hub, three blades that turn.
  const mill = new THREE.Group();
  const rotor = new THREE.Group();
  mill.visible = farm;
  scene.add(mill);
  const motes = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(0.028), new THREE.MeshBasicMaterial({ color: new THREE.Color(CROP_RIPE), transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }), farm ? MOTES + CHAFF : 1);
  motes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  motes.frustumCulled = false;
  motes.visible = farm;
  scene.add(motes);
  extras.push(motes.geometry, motes.material as THREE.Material);
  const shadeGeometry = new THREE.PlaneGeometry(1, 1);
  shadeGeometry.rotateX(-Math.PI / 2);
  // Hung from its near edge, so a shadow grows away from the foot of the wheat that throws it.
  shadeGeometry.translate(0, 0, 0.5);
  const shadeMaterial = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.5, depthWrite: false });
  const shades = new THREE.InstancedMesh(shadeGeometry, shadeMaterial, farm ? cols : 1);
  shades.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shades.frustumCulled = false;
  shades.visible = farm;
  shades.position.y = 0.002;
  scene.add(shades);
  extras.push(shadeGeometry, shadeMaterial);
  /** The sun is low, behind the field and to the left: light comes from there, shadows fall the other way. */
  const SHADOW_TURN = 0.55;
  /** Chaff in the air: where each piece is, how it moves, and when it was thrown (-1: resting). */
  const chaffAt = new Float32Array(CHAFF * 3);
  const chaffGo = new Float32Array(CHAFF * 3);
  const chaffBorn = new Float32Array(CHAFF).fill(-1);
  let chaffNext = 0;
  let millKick = 0;
  if (farm) {
    const towerGeometry = new THREE.CylinderGeometry(0.03, 0.075, MILL_TALL, 8, 1);
    towerGeometry.translate(0, MILL_TALL / 2, 0);
    const towerMaterial = new THREE.MeshBasicMaterial({ color: ink });
    mill.add(new THREE.Mesh(towerGeometry, towerMaterial));
    const hubGeometry = new THREE.SphereGeometry(0.1, 14, 10);
    const hubMaterial = new THREE.MeshBasicMaterial({ color: green });
    const hub = new THREE.Mesh(hubGeometry, hubMaterial);
    const bladeGeometry = new THREE.BoxGeometry(0.075, MILL_BLADE, 0.012);
    bladeGeometry.translate(0, MILL_BLADE / 2 + 0.06, 0);
    for (let b = 0; b < 3; b++) {
      const blade = new THREE.Mesh(bladeGeometry, towerMaterial);
      blade.rotation.z = (b * Math.PI * 2) / 3;
      rotor.add(blade);
    }
    rotor.add(hub);
    rotor.position.set(0, MILL_TALL, 0.09);
    mill.add(rotor);
    mill.position.z = -D / 2 - 0.5;
    extras.push(towerGeometry, towerMaterial, hubGeometry, hubMaterial, bladeGeometry);

    // The sky: a wide drum round the room, the room's own black overhead and warm near the ground.
    const skyGeometry = new THREE.CylinderGeometry(34, 34, 16, 40, 8, true);
    skyGeometry.translate(0, 6.5, 0);
    const skyY = skyGeometry.attributes.position!;
    const skyShade = new Float32Array(skyY.count * 3);
    const top = new THREE.Color(SKY_TOP);
    const low = new THREE.Color(SKY_LOW);
    const mix = new THREE.Color();
    for (let i = 0; i < skyY.count; i++) {
      // Warm only in the lowest stretch, then quickly the room's black: a horizon, not a wash.
      const up = Math.max(0, Math.min(1, (skyY.getY(i) + 1.5) / 7));
      mix.copy(low).lerp(top, Math.pow(up, 0.55));
      skyShade.set([mix.r, mix.g, mix.b], i * 3);
    }
    skyGeometry.setAttribute('color', new THREE.BufferAttribute(skyShade, 3));
    const skyMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, depthWrite: false, fog: false });
    const sky = new THREE.Mesh(skyGeometry, skyMaterial);
    sky.renderOrder = -2;
    scene.add(sky);
    // The sun, low behind the field, and the glow round it.
    const sunGeometry = new THREE.SphereGeometry(1.5, 24, 16);
    const sunMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(SUN) });
    const sun2 = new THREE.Mesh(sunGeometry, sunMaterial);
    sun2.position.set(-21, 1.2, -25);
    sun2.renderOrder = -1;
    scene.add(sun2);
    const haloGeometry = new THREE.SphereGeometry(3.6, 24, 16);
    const haloMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff7a1a'), transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false });
    const halo = new THREE.Mesh(haloGeometry, haloMaterial);
    halo.position.copy(sun2.position);
    halo.renderOrder = -1;
    scene.add(halo);
    grid.visible = false;

    // The land runs to the horizon; against the sunset, a tree line and a barn, in silhouette.
    const landGeometry = new THREE.CircleGeometry(34, 56);
    landGeometry.rotateX(-Math.PI / 2);
    const landMaterial2 = new THREE.MeshBasicMaterial({ color: new THREE.Color(LAND) });
    const farLand = new THREE.Mesh(landGeometry, landMaterial2);
    farLand.position.y = -0.03;
    farLand.renderOrder = -1;
    scene.add(farLand);
    const farMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(FAR) });
    const treeGeometry = new THREE.ConeGeometry(1, 1, 6, 1);
    treeGeometry.translate(0, 0.5, 0);
    const TREES = 84;
    const trees = new THREE.InstancedMesh(treeGeometry, farMaterial, TREES);
    trees.frustumCulled = false;
    const treeM = new THREE.Matrix4();
    const treeP = new THREE.Vector3();
    const treeS = new THREE.Vector3();
    const treeQ = new THREE.Quaternion();
    for (let i = 0; i < TREES; i++) {
      const k = seedOf(i + 4000);
      const k2 = seedOf(i + 4500);
      // Round the far side, thinning toward the sides, with a gap where the sun sets.
      const turn = -2.1 + (4.2 * (i + k * 0.8)) / TREES;
      const far = 29.5 + k2 * 2.5;
      const tall = Math.abs(turn + 0.72) < 0.16 ? 0 : 1.1 + k * 2.3;
      treeS.set(0.7 + k2 * 0.9, tall, 0.7 + k2 * 0.9);
      treeM.compose(treeP.set(Math.sin(turn) * far, 0, -Math.cos(turn) * far), treeQ, treeS);
      trees.setMatrixAt(i, treeM);
    }
    scene.add(trees);
    const barnGeometry = new THREE.BoxGeometry(3.6, 1.9, 2.6);
    const barn = new THREE.Mesh(barnGeometry, farMaterial);
    barn.position.set(Math.sin(-0.28) * 28, 0.95, -Math.cos(-0.28) * 28);
    barn.rotation.y = 0.3;
    scene.add(barn);
    const barnRoofGeometry = new THREE.ConeGeometry(2.6, 1.1, 4, 1);
    const barnRoof = new THREE.Mesh(barnRoofGeometry, farMaterial);
    barnRoof.position.y = 1.5;
    barnRoof.rotation.y = Math.PI / 4;
    barnRoof.scale.set(1, 1, 0.74);
    barn.add(barnRoof);
    extras.push(landGeometry, landMaterial2, farMaterial, treeGeometry, trees, barnGeometry, barnRoofGeometry);
    extras.push(skyGeometry, skyMaterial, sunGeometry, sunMaterial, haloGeometry, haloMaterial);
  }

  // ── the wallet's positions ─────────────────────────────────────────────────────────
  const slabs = new THREE.Group();
  scene.add(slabs);
  const slabGeometry = new THREE.BoxGeometry(1, 1, 1);
  const slabEdges = new THREE.EdgesGeometry(slabGeometry);
  const slabFill = { in: new THREE.MeshBasicMaterial({ color: green, transparent: true, opacity: 0.1, depthWrite: false }), out: new THREE.MeshBasicMaterial({ color: ink, transparent: true, opacity: 0.06, depthWrite: false }) };
  const slabLine = { in: new THREE.LineBasicMaterial({ color: green }), out: new THREE.LineBasicMaterial({ color: ink, transparent: true, opacity: 0.6 }) };

  // ── the range being picked ─────────────────────────────────────────────────────────
  const amber = new THREE.Color(AMBER);
  const ghostFill = new THREE.MeshBasicMaterial({ color: green, transparent: true, opacity: 0.14, depthWrite: false });
  const ghostLine = new THREE.LineBasicMaterial({ color: green, transparent: true });
  const postMaterial = new THREE.MeshBasicMaterial({ color: green, transparent: true, depthTest: false });
  const ghostBox = new THREE.Mesh(slabGeometry, ghostFill);
  ghostBox.add(new THREE.LineSegments(slabEdges, ghostLine));
  ghostBox.visible = false;
  scene.add(ghostBox);
  // In the hills the two posts stand in the middle of the floor. In the field they are the gate
  // posts of the fence, in its front line, shorter and stouter, a lamp on each.
  const postTall = farm ? GATE_TALL : POST_TALL;
  const postZ = farm ? FENCE_Z : 0;
  const postGeometry = new THREE.CylinderGeometry(farm ? 0.05 : 0.022, farm ? 0.06 : 0.022, postTall, 8);
  const knobGeometry = new THREE.SphereGeometry(farm ? 0.13 : 0.15, 16, 12);
  const posts = (['lo', 'hi'] as const).map(() => {
    const post = new THREE.Mesh(postGeometry, postMaterial);
    const knob = new THREE.Mesh(knobGeometry, postMaterial);
    knob.position.y = postTall / 2;
    post.add(knob);
    post.position.y = postTall / 2;
    post.position.z = postZ;
    post.renderOrder = 5;
    knob.renderOrder = 5;
    post.visible = false;
    scene.add(post);
    return { post, knob };
  });

  // ── fences (farm look) ─────────────────────────────────────────────────────────────
  // A fence round a stretch of the field: two rails on each of its four sides, and pickets.
  const woodNew = new THREE.MeshBasicMaterial({ color: new THREE.Color(WOOD), transparent: true });
  const woodOld = new THREE.MeshBasicMaterial({ color: new THREE.Color(WOOD_OLD), transparent: true });
  const fenceM = new THREE.Matrix4();
  const fenceP = new THREE.Vector3();
  const fenceS = new THREE.Vector3();
  const fenceQ = new THREE.Quaternion();
  const makeFence = (material: THREE.MeshBasicMaterial) => {
    const group = new THREE.Group();
    const rails = Array.from({ length: 8 }, () => {
      const rail = new THREE.Mesh(slabGeometry, material);
      group.add(rail);
      return rail;
    });
    const pickets = new THREE.InstancedMesh(slabGeometry, material, FENCE_PICKETS);
    pickets.frustumCulled = false;
    group.add(pickets);
    const place = (from: number, to: number) => {
      const x0 = xAt(from);
      const x1 = xAt(to);
      const wide = Math.max(0.02, x1 - x0);
      const mid = (x0 + x1) / 2;
      FENCE_RAILS.forEach((y, r) => {
        rails[r * 4]!.position.set(mid, y, FENCE_Z);
        rails[r * 4]!.scale.set(wide, 0.05, 0.03);
        rails[r * 4 + 1]!.position.set(mid, y, -FENCE_Z);
        rails[r * 4 + 1]!.scale.set(wide, 0.05, 0.03);
        rails[r * 4 + 2]!.position.set(x0, y, 0);
        rails[r * 4 + 2]!.scale.set(0.03, 0.05, FENCE_Z * 2);
        rails[r * 4 + 3]!.position.set(x1, y, 0);
        rails[r * 4 + 3]!.scale.set(0.03, 0.05, FENCE_Z * 2);
      });
      let n = 0;
      const picket = (x: number, z: number) => {
        fenceS.set(0.055, 0.8, 0.055);
        fenceM.compose(fenceP.set(x, 0.4, z), fenceQ, fenceS);
        pickets.setMatrixAt(n++, fenceM);
      };
      const along = Math.max(2, Math.min(40, Math.round(wide / 0.36) + 1));
      for (let i = 0; i < along; i++) {
        const x = x0 + (wide * i) / (along - 1);
        picket(x, FENCE_Z);
        picket(x, -FENCE_Z);
      }
      for (let i = 1; i < 5; i++) {
        const z = -FENCE_Z + (FENCE_Z * 2 * i) / 5;
        picket(x0, z);
        picket(x1, z);
      }
      fenceS.setScalar(0);
      fenceM.compose(fenceP.set(0, 0, 0), fenceQ, fenceS);
      while (n < FENCE_PICKETS) pickets.setMatrixAt(n++, fenceM);
      pickets.instanceMatrix.needsUpdate = true;
    };
    return { group, place, dispose: () => pickets.dispose() };
  };
  const ghostFence = makeFence(woodNew);
  ghostFence.group.visible = false;
  scene.add(ghostFence.group);
  let slabFences: ReturnType<typeof makeFence>[] = [];
  extras.push(woodNew, woodOld, { dispose: () => ghostFence.dispose() });

  // ── harvesters (farm look) ─────────────────────────────────────────────────────────
  // One for each swap in flight. Built facing the dearer side (+x); its reel turns as it goes.
  const harvesters: { body: THREE.Group; reel: THREE.Mesh }[] = [];
  if (farm) {
    const red = new THREE.MeshBasicMaterial({ color: new THREE.Color('#c2410c') });
    const redDark = new THREE.MeshBasicMaterial({ color: new THREE.Color('#7c2d12') });
    const glass = new THREE.MeshBasicMaterial({ color: ink });
    const tyre = new THREE.MeshBasicMaterial({ color: new THREE.Color('#1c1917') });
    const reelGeometry = new THREE.CylinderGeometry(0.12, 0.12, 0.66, 6, 1);
    reelGeometry.rotateX(Math.PI / 2);
    const wheelGeometry = new THREE.CylinderGeometry(1, 1, 0.07, 12, 1);
    wheelGeometry.rotateX(Math.PI / 2);
    for (let i = 0; i < SPARKS; i++) {
      const body = new THREE.Group();
      const part = (material: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number) => {
        const mesh = new THREE.Mesh(slabGeometry, material);
        mesh.scale.set(w, h, d);
        mesh.position.set(x, y, z);
        body.add(mesh);
      };
      part(red, 0.56, 0.26, 0.36, 0, 0.3, 0);
      part(redDark, 0.2, 0.1, 0.4, 0.3, 0.16, 0);
      part(glass, 0.2, 0.2, 0.26, 0.06, 0.53, 0);
      part(redDark, 0.07, 0.3, 0.07, -0.2, 0.56, 0.1);
      const reel = new THREE.Mesh(reelGeometry, glass);
      reel.position.set(0.44, 0.2, 0);
      body.add(reel);
      for (const [x, r] of [
        [0.12, 0.13],
        [-0.2, 0.085],
      ] as const) {
        for (const z of [0.2, -0.2]) {
          const wheel = new THREE.Mesh(wheelGeometry, tyre);
          wheel.scale.set(r, r, 1);
          wheel.position.set(x, r, z);
          body.add(wheel);
        }
      }
      body.visible = false;
      scene.add(body);
      harvesters.push({ body, reel });
    }
    extras.push(red, redDark, glass, tyre, reelGeometry, wheelGeometry);
  }

  // ── the sparks ─────────────────────────────────────────────────────────────────────
  const sparkGeometry = new THREE.IcosahedronGeometry(0.13, 1);
  const sparkMaterial = new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  const sparks = new THREE.InstancedMesh(sparkGeometry, sparkMaterial, SPARKS * 2);
  sparks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  sparks.frustumCulled = false;
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < SPARKS * 2; i++) {
    sparks.setMatrixAt(i, hidden);
    sparks.setColorAt(i, i % 2 === 0 ? green : ink);
  }
  scene.add(sparks);

  // ── state ──────────────────────────────────────────────────────────────────────────
  let target: RoomLayout | null = null;
  const shown = new Float32Array(cols);
  let nowX = 0;
  let nowY = 0;
  let venueShare = 0;
  let all: RoomSpark[] = [];
  const seen = new Set<string>();
  /** Swaps waiting to fly: the first replay, then any that land while the room is open. */
  let queue: RoomSpark[] = [];
  const flights: (Flight | null)[] = Array.from({ length: SPARKS }, () => null);
  let lastLaunch = -Infinity;
  let idleSince: number | null = null;
  let venuePulse = 0;

  let ghost: RoomGhostView | null = null;
  let holding = false;
  let sway = 0;
  let azimuth = 0.52;
  let size = { width: 1, height: 1 };
  let running = false;
  let disposed = false;
  let settled = false;
  const timer = new THREE.Timer();

  // The hills are seen from above. The field is seen from lower and nearer, across the ears of
  // the wheat, and when it opens the view flies in from high and far.
  const VIEW = farm ? { far: 10.4, high: 2.9, at: 1.2 } : { far: 12.6, high: 4.9, at: 0.75 };
  let flyFrom: number | null = null;
  const placeCamera = (t: number) => {
    const aspect = size.width / size.height;
    // A narrow canvas (a phone) steps back so the whole floor stays in view.
    let radius = VIEW.far / Math.min(1, aspect / 1.75);
    let high = VIEW.high;
    if (farm && !opts.still) {
      flyFrom ??= t;
      const left = 1 - ease(Math.min(1, (t - flyFrom) / 3));
      radius *= 1 + 0.85 * left;
      high += 3.4 * left;
    }
    if (!holding && !opts.still) sway = Math.sin(t * 0.17) * 0.07;
    const a = azimuth + sway;
    camera.position.set(Math.sin(a) * radius, high, Math.cos(a) * radius);
    camera.lookAt(0, VIEW.at, 0);
  };

  const paintLand = (dt: number) => {
    if (!target) return;
    // The hills ease to a new reading instead of jumping; a still room takes it at once.
    const k = opts.still || !settled ? 1 : 1 - Math.exp(-dt * 5);
    for (let c = 0; c < cols; c++) shown[c] = shown[c]! + (target.heights[c]! - shown[c]!) * k;
    settled = true;
    const nowCol = target.now * cols - 0.5;
    const tint = new THREE.Color();
    for (let r = 0; r < ROWS; r++) {
      const lift = ridge(r);
      for (let c = 0; c < cols; c++) {
        const i = (r * cols + c) * 3;
        const h = shown[c]!;
        positions[i + 1] = h * H * lift;
        // Cream where it is deep, green close to the pool's price: that is where swaps are paying.
        const near = Math.exp(-Math.pow((c - nowCol) / (cols * 0.07), 2));
        tint.copy(dark).lerp(ink, 0.12 + 0.5 * h * lift).lerp(green, near * 0.75 * Math.min(1, h * 4));
        colors[i] = tint.r;
        colors[i + 1] = tint.g;
        colors[i + 2] = tint.b;
      }
    }
    land.attributes.position!.needsUpdate = true;
    land.attributes.color!.needsUpdate = true;
    land.computeVertexNormals();
    land.computeBoundingSphere();
    nowX = xAt(target.now);
    const at = Math.max(0, Math.min(cols - 1, Math.round(nowCol)));
    nowY = shown[at]! * H;
    sheet.position.x = nowX;
    // The venue's mark keeps to the half of the room the price is not in, so the two labels never meet.
    venueAt.x = (target.now > 0.5 ? -1 : 1) * (farm ? SILO_OUT : W / 2 - 0.9);
    venue.position.copy(venueAt);
    mill.position.x = nowX;
  };

  // The field, drawn from the same heights the hills use. Per crop: its height is the reading;
  // the wind and any harvest wave lean it, and the gold near the price and under a wave is light only.
  const cropM = new THREE.Matrix4();
  const cropP = new THREE.Vector3();
  const cropQ = new THREE.Quaternion();
  const cropS = new THREE.Vector3();
  const lean = new THREE.Euler();
  const deep = new THREE.Color(CROP_DEEP);
  const tip = new THREE.Color(CROP_TIP);
  const ripe = new THREE.Color(CROP_RIPE);
  const cropTint = new THREE.Color();
  const paintField = (t: number) => {
    if (!farm || !target) return;
    while (waves.length > 0 && t - waves[0]!.at > WAVE_S) waves.shift();
    const nowCol = target.now * cols - 0.5;
    const colWidth = W / cols;
    for (let c = 0; c < cols; c++) {
      const h = shown[c]!;
      const x = xAt((c + 0.5) / cols);
      const near = Math.exp(-Math.pow((c - nowCol) / (cols * 0.05), 2));
      // Every wave passing this price: how hard it bends the crop, and how gold it turns it.
      let push = 0;
      let glow = 0;
      // The wheat right at the price is laid flat by the swap, and stands back up as the wave leaves.
      let lay = 0;
      for (const w of waves) {
        const age = (t - w.at) / WAVE_S;
        lay += Math.exp(-Math.pow((x - w.x) / 0.42, 2)) * Math.pow(1 - age, 1.6) * w.size * w.dir;
        const front = w.x + w.dir * age * WAVE_REACH * w.size;
        const behind = (front - x) * w.dir;
        if (behind < -0.15 || behind > 1.6) continue;
        const crest = Math.exp(-Math.pow((behind - 0.1) / 0.32, 2)) * (1 - age) * w.size;
        push += crest * w.dir;
        glow += crest;
      }
      for (let r = 0; r < FIELD_ROWS; r++) {
        const i = c * FIELD_ROWS + r;
        if (h <= 0) {
          cropS.setScalar(0);
          cropM.compose(cropP.set(x, 0, 0), cropQ.identity(), cropS);
          crops.setMatrixAt(i, cropM);
          continue;
        }
        const k = seedOf(i);
        const z = ((r + 0.5) / FIELD_ROWS - 0.5) * D + (k - 0.5) * 0.06;
        const wind = opts.still ? 0 : Math.sin(t * 1.3 + x * 0.9 + z * 0.7 + k * 2) * 0.07 + Math.sin(t * 0.47 + x * 0.31) * 0.05;
        // Several swaps close together do not lay it flatter than flat.
        const laid = Math.max(-1, Math.min(1, lay)) * (0.75 + k * 0.4);
        lean.set((k - 0.5) * 0.08, 0, -Math.max(-1.2, Math.min(1.2, wind + push * 0.85 + laid)));
        cropQ.setFromEuler(lean);
        // A crop ducks as the wave crosses it, then stands back up: the reading itself is `h`.
        cropS.set(1 + glow * 0.5, h * H * (0.94 + k * 0.06) * (1 - Math.min(0.45, glow * 0.4)), 1 + glow * 0.5);
        cropM.compose(cropP.set(x + (k - 0.5) * colWidth * 0.5, 0, z), cropQ, cropS);
        crops.setMatrixAt(i, cropM);
        // Straw to gold stalk by stalk, and paler where the light is: at the price and under a wave.
        // The sun is behind and to the left: the far left of the field is the brightest.
        const light = 0.42 + 0.36 * k + 0.2 * (0.5 - c / cols) + 0.12 * (0.5 - r / (FIELD_ROWS - 1)) + (opts.still ? 0 : Math.sin(t * 0.9 - x * 0.8 + z * 0.5) * 0.12);
        cropTint.copy(deep).lerp(tip, Math.max(0, Math.min(1, light * (0.55 + 0.45 * h)))).lerp(ripe, Math.min(1, near * 0.45 + glow * 0.95));
        crops.setColorAt(i, cropTint);
      }
    }
    crops.instanceMatrix.needsUpdate = true;
    if (crops.instanceColor) crops.instanceColor.needsUpdate = true;

    // Each price's wheat throws one shadow across the soil, as long as that wheat is tall.
    lean.set(0, SHADOW_TURN, 0);
    cropQ.setFromEuler(lean);
    for (let c = 0; c < cols; c++) {
      const h = shown[c]!;
      cropS.set(h > 0 ? colWidth * 1.05 : 0, 1, h * H * 0.75);
      cropM.compose(cropP.set(xAt((c + 0.5) / cols), 0, D / 2 - 0.05), cropQ, cropS);
      shades.setMatrixAt(c, cropM);
    }
    shades.instanceMatrix.needsUpdate = true;
  };

  // Dust that drifts on its own, then the chaff: each piece flies up and out, falls, and is gone.
  let lastAir = 0;
  const paintAir = (t: number) => {
    if (!farm) return;
    const dt = Math.min(0.1, Math.max(0, t - lastAir));
    lastAir = t;
    cropQ.identity();
    for (let i = 0; i < MOTES; i++) {
      const k = seedOf(i + 9000);
      const k2 = seedOf(i + 9500);
      const drift = opts.still ? 0 : t * (0.05 + k * 0.08);
      const x = ((((k * W * 1.3 + drift) % (W * 1.3)) + W * 1.3) % (W * 1.3)) - W * 0.65;
      cropS.setScalar(0.3 + k2 * 0.6);
      cropM.compose(cropP.set(x, 0.5 + k2 * (H + 1.2) + (opts.still ? 0 : Math.sin(t * 0.6 + k * 20) * 0.12), (k2 - 0.5) * D * 1.4), cropQ, cropS);
      motes.setMatrixAt(i, cropM);
    }
    for (let i = 0; i < CHAFF; i++) {
      const age = chaffBorn[i]! < 0 ? 1 : (t - chaffBorn[i]!) / CHAFF_S;
      if (age >= 1) {
        chaffBorn[i] = -1;
        cropS.setScalar(0);
        cropM.compose(cropP.set(0, 0, 0), cropQ, cropS);
        motes.setMatrixAt(MOTES + i, cropM);
        continue;
      }
      const j = i * 3;
      chaffGo[j + 1] = chaffGo[j + 1]! - 2.6 * dt;
      chaffAt[j] = chaffAt[j]! + chaffGo[j]! * dt;
      chaffAt[j + 1] = Math.max(0.02, chaffAt[j + 1]! + chaffGo[j + 1]! * dt);
      chaffAt[j + 2] = chaffAt[j + 2]! + chaffGo[j + 2]! * dt;
      cropS.setScalar(1.7 * (1 - age));
      cropM.compose(cropP.set(chaffAt[j]!, chaffAt[j + 1]!, chaffAt[j + 2]!), cropQ, cropS);
      motes.setMatrixAt(MOTES + i, cropM);
    }
    motes.instanceMatrix.needsUpdate = true;
  };
  /** A swap reached the price: chaff goes up from the wheat there, more of it for a larger swap. */
  const throwChaff = (t: number, dir: 1 | -1, size: number) => {
    const pieces = Math.round(25 + 70 * size);
    for (let n = 0; n < pieces; n++) {
      const i = chaffNext;
      chaffNext = (chaffNext + 1) % CHAFF;
      const j = i * 3;
      chaffBorn[i] = t;
      chaffAt[j] = nowX + (Math.random() - 0.5) * 0.5;
      chaffAt[j + 1] = nowY * (0.5 + Math.random() * 0.5);
      chaffAt[j + 2] = (Math.random() - 0.5) * D * 0.9;
      chaffGo[j] = dir * (0.4 + Math.random() * 1.5) * (0.6 + size);
      chaffGo[j + 1] = 1.1 + Math.random() * 1.8 * (0.6 + size);
      chaffGo[j + 2] = (Math.random() - 0.5) * 0.9;
    }
  };

  const buildSlabs = () => {
    slabs.clear();
    for (const f of slabFences) f.dispose();
    slabFences = [];
    if (!target) return;
    if (farm) {
      // Each of the wallet's positions is an older fence round its stretch of the field.
      for (const b of target.blocks) {
        const fence = makeFence(woodOld);
        fence.place(b.from, b.to);
        slabs.add(fence.group);
        slabFences.push(fence);
      }
      return;
    }
    for (const b of target.blocks) {
      const width = Math.max(0.04, (b.to - b.from) * W);
      const tall = H * 0.62;
      const kind = b.inRange ? 'in' : 'out';
      const fill = new THREE.Mesh(slabGeometry, slabFill[kind]);
      fill.scale.set(width, tall, D * 0.5);
      fill.position.set(xAt((b.from + b.to) / 2), tall / 2, 0);
      const line = new THREE.LineSegments(slabEdges, slabLine[kind]);
      fill.add(line);
      slabs.add(fill);
    }
  };

  const placeGhost = () => {
    ghostBox.visible = ghost !== null && !farm;
    ghostFence.group.visible = ghost !== null && farm;
    for (const x of posts) x.post.visible = ghost !== null;
    if (!ghost) return;
    if (farm) {
      ghostFence.place(ghost.from, ghost.to);
      woodNew.opacity = ghost.faint ? 0.4 : 1;
    }
    const tone = ghost.inRange ? green : amber;
    ghostFill.color.copy(tone);
    ghostLine.color.copy(tone);
    postMaterial.color.copy(tone);
    ghostFill.opacity = ghost.faint ? 0.05 : 0.16;
    ghostLine.opacity = ghost.faint ? 0.4 : 1;
    postMaterial.opacity = ghost.faint ? 0.55 : 1;
    ghostBox.scale.set(Math.max(0.02, (ghost.to - ghost.from) * W), GHOST_TALL, D * 0.62);
    ghostBox.position.set(xAt((ghost.from + ghost.to) / 2), GHOST_TALL / 2, 0);
    posts[0]!.post.position.x = xAt(ghost.from);
    posts[1]!.post.position.x = xAt(ghost.to);
    posts[0]!.knob.scale.setScalar(ghost.held === 'lo' ? 1.35 : 1);
    posts[1]!.knob.scale.setScalar(ghost.held === 'hi' ? 1.35 : 1);
  };

  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const put = (slot: number, at: THREE.Vector3, scale: number) => {
    s.setScalar(scale);
    m.compose(at, q, s);
    sparks.setMatrixAt(slot, m);
  };

  const flySparks = (t: number) => {
    // Launch the next waiting swap into a free slot.
    if (queue.length > 0 && t - lastLaunch >= LAUNCH_EVERY_S) {
      const free = flights.indexOf(null);
      if (free >= 0) {
        flights[free] = { spark: queue.shift()!, startedAt: t };
        lastLaunch = t;
        idleSince = null;
      }
    }
    let busy = false;
    for (let i = 0; i < SPARKS; i++) {
      const f = flights[i];
      const lp = i * 2;
      const cut = i * 2 + 1;
      const harvester = harvesters[i];
      if (!f) {
        sparks.setMatrixAt(lp, hidden);
        sparks.setMatrixAt(cut, hidden);
        if (harvester) harvester.body.visible = false;
        continue;
      }
      const u = (t - f.startedAt) / FLIGHT_S;
      if (harvester) {
        // Up the lane from the side this swap pushed from, in at the price, through to the far side.
        const side = f.spark.side === 'buy' ? 1 : -1;
        const scale = 0.8 + 0.5 * f.spark.size;
        harvester.body.visible = u < 1;
        if (u < SPLIT_AT) {
          const a = ease(u / SPLIT_AT);
          const from = -side * (W / 2 + 2.2);
          harvester.body.position.set(from + (nowX - from) * a, 0, LANE_Z);
          // Facing the way it drives until the last stretch, then swinging round to face the wheat.
          const swing = Math.max(0, (a - 0.82) / 0.18);
          harvester.body.rotation.y = (side > 0 ? 0 : Math.PI) + (side > 0 ? 1 : -1) * swing * (Math.PI / 2);
          harvester.body.scale.setScalar(scale);
        } else {
          const b = (u - SPLIT_AT) / (1 - SPLIT_AT);
          harvester.body.position.set(nowX, 0, LANE_Z - b * (LANE_Z + D / 2 + 0.9));
          harvester.body.rotation.y = Math.PI / 2;
          harvester.body.scale.setScalar(scale * (b > 0.8 ? (1 - b) / 0.2 : 1));
        }
        harvester.reel.rotation.z = -t * 9;
      }
      if (u >= 1) {
        flights[i] = null;
        venuePulse = 1;
        sparks.setMatrixAt(lp, hidden);
        sparks.setMatrixAt(cut, hidden);
        continue;
      }
      busy = true;
      const meetY = nowY + 0.22;
      const big = f.spark.size;
      if (u < SPLIT_AT) {
        // In from the side the swap pushed from, in an arc, down to the price.
        const a = ease(u / SPLIT_AT);
        const from = f.spark.side === 'buy' ? -W / 2 - 1.4 : W / 2 + 1.4;
        // Low and in front, so a swap on its way in is never mistaken for the venue's part on its way up.
        p.set(from + (nowX - from) * a, 0.45 + (meetY - 0.45) * a + Math.sin(a * Math.PI) * 0.7, (1 - a) * D * 0.62);
        // In the field the harvester brings the swap in; in the hills, a spark does.
        if (harvester) sparks.setMatrixAt(lp, hidden);
        else put(lp, p, big * 1.25);
        sparks.setMatrixAt(cut, hidden);
      } else {
        if (!f.split) {
          // It has reached the price: the field is worked from here, the way this swap pushed.
          f.split = true;
          if (farm) {
            const dir = f.spark.side === 'buy' ? 1 : -1;
            waves.push({ at: t, x: nowX, dir, size: f.spark.size });
            throwChaff(t, dir, f.spark.size);
            millKick = Math.max(millKick, f.spark.size);
          }
        }
        const b = ease((u - SPLIT_AT) / (1 - SPLIT_AT));
        // The positions' part sinks into the hill at the price, and is gone.
        p.set(nowX, meetY - (meetY - nowY * 0.5) * b, 0);
        put(lp, p, big * 1.25 * Math.cbrt(1 - venueShare) * (1 - b));
        // The venue's part rises to the venue's mark.
        p.set(nowX + (venueAt.x - nowX) * b, meetY + (venueAt.y - meetY) * b + Math.sin(b * Math.PI) * 0.5, venueAt.z * b);
        put(cut, p, venueShare > 0 ? big * 1.25 * Math.cbrt(venueShare) * (1 - b * 0.4) : 0);
      }
    }
    sparks.instanceMatrix.needsUpdate = true;
    // The page's swaps have all flown: rest, then run them again.
    if (!busy && queue.length === 0 && all.length > 0) {
      idleSince ??= t;
      if (t - idleSince >= REPLAY_REST_S) {
        queue = [...all];
        idleSince = null;
      }
    }
  };

  const v = new THREE.Vector3();
  const markOf = (at: THREE.Vector3) => {
    v.copy(at).project(camera);
    return { x: (v.x * 0.5 + 0.5) * size.width, y: (-v.y * 0.5 + 0.5) * size.height };
  };

  /** How far a point of the canvas is from a post, in CSS pixels: the post is a line from the floor to its knob. */
  const a2 = new THREE.Vector3();
  const b2 = new THREE.Vector3();
  const postDistance = (x: number, y: number, floorX: number): number => {
    const a = markOf(a2.set(floorX, 0, postZ));
    const b = markOf(b2.set(floorX, postTall, postZ));
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = dx * dx + dy * dy;
    const u = len === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len));
    return Math.hypot(x - (a.x + dx * u), y - (a.y + dy * u));
  };
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  // The upright plane the posts stand in, through the middle of the floor.
  const postPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -postZ);
  const hit = new THREE.Vector3();

  const frame = () => {
    if (disposed) return;
    timer.update();
    const dt = Math.min(0.1, timer.getDelta());
    const t = timer.getElapsed();
    placeCamera(t);
    paintLand(dt);
    paintField(t);
    paintAir(t);
    placeGhost();
    if (!opts.still) {
      flySparks(t);
      if (!farm) venue.rotation.y = t * 0.6;
      venuePulse = Math.max(0, venuePulse - dt * 1.6);
      venue.scale.setScalar(1 + venuePulse * (farm ? 0.12 : 0.5));
      sheetMaterial.opacity = farm ? 0.9 : 0.14 + Math.sin(t * 1.8) * 0.03;
      // The mill turns in the wind, and faster for a moment when a swap lands.
      millKick = Math.max(0, millKick - dt * 0.7);
      rotor.rotation.z -= dt * (0.7 + millKick * 7);
    } else if (farm) {
      sheetMaterial.opacity = 0.9;
    }
    renderer.render(scene, camera);
    // The price's label stands over the windmill in the field, over the sheet in the hills.
    const nowTop = farm ? p.set(nowX, MILL_TALL + MILL_BLADE + 0.1, mill.position.z) : p.set(nowX, H * 1.18, 0);
    opts.onFrame({ now: markOf(nowTop), venue: markOf(venueAt) });
  };

  const start = () => {
    if (opts.still) frame();
    else void renderer.setAnimationLoop(frame);
  };
  const stop = () => void renderer.setAnimationLoop(null);

  return {
    engine,
    set(input) {
      target = input.layout;
      venueShare = Math.max(0, Math.min(1, input.venueShare));
      all = input.sparks;
      // A swap not seen before flies next; the ones already shown wait for the replay.
      const fresh = all.filter((x) => !seen.has(x.signature));
      for (const x of fresh) seen.add(x.signature);
      queue.push(...fresh);
      ghost = input.ghost;
      buildSlabs();
      if (opts.still && running) frame();
    },
    resize(width, height, pixelRatio) {
      size = { width: Math.max(1, width), height: Math.max(1, height) };
      renderer.setPixelRatio(Math.min(2, pixelRatio));
      renderer.setSize(size.width, size.height, false);
      camera.aspect = size.width / size.height;
      camera.updateProjectionMatrix();
      if (opts.still && running) frame();
    },
    setRunning(on) {
      if (on === running || disposed) return;
      running = on;
      if (on) start();
      else stop();
    },
    turn(dx) {
      azimuth = Math.max(-TURN_LIMIT, Math.min(TURN_LIMIT, azimuth - dx * 0.006));
      if (opts.still && running) frame();
    },
    grab(x, y) {
      if (!ghost) return null;
      const lo = postDistance(x, y, xAt(ghost.from));
      const hi = postDistance(x, y, xAt(ghost.to));
      if (Math.min(lo, hi) > GRAB_PX) return null;
      return lo <= hi ? 'lo' : 'hi';
    },
    fractionAt(x, y) {
      ndc.set((x / size.width) * 2 - 1, -(y / size.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      if (!ray.ray.intersectPlane(postPlane, hit)) return null;
      return Math.max(0, Math.min(1, hit.x / W + 0.5));
    },
    hold(on) {
      holding = on;
    },
    dispose() {
      disposed = true;
      stop();
      for (const g of [land, sheetGeometry, sheetEdge.geometry, venueGeometry, slabGeometry, slabEdges, sparkGeometry, postGeometry, knobGeometry, cropGeometry, soilGeometry, furrowGeometry, grid.geometry]) g.dispose();
      for (const mat of [landMaterial, wireMaterial, sheetMaterial, edgeMaterial, venueMaterial, slabFill.in, slabFill.out, slabLine.in, slabLine.out, sparkMaterial, ghostFill, ghostLine, postMaterial, cropMaterial, soilMaterial, furrowMaterial, grid.material as THREE.Material]) mat.dispose();
      crops.dispose();
      motes.dispose();
      shades.dispose();
      for (const x of extras) x.dispose();
      sparks.dispose();
      renderer.dispose();
    },
  };
}
