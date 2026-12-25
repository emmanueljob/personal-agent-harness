import * as THREE from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import type {BookLike, BookSpec} from './book-spec';
import {PAGE_SEGMENTS, SPINE_SEGMENTS, closedHeight, integrate, newCurve, newSection, pageStations, solveSection, spineAt, type Section} from './book-kinematics';
import {drawBookArt, type BookArt} from './book-art';
import {clothTile, paperTile} from './pbr-textures';
import {occlude, openSlot, type BayUniforms, type SlotUniform} from './occlusion';
import {Leaf} from './leaf';
import type {PageSet} from './page-art';

// One physical book: two boards, the cloth that wraps the spine and hinges,
// headbands, and the text block as two stacks of pages. The same object stands
// on the shelf, is carried to the reader and opens; nothing is swapped.

export type Kit = {
  anisotropy: number; bay: BayUniforms;
  cloth: {normalMap: THREE.Texture; roughnessMap: THREE.Texture};
  paper: {normalMap: THREE.Texture; roughnessMap: THREE.Texture};
  edges: {map: THREE.Texture; normalMap: THREE.Texture};
  keyDirection: {value: THREE.Vector3}; keyRadiance: {value: THREE.Color};   // the key light, for light through a lifted page
};

const STACK_ROWS = 5, SHEET_TILE = .0128, EDGE_TILE = .03;

function boardGeometry(width: number, height: number, thickness: number) {
  const geometry = new RoundedBoxGeometry(width, height, thickness, 2, Math.min(.0007, thickness * .3));
  const position = geometry.attributes.position, uv = geometry.attributes.uv, perSide = position.count / 6;
  for (let i = 0; i < position.count; i++) {
    const side = Math.floor(i / perSide);
    if (side < 4) continue;
    // Each face reads left to right when looked at from its own side.
    const u = position.getX(i) / width + .5;
    uv.setXY(i, side === 4 ? u : 1 - u, position.getY(i) / height + .5);
  }
  // The four edges share one material, so they go out in a single draw.
  geometry.clearGroups(); geometry.addGroup(0, 4 * perSide, 0); geometry.addGroup(4 * perSide, perSide, 1); geometry.addGroup(5 * perSide, perSide, 2);
  geometry.translate(width / 2, 0, thickness / 2);
  return geometry;
}

function repeated(texture: THREE.Texture, u: number, v: number) {
  const copy = texture.clone(); copy.repeat.set(u, v); copy.needsUpdate = true; return copy;
}

