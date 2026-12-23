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

export type Bay = {group: THREE.Group; innerWidth: number; innerHeight: number; depth: number; dispose: () => void};

export function buildBay(innerWidth: number, innerHeight: number, depth: number, wood: PbrSet, uniforms: BayUniforms): Bay {
  const group = new THREE.Group(), random = prng(7411), geometries: THREE.BufferGeometry[] = [];
  const material = occlude(new THREE.MeshPhysicalMaterial({
    map: wood.map, normalMap: wood.normalMap, roughnessMap: wood.roughnessMap, roughness: 1, metalness: 0,
    normalScale: new THREE.Vector2(.42, .42), clearcoat: .1, clearcoatRoughness: .55,
  }), uniforms, openSlot());
  const add = (w: number, h: number, d: number, grain: 0 | 1 | 2, x: number, y: number, z: number) => {
    const geometry = board(w, h, d, grain, random); geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, material); mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh); return mesh;
  };
  const outerHeight = innerHeight + 2 * BOARD, front = .003;
  // Sides run the full height; the shelf and top are housed between them, set back a hair.
  for (const side of [-1, 1]) add(BOARD, outerHeight, depth + front, 1, side * (innerWidth + BOARD) / 2, innerHeight / 2, (front - depth) / 2);
  // The shelf is lit from above and shades nothing that matters; left out of the shadow map it
  // cannot smear the map where the feet of the spines meet it.
  add(innerWidth, BOARD, depth, 0, 0, -BOARD / 2, -depth / 2).castShadow = false;
  add(innerWidth, BOARD, depth, 0, 0, innerHeight + BOARD / 2, -depth / 2);
  add(innerWidth + 2 * BOARD - .008, outerHeight - .008, BACK, 1, 0, innerHeight / 2, -depth - BACK / 2 + .0002);
  uniforms.uBayMin.value.set(-innerWidth / 2, 0, -depth); uniforms.uBayMax.value.set(innerWidth / 2, innerHeight, 0);
  return {group, innerWidth, innerHeight, depth, dispose: () => { geometries.forEach(g => g.dispose()); material.dispose(); }};
}

// Where each book stands. `x` is the middle of its thickness at shelf level,
// `spineZ` the plane its spine sits on, `lean` a roll about the bottom edge on
// the side it leans towards (positive leans right).
export type Placement = {x: number; spineZ: number; lean: number};

export function arrange(specs: BookSpec[], seed = 31): {placements: Placement[]; innerWidth: number} {
  const random = prng(seed), slumped = specs.length > 6 ? 2 : 0, upright = specs.length - slumped;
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
    placements.push({x: cursor + spec.thickness / 2, spineZ: setback(), lean});
    cursor += spec.thickness;
    if (lean > 0) cursor += Math.min(spec.height, next.height) * Math.tan(lean);
  }
  // The last books have slumped against the side of the case.
  const angle = .1 + random() * .035;
  for (let i = upright; i < specs.length; i++) {
    const spec = specs[i];
    const right = i === upright ? cursor + .0035 + spec.thickness * Math.cos(angle) : cursor + spec.thickness / Math.cos(angle) + .0003;
    placements.push({x: right - spec.thickness / 2, spineZ: setback(), lean: angle});
    cursor = right;
  }
  const last = specs.at(-1)!;
  const innerWidth = slumped ? cursor + last.height * Math.sin(angle) + .0004 : cursor + .0015;
  for (const placement of placements) placement.x -= innerWidth / 2;
  return {placements, innerWidth};
}

// World matrix of a closed book at rest. The rig's origin is the middle of the
// closed book; shelved, its spine faces +z and its front board faces +x.
const yaw = new THREE.Matrix4().makeRotationY(Math.PI / 2), roll = new THREE.Matrix4(), shift = new THREE.Matrix4();
export function restMatrix(spec: BookSpec, placement: Placement, out = new THREE.Matrix4()) {
  out.makeTranslation(placement.x, spec.height / 2, placement.spineZ - spec.depth / 2).multiply(yaw);
  if (placement.lean) {
    const pivot = placement.x + Math.sign(placement.lean) * spec.thickness / 2;
    roll.makeRotationZ(-placement.lean);
    out.premultiply(shift.makeTranslation(-pivot, 0, 0)).premultiply(roll).premultiply(shift.makeTranslation(pivot, 0, 0));
  }
  return out;
}
