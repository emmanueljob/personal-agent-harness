import * as THREE from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import type {BookSpec} from './book-spec';
import {prng} from './book-spec';
import {walnutTile, type PbrSet} from './pbr-textures';
import {occlude, openSlot, type BayUniforms} from './occlusion';

// One bay of a walnut bookcase, built from separate boards so the grain of
// each runs along its length and the joints read as joints. The shelf surface
// is y = 0, the open front is z = 0 and the bay is centered on x.

export const BOARD = .022, BACK = .006;

function board(width: number, height: number, depth: number, grain: 0 | 1 | 2, random: () => number) {
  const geometry = new RoundedBoxGeometry(width, height, depth, 2, .0011);
  const position = geometry.attributes.position, uv = geometry.attributes.uv, perSide = position.count / 6;
  const ou = random(), ov = random();
  for (let i = 0; i < position.count; i++) {
    const facing = Math.floor(i / perSide) >> 1, p = [position.getX(i), position.getY(i), position.getZ(i)];
    if (facing === grain) {
      // End grain: the same figure seen across the fibers, tight and dark.
      const [a, b] = [0, 1, 2].filter(axis => axis !== grain);
      uv.setXY(i, p[a] / (walnutTile.u * .06) + ou, p[b] / walnutTile.v * 1.4 + ov);
    } else {
      const across = 3 - grain - facing;
      uv.setXY(i, p[grain] / walnutTile.u + ou, p[across] / walnutTile.v + ov);
    }
  }
  return geometry;
}

export type Bay = {group: THREE.Group; innerWidth: number; innerHeight: number; depth: number; shelves: number; pitch: number; outerHeight: number; middle: number; dispose: () => void};

export function buildBay(innerWidth: number, innerHeight: number, depth: number, wood: PbrSet, uniforms: BayUniforms, shelves = 1): Bay {
  const group = new THREE.Group(), random = prng(7411), geometries: THREE.BufferGeometry[] = [];
  const material = occlude(new THREE.MeshPhysicalMaterial({
    map: wood.map, normalMap: wood.normalMap, roughnessMap: wood.roughnessMap, roughness: 1, metalness: 0,
    normalScale: new THREE.Vector2(.42, .42), clearcoat: .1, clearcoatRoughness: .55,
  }), uniforms, openSlot());
  const add = (w: number, h: number, d: number, grain: 0 | 1 | 2, x: number, y: number, z: number) => {
    const geometry = board(w, h, d, grain, random); geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, material); mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh); return mesh;
  };
  // Shelf surfaces sit at y = 0, -pitch, -2 pitch ...: the top shelf first, as the catalog reads.
  const pitch = innerHeight + BOARD, outerHeight = shelves * pitch + BOARD, middle = innerHeight - outerHeight / 2 + BOARD, front = .003;
  // Sides run the full height; the shelves and top are housed between them, set back a hair.
  for (const side of [-1, 1]) add(BOARD, outerHeight, depth + front, 1, side * (innerWidth + BOARD) / 2, middle, (front - depth) / 2);
  // Variance shadow maps take in every surface that receives shadow, so each shelf shades the one below.
  for (let row = 0; row < shelves; row++) add(innerWidth, BOARD, depth, 0, 0, -row * pitch - BOARD / 2, -depth / 2);
  add(innerWidth, BOARD, depth, 0, 0, innerHeight + BOARD / 2, -depth / 2);
  add(innerWidth + 2 * BOARD - .008, outerHeight - .008, BACK, 1, 0, middle, -depth - BACK / 2 + .0002);
  uniforms.uBayMin.value.set(-innerWidth / 2, 0, -depth); uniforms.uBayMax.value.set(innerWidth / 2, innerHeight, 0); uniforms.uBayPitch.value = pitch;
  return {group, innerWidth, innerHeight, depth, shelves, pitch, outerHeight, middle, dispose: () => { geometries.forEach(g => g.dispose()); material.dispose(); }};
}

// Where each book stands. `x` is the middle of its thickness at shelf level,
// `spineZ` the plane its spine sits on, `lean` a roll about the bottom edge on
// the side it leans towards (positive leans right).
// `base` is the height of the shelf it stands on.
export type Placement = {x: number; spineZ: number; lean: number; row: number; base: number};