// Text block half: a grid of page curves from the board up to the top page.
class Stack {
  geometry = new THREE.BufferGeometry();
  private position: THREE.BufferAttribute; private uv: THREE.BufferAttribute;
  private rowX = new Float32Array((STACK_ROWS + 1) * (PAGE_SEGMENTS + 1)); private rowZ = new Float32Array((STACK_ROWS + 1) * (PAGE_SEGMENTS + 1));
  private row = newCurve();
  private head: number; private tail: number; private fore: number; private back: number;
  constructor(private left: boolean) {
    const columns = PAGE_SEGMENTS + 1, rows = STACK_ROWS + 1;
    this.head = 2 * columns; this.tail = this.head + rows * columns; this.fore = this.tail + rows * columns; this.back = this.fore + 2 * rows;
    const count = this.back + 2 * rows;
    this.position = new THREE.BufferAttribute(new Float32Array(count * 3), 3); this.position.setUsage(THREE.DynamicDrawUsage);
    this.uv = new THREE.BufferAttribute(new Float32Array(count * 2), 2); this.uv.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.position); this.geometry.setAttribute('uv', this.uv);
    const index: number[] = [];
    const quad = (a: number, b: number, c: number, d: number, flip: boolean) => flip !== left ? index.push(a, c, b, a, d, c) : index.push(a, b, c, a, c, d);
    for (let k = 0; k < PAGE_SEGMENTS; k++) quad(2 * k, 2 * k + 2, 2 * k + 3, 2 * k + 1, false);
    const pageEnd = index.length;
    for (const [base, flip] of [[this.head, true], [this.tail, false]] as const)
      for (let j = 0; j < STACK_ROWS; j++) for (let k = 0; k < PAGE_SEGMENTS; k++) { const a = base + j * columns + k; quad(a, a + 1, a + columns + 1, a + columns, flip); }
    for (let j = 0; j < STACK_ROWS; j++) { const a = this.fore + 2 * j; quad(a, a + 1, a + 3, a + 2, false); }
    const edgeEnd = index.length;
    for (let j = 0; j < STACK_ROWS; j++) { const a = this.back + 2 * j; quad(a, a + 1, a + 3, a + 2, true); }
    this.geometry.setIndex(index);
    this.geometry.addGroup(0, pageEnd, 0); this.geometry.addGroup(pageEnd, edgeEnd - pageEnd, 1); this.geometry.addGroup(edgeEnd, index.length - edgeEnd, 2);
  }
  update(section: Section, spec: BookSpec, stations: Float32Array) {
    const {left, rowX, rowZ, row} = this, columns = PAGE_SEGMENTS + 1, T = spec.blockT, sg = section.right * T, top = left ? section.leftTop : section.rightTop;
    const base = left ? section.alpha : 0, half = spec.pageH / 2, width = spec.pageW;
    const thickness = left ? closedHeight(spec, T) - closedHeight(spec, sg) : closedHeight(spec, sg);
    for (let j = 0; j <= STACK_ROWS; j++) {
      const t = j / STACK_ROWS, start = spineAt(section, spec, left ? T - t * (T - sg) : t * sg);
      for (let k = 0; k < columns; k++) row.theta[k] = base + t * (top.theta[k] - base);
      integrate(row, stations, start.x, start.z);
      rowX.set(row.x, j * columns); rowZ.set(row.z, j * columns);
    }
    const p = this.position, uv = this.uv, last = STACK_ROWS * columns;
    for (let k = 0; k < columns; k++) {
      const x = rowX[last + k], z = rowZ[last + k], u = stations[k] / width;
      p.setXYZ(2 * k, x, -half, z); p.setXYZ(2 * k + 1, x, half, z);
      uv.setXY(2 * k, left ? 1 - u : u, 0); uv.setXY(2 * k + 1, left ? 1 - u : u, 1);
    }
    for (let j = 0; j <= STACK_ROWS; j++) {
      const v = j / STACK_ROWS * thickness / SHEET_TILE;
      for (let k = 0; k < columns; k++) {
        const x = rowX[j * columns + k], z = rowZ[j * columns + k], u = stations[k] / EDGE_TILE;
        p.setXYZ(this.head + j * columns + k, x, half, z); uv.setXY(this.head + j * columns + k, u, v);
        p.setXYZ(this.tail + j * columns + k, x, -half, z); uv.setXY(this.tail + j * columns + k, u + .37, v);
      }
      const fx = rowX[j * columns + PAGE_SEGMENTS], fz = rowZ[j * columns + PAGE_SEGMENTS], bx = rowX[j * columns], bz = rowZ[j * columns];
      p.setXYZ(this.fore + 2 * j, fx, -half, fz); p.setXYZ(this.fore + 2 * j + 1, fx, half, fz);
      uv.setXY(this.fore + 2 * j, 0, v); uv.setXY(this.fore + 2 * j + 1, spec.pageH / EDGE_TILE, v);
      p.setXYZ(this.back + 2 * j, bx, -half, bz); p.setXYZ(this.back + 2 * j + 1, bx, half, bz);
      uv.setXY(this.back + 2 * j, 0, v); uv.setXY(this.back + 2 * j + 1, 1, v);
    }
    p.needsUpdate = true; uv.needsUpdate = true;
    this.geometry.computeVertexNormals(); this.geometry.computeBoundingSphere(); this.geometry.computeBoundingBox();
  }
}

// Cloth from one board edge across the spine to the other, with thickness.
class Wrap {
  geometry = new THREE.BufferGeometry();
  private position: THREE.BufferAttribute; private normal: THREE.BufferAttribute;
  constructor(private count: number, private clothT: number, private height: number, run: Float32Array) {
    const total = count * 8;
    this.position = new THREE.BufferAttribute(new Float32Array(total * 3), 3); this.position.setUsage(THREE.DynamicDrawUsage);
    this.normal = new THREE.BufferAttribute(new Float32Array(total * 3), 3); this.normal.setUsage(THREE.DynamicDrawUsage);
    const uv = new THREE.BufferAttribute(new Float32Array(total * 2), 2), length = run[count - 1];
    const index: number[] = [], inner: number[] = [];
    for (let i = 0; i < count; i++) {
      const u = run[i] / length;
      uv.setXY(2 * i, u, 0); uv.setXY(2 * i + 1, u, 1); uv.setXY(2 * (count + i), u, 0); uv.setXY(2 * (count + i) + 1, u, 1);
      if (i === count - 1) continue;
      const a = 2 * i, b = 2 * (count + i), top = 4 * count + 2 * i, bottom = 6 * count + 2 * i;
      index.push(a, a + 2, a + 3, a, a + 3, a + 1);          // outside
      inner.push(b, b + 3, b + 2, b, b + 1, b + 3);          // inside
      inner.push(top, top + 3, top + 2, top, top + 1, top + 3);
      inner.push(bottom, bottom + 2, bottom + 3, bottom, bottom + 3, bottom + 1);
    }
    this.geometry.setAttribute('position', this.position); this.geometry.setAttribute('normal', this.normal); this.geometry.setAttribute('uv', uv);
    this.geometry.setIndex([...index, ...inner]);
    this.geometry.addGroup(0, index.length, 0); this.geometry.addGroup(index.length, inner.length, 1);
  }
  update(section: Section) {
    const {count, clothT, position: p, normal: n} = this, half = this.height / 2, profile = section.profile, outward = section.profileNormal;
    for (let i = 0; i < count; i++) {
      const x = profile[2 * i], z = profile[2 * i + 1], nx = outward[2 * i], nz = outward[2 * i + 1], ix = x - nx * clothT, iz = z - nz * clothT;
      p.setXYZ(2 * i, x, -half, z); p.setXYZ(2 * i + 1, x, half, z); n.setXYZ(2 * i, nx, 0, nz); n.setXYZ(2 * i + 1, nx, 0, nz);
      const b = 2 * (count + i); p.setXYZ(b, ix, -half, iz); p.setXYZ(b + 1, ix, half, iz); n.setXYZ(b, -nx, 0, -nz); n.setXYZ(b + 1, -nx, 0, -nz);
      const top = 4 * count + 2 * i; p.setXYZ(top, ix, half, iz); p.setXYZ(top + 1, x, half, z); n.setXYZ(top, 0, 1, 0); n.setXYZ(top + 1, 0, 1, 0);
      const bottom = 6 * count + 2 * i; p.setXYZ(bottom, ix, -half, iz); p.setXYZ(bottom + 1, x, -half, z); n.setXYZ(bottom, 0, -1, 0); n.setXYZ(bottom + 1, 0, -1, 0);
    }
    p.needsUpdate = true; n.needsUpdate = true; this.geometry.computeBoundingSphere(); this.geometry.computeBoundingBox();
  }
}