// One shelf. With no `width` the shelf is made to fit the books (the last two slump against
// the side). With a `width`, the books start at the left side and may not use more than it;
// `innerWidth` then reports what they would need, so the caller can deal one fewer.
export function arrange(specs: BookSpec[], seed = 31, width?: number, slump = true): {placements: Placement[]; innerWidth: number} {
  const random = prng(seed), slumped = slump && specs.length > 6 ? 2 : 0, upright = specs.length - slumped;
  const placements: Placement[] = [];
  const setback = () => -.017 + (random() < .25 ? -.004 - .007 * random() : (random() - .5) * .006);
  let cursor = .0012;
  for (let i = 0; i < upright; i++) {
    const spec = specs[i], next = specs[i + 1], prev = specs[i - 1];
    let lean = 0;
    const roll = random();
    // A few books rest lightly against a neighbor instead of standing square.
    if (roll < .16 && next && i < upright - 1) lean = (.5 + random()) * .012;
    else if (roll > .88 && prev && placements[i - 1].lean === 0) lean = -(.5 + random()) * .011;
    if (lean < 0) cursor += Math.min(spec.height, prev.height) * Math.tan(-lean);
    cursor += .0002 + random() * .0009;
    placements.push({x: cursor + spec.thickness / 2, spineZ: setback(), lean, row: 0, base: 0});
    cursor += spec.thickness;
    if (lean > 0) cursor += Math.min(spec.height, next.height) * Math.tan(lean);
  }
  // The last books have slumped against the side of the case. On a shelf of a set width they
  // lean further to take up what room is left, and beyond that stand apart from the rest.
  const last = specs.at(-1)!, uprightEnd = cursor, depths = Array.from({length: slumped}, setback);
  const slumpTo = (angle: number, start: number) => {
    placements.length = upright; cursor = start;
    for (let i = upright; i < specs.length; i++) {
      const spec = specs[i];
      const right = i === upright ? cursor + .0035 + spec.thickness * Math.cos(angle) : cursor + spec.thickness / Math.cos(angle) + .0003;
      placements.push({x: right - spec.thickness / 2, spineZ: depths[i - upright], lean: angle, row: 0, base: 0});
      cursor = right;
    }
    return slumped ? cursor + last.height * Math.sin(angle) + .0004 : cursor + .0015;
  };
  let angle = .1 + random() * .035, innerWidth = slumpTo(angle, uprightEnd);
  if (width !== undefined && slumped && innerWidth < width) {
    for (let i = 0; i < 12 && angle < .27; i++) { angle = Math.min(.27, angle + (width - innerWidth) / last.height); innerWidth = slumpTo(angle, uprightEnd); if (width - innerWidth < .0005) break; }
    if (innerWidth < width) innerWidth = slumpTo(angle, uprightEnd + width - innerWidth);
  }
  const origin = (width ?? innerWidth) / 2;
  for (const placement of placements) placement.x -= origin;
  return {placements, innerWidth};
}

// Deal the catalog out along shelves of a set width, top shelf first, keeping its order.
export function fillShelves(specs: BookSpec[], width: number, pitch: number, seed = 31): {placements: Placement[]; rows: number[][]} {
  const placements: Placement[] = [], rows: number[][] = [], random = prng(seed * 7 + 3);
  for (let start = 0; start < specs.length;) {
    let count = 0, used = 0;
    while (start + count < specs.length && used + specs[start + count].thickness + .0012 <= width - .004) used += specs[start + count++].thickness + .0012;
    count = Math.max(1, count);
    const row = rows.length, more = start + count < specs.length, slump = more && random() < .62;
    let placed = arrange(specs.slice(start, start + count), seed + row * 13, width, slump);
    while (count > 1 && placed.innerWidth > width + 1e-6) placed = arrange(specs.slice(start, start + --count), seed + row * 13, width, slump);
    rows.push(placed.placements.map((placement, i) => { placement.row = row; placement.base = -row * pitch; placements.push(placement); return start + i; }));
    start += count;
  }
  return {placements, rows};
}

// World matrix of a closed book at rest. The rig's origin is the middle of the
// closed book; shelved, its spine faces +z and its front board faces +x.
const yaw = new THREE.Matrix4().makeRotationY(Math.PI / 2), roll = new THREE.Matrix4(), shift = new THREE.Matrix4();
export function restMatrix(spec: BookSpec, placement: Placement, out = new THREE.Matrix4()) {
  out.makeTranslation(placement.x, spec.height / 2, placement.spineZ - spec.depth / 2).multiply(yaw);
  const base = placement.base;
  if (placement.lean) {
    const pivot = placement.x + Math.sign(placement.lean) * spec.thickness / 2;
    roll.makeRotationZ(-placement.lean);
    out.premultiply(shift.makeTranslation(-pivot, 0, 0)).premultiply(roll).premultiply(shift.makeTranslation(pivot, 0, 0));
  }
  return base ? out.premultiply(shift.makeTranslation(0, base, 0)) : out;
}