// Striped silk band glued across the head and tail of the sewn edge.
class Headband {
  geometry = new THREE.BufferGeometry();
  private position: THREE.BufferAttribute;
  private static RING = 6;
  constructor(private y: number, private radius: number) {
    const ring = Headband.RING, count = (SPINE_SEGMENTS + 1) * ring;
    this.position = new THREE.BufferAttribute(new Float32Array(count * 3), 3); this.position.setUsage(THREE.DynamicDrawUsage);
    const uv = new THREE.BufferAttribute(new Float32Array(count * 2), 2), index: number[] = [];
    for (let i = 0; i <= SPINE_SEGMENTS; i++) for (let r = 0; r < ring; r++) {
      uv.setXY(i * ring + r, i / SPINE_SEGMENTS, r / ring);
      if (i < SPINE_SEGMENTS) { const a = i * ring + r, b = i * ring + (r + 1) % ring; index.push(a, a + ring, b + ring, a, b + ring, b); }
    }
    this.geometry.setAttribute('position', this.position); this.geometry.setAttribute('uv', uv); this.geometry.setIndex(index);
  }
  update(section: Section) {
    const ring = Headband.RING, p = this.position, sx = section.spineX, sz = section.spineZ;
    for (let i = 0; i <= SPINE_SEGMENTS; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(SPINE_SEGMENTS, i + 1);
      const tx = sx[i1] - sx[i0], tz = sz[i1] - sz[i0], len = Math.hypot(tx, tz) || 1, ox = -tz / len, oz = tx / len;   // away from the pages
      for (let r = 0; r < ring; r++) {
        const a = r / ring * Math.PI * 2, c = Math.cos(a) * this.radius, s = Math.sin(a) * this.radius;
        p.setXYZ(i * ring + r, sx[i] - ox * this.radius * .5 + ox * c, this.y + s, sz[i] - oz * this.radius * .5 + oz * c);
      }
    }
    p.needsUpdate = true; this.geometry.computeVertexNormals(); this.geometry.computeBoundingSphere();
  }
}

function headbandTexture(colors: [string, string]) {
  const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 8;
  const ctx = canvas.getContext('2d')!;
  for (let i = 0; i < 16; i++) { ctx.fillStyle = colors[i % 2]; ctx.fillRect(i * 4, 0, 4, 8); }
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; texture.wrapS = THREE.RepeatWrapping; return texture;
}

export class BookRig {
  readonly group = new THREE.Group();
  readonly body = new THREE.Group();
  readonly slot: SlotUniform = openSlot();
  private covers: THREE.MeshPhysicalMaterial[] = []; private relief = .6;
  readonly section: Section = newSection();
  readonly stations: Float32Array;
  readonly art: BookArt;
  readonly center: THREE.Vector3;
  readonly boardW: number;
  alpha = 0; right = 1;
  readonly pageMaterial: THREE.MeshStandardMaterial; readonly facingMaterial: THREE.MeshStandardMaterial;
  private frontHinge = new THREE.Group();
  private rightStack = new Stack(false); private leftStack = new Stack(true);
  private leftMesh: THREE.Mesh; private rightMesh: THREE.Mesh;
  readonly leaves: Leaf[] = []; pages: PageSet | null = null;
  private blank: THREE.Texture; private pageTooth: THREE.Texture; private pastedown: THREE.MeshStandardMaterial; private endpaper: THREE.Texture | null = null;
  private wrap: Wrap; private bands: Headband[];
  private textures: THREE.Texture[] = []; private materials: THREE.Material[] = []; private geometries: THREE.BufferGeometry[] = [];

  constructor(readonly book: BookLike, readonly spec: BookSpec, private kit: Kit) {
    const {pageW, pageH, boardT: b, square, joint, height} = spec;
    this.stations = pageStations(pageW);
    solveSection(this.section, spec, this.stations, 0, 1);
    const chord = closedHeight(spec, spec.blockT), boardW = this.boardW = pageW + square - joint;
    this.center = new THREE.Vector3((pageW + square - spec.spineOut) / 2, 0, chord / 2);
    this.body.position.copy(this.center).multiplyScalar(-1);
    this.group.add(this.body);

    const run = this.section.profileLength, wrapLength = run[this.section.profileCount - 1];
    const art = this.art = drawBookArt(book, spec, boardW, wrapLength, this.section.spineRange);
    const canvasTexture = (canvas: HTMLCanvasElement, srgb: boolean) => { const t = new THREE.CanvasTexture(canvas); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.anisotropy = kit.anisotropy; t.userData.size = canvas.width + 'x' + canvas.height; this.textures.push(t); return t; };
    const keep = <T extends THREE.Material>(m: T) => { this.materials.push(m); return occlude(m, kit.bay, this.slot); };
    const cloth = spec.kind === 'cloth';
    const cover = (layer: {color: HTMLCanvasElement; orm: HTMLCanvasElement}, w: number) => {
      const orm = canvasTexture(layer.orm, false);
      const weave = cloth ? repeated(kit.cloth.normalMap, w / clothTile, height / clothTile) : repeated(kit.paper.normalMap, w / paperTile, height / paperTile);
      this.textures.push(weave);
      return keep(new THREE.MeshPhysicalMaterial({
        map: canvasTexture(layer.color, true), roughnessMap: orm, metalnessMap: orm, roughness: 1, metalness: 1,
        normalMap: weave, normalScale: new THREE.Vector2(cloth ? .6 : .12, cloth ? .6 : .12),
        ...(cloth ? {sheen: .55, sheenRoughness: .6, sheenColor: new THREE.Color(spec.color).lerp(new THREE.Color('#ffffff'), .35)} : {clearcoat: spec.gloss > .55 ? .26 : .06, clearcoatRoughness: .36}),
      }));
    };
    const frontMaterial = cover(art.front, boardW), backMaterial = cover(art.back, boardW), wrapMaterial = cover(art.wrap, wrapLength);
    this.covers = [frontMaterial, backMaterial, wrapMaterial]; this.relief = cloth ? .6 : .12; for (const m of this.covers) m.normalScale.setScalar(this.relief * .4);
    const edgeMaterial = keep(new THREE.MeshStandardMaterial({color: spec.color, roughness: cloth ? .92 : .5}));
    const tooth = (w: number, h: number) => { const t = repeated(kit.paper.normalMap, w / paperTile, h / paperTile); this.textures.push(t); return t; };
    const pastedown = this.pastedown = keep(new THREE.MeshStandardMaterial({color: spec.endpaper, roughness: .9, normalMap: tooth(boardW, height), normalScale: new THREE.Vector2(.25, .25)}));
    const pageTooth = tooth(pageW, pageH);
    const paper = () => keep(new THREE.MeshStandardMaterial({color: spec.paper, roughness: .9, normalMap: pageTooth, normalScale: new THREE.Vector2(.3, .3)}));
    this.pageTooth = pageTooth;
    const plain = document.createElement('canvas'); plain.width = plain.height = 4; const plainContext = plain.getContext('2d')!; plainContext.fillStyle = '#ffffff'; plainContext.fillRect(0, 0, 4, 4);
    this.blank = new THREE.CanvasTexture(plain); this.blank.colorSpace = THREE.SRGBColorSpace; this.textures.push(this.blank);
    this.pageMaterial = paper(); this.facingMaterial = paper();
    pastedown.map = this.blank;
    for (const material of [this.pageMaterial, this.facingMaterial]) { material.map = this.blank; material.polygonOffset = true; material.polygonOffsetFactor = 0; material.polygonOffsetUnits = 3; }
    const cut = keep(new THREE.MeshStandardMaterial({color: spec.paper, map: kit.edges.map, normalMap: kit.edges.normalMap, normalScale: new THREE.Vector2(.3, .3), roughness: .88}));
    const lining = keep(new THREE.MeshStandardMaterial({color: '#5d5346', roughness: .95}));
    this.setEdgeColor = (hex: string) => edgeMaterial.color.set(hex);

    const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], parent: THREE.Object3D = this.body) => {
      const m = new THREE.Mesh(geometry, material); m.castShadow = true; m.receiveShadow = true; parent.add(m); this.geometries.push(geometry); return m;
    };
    // Board faces: +x, -x, +y, -y, +z, -z. The back board's outside is -z.
    const back = mesh(boardGeometry(boardW, height, b), [edgeMaterial, pastedown, backMaterial]);
    back.position.set(joint, 0, -b);
    mesh(boardGeometry(boardW, height, b), [edgeMaterial, frontMaterial, pastedown], this.frontHinge);
    this.body.add(this.frontHinge);
    this.rightMesh = mesh(this.rightStack.geometry, [this.pageMaterial, cut, lining]);
    this.leftMesh = mesh(this.leftStack.geometry, [this.facingMaterial, cut, lining]);
    this.wrap = new Wrap(this.section.profileCount, spec.clothT, height, run);
    // Inside the hinge the endpaper carries on across the joint; the cover's own color never shows there.
    const hinge = keep(new THREE.MeshStandardMaterial({color: new THREE.Color(spec.color).lerp(new THREE.Color('#110d0b'), .46), roughness: .92}));
    mesh(this.wrap.geometry, [wrapMaterial, hinge]);
    const bandTexture = headbandTexture(spec.headband); bandTexture.repeat.set(spec.blockT / .008, 1); this.textures.push(bandTexture);
    const bandMaterial = keep(new THREE.MeshStandardMaterial({map: bandTexture, roughness: .7}));
    this.bands = [pageH / 2 - .0002, -pageH / 2 + .0002].map(y => { const band = new Headband(y, .0013); mesh(band.geometry, bandMaterial); return band; });
    this.pose(0, 1);
  }
  setEdgeColor: (hex: string) => void = () => {};

  // Re-solve the cross-section and move every part to match.
  pose(alpha: number, right: number, leftPages = right < .9995, rightPages = right > .0005) {
    this.alpha = alpha; this.right = right;
    const section = solveSection(this.section, this.spec, this.stations, alpha, right);
    this.frontHinge.position.set(section.frontEdge[0], 0, section.frontEdge[1]);
    this.frontHinge.rotation.y = -alpha;
    this.rightMesh.visible = rightPages;
    if (this.rightMesh.visible) this.rightStack.update(section, this.spec, this.stations);
    this.leftMesh.visible = leftPages;
    if (this.leftMesh.visible) this.leftStack.update(section, this.spec, this.stations);
    this.wrap.update(section);
    for (const band of this.bands) band.update(section);
  }

  // Printed pages and the loose leaves exist only while the book is in hand.
  beginReading(pages: PageSet, count: number) {
    if (this.pages) return;
    this.pages = pages;
    // Printed endpaper pasted inside the boards, with the cloth turned in around it.
    const canvas = document.createElement('canvas'), scale = 3200; canvas.width = Math.round(this.boardW * scale); canvas.height = Math.round(this.spec.height * scale);
    const c = canvas.getContext('2d')!, rim = .0032 * scale;
    c.fillStyle = this.spec.kind === 'cloth' ? this.spec.color : this.art.base; c.fillRect(0, 0, canvas.width, canvas.height);
    c.save(); c.beginPath(); c.rect(rim, rim, canvas.width - 2 * rim, canvas.height - 2 * rim); c.clip();
    c.fillStyle = this.spec.color; c.fillRect(0, 0, canvas.width, canvas.height); c.fillStyle = '#110d0b50'; c.fillRect(0, 0, canvas.width, canvas.height);
    // The pattern repeats every 66 by 94 pixels, so one tile is drawn and laid as a fill: a full sheet
    // stroked arc by arc is over a thousand paths, enough to hold up a frame as the book arrives.
    const tile = document.createElement('canvas'); tile.width = 66; tile.height = 94;
    const t = tile.getContext('2d')!; t.strokeStyle = '#edcf9040'; t.lineWidth = 1;
    for (let row = -1; row <= 3; row++) for (let col = -1; col <= 2; col++) {
      const x = col * 66 + (row % 2) * 33, y = row * 47;
      for (let r = 4; r <= 33; r += 4) { t.beginPath(); t.arc(x, y, r, Math.PI, 2 * Math.PI); t.stroke(); }
    }
    c.fillStyle = c.createPattern(tile, 'repeat')!; c.fillRect(0, 0, canvas.width, canvas.height);
    c.restore();
    this.endpaper = new THREE.CanvasTexture(canvas); this.endpaper.colorSpace = THREE.SRGBColorSpace; this.endpaper.anisotropy = this.kit.anisotropy;
    this.pastedown.map = this.endpaper; this.pastedown.color.set('#ffffff');
    for (let i = 0; i < count; i++) { const leaf = this.makeLeaf(); leaf.mesh.visible = false; this.body.add(leaf.mesh); this.leaves.push(leaf); }
  }
  // A loose leaf in this book's paper. Light from the key shows faintly through it.
  makeLeaf() {
    const leaf = new Leaf(this.spec.pageH, this.spec.paper, this.pageTooth, material => occlude(material, this.kit.bay, this.slot, shader => {
      shader.uniforms.uKeyDirection = this.kit.keyDirection; shader.uniforms.uKeyRadiance = this.kit.keyRadiance;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uKeyDirection; uniform vec3 uKeyRadiance;')
        .replace('#include <lights_fragment_end>', /* glsl */`#include <lights_fragment_end>
          vec3 facing = normalize(vOccNormal) * (gl_FrontFacing ? 1.0 : -1.0);
          reflectedLight.directDiffuse += diffuseColor.rgb * RECIPROCAL_PI * uKeyRadiance * vec3(1.0, .9, .74) * max(dot(-facing, uKeyDirection), 0.0) * .3;`);
    }, '-leaf'));
    leaf.front.map = leaf.back.map = this.blank;
    return leaf;
  }
  endReading() {
    for (const leaf of this.leaves) { this.body.remove(leaf.mesh); leaf.dispose(); }
    this.leaves.length = 0;
    this.pageMaterial.map = this.facingMaterial.map = this.blank;
    this.pastedown.map = this.blank; this.pastedown.color.set(this.spec.endpaper); this.endpaper?.dispose(); this.endpaper = null;
    this.pages?.dispose(); this.pages = null;
  }

  // Canvases were redrawn, some at a new size: a texture whose size changed is released first, since its storage is fixed.
  private refreshArt() {
    for (const texture of this.textures) if (texture instanceof THREE.CanvasTexture) {
      const canvas = texture.image as HTMLCanvasElement, size = canvas.width + 'x' + canvas.height;
      if (texture.userData.size && texture.userData.size !== size) texture.dispose();
      texture.userData.size = size; texture.needsUpdate = true;
    }
  }
  private picture(url: string, done: (image: HTMLImageElement) => void) {
    const image = new Image(); image.crossOrigin = 'anonymous'; image.decoding = 'async';
    image.onload = () => { if (this.materials.length) done(image); };
    image.src = url;
  }
  loadCover(url: string, onChange: () => void) {
    this.picture(url, image => { this.art.setCover(image); this.refreshArt(); this.setEdgeColor(this.art.base); onChange(); });
  }
  loadSpine(url: string, corners: [number, number][], onChange: () => void) {
    this.picture(url, image => { this.art.setSpine(image, corners); this.refreshArt(); onChange(); });
  }
  // Full-size cover art for a book that is about to be handled; back to small once it is shelved again.
  // In the hand the art is redrawn at full size and the weave stands at full relief; at shelf distance the
  // weave is finer than a pixel and would only shimmer.
  setSharp(sharp: boolean) { if (sharp === this.sharp) return; this.sharp = sharp; this.art.setSharp(sharp); this.refreshArt(); for (const m of this.covers) m.normalScale.setScalar(this.relief * (sharp ? 1 : .4)); }
  private sharp = false;

  dispose() {
    this.endReading();
    for (const g of this.geometries) g.dispose(); for (const m of this.materials) m.dispose(); for (const t of this.textures) t.dispose();
    this.geometries.length = this.materials.length = this.textures.length = 0;
  }
}
