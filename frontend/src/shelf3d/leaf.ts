import * as THREE from 'three';
import {PAGE_SEGMENTS, integrate, newCurve, type Section} from './book-kinematics';

// One loose leaf in flight between the two stacks. Its shape is a blend, in
// tangent angle, of the page it lifted from and the page it will land on, so
// it leaves the sewing at the right angle, keeps its length and meets either
// stack exactly. Three numbers describe it: how far over the part near the
// spine is (`root`), how far over the free edge is (`tip`), and a twist that
// lets the corner that was picked up lead.

const ROWS = 6;

export class Leaf {
  readonly mesh: THREE.Mesh;
  readonly front: THREE.MeshStandardMaterial; readonly back: THREE.MeshStandardMaterial;
  index = -1; flying = false; held = false; dest: 0 | 1 = 1;
  root = 0; tip = 0; rootSpeed = 0; tipSpeed = 0; twist = 0; twistGoal = 0; pace = 1;
  private position: THREE.BufferAttribute; private row = newCurve();

  constructor(private pageH: number, paper: string, tooth: THREE.Texture, prepare: (material: THREE.MeshStandardMaterial) => THREE.MeshStandardMaterial) {
    const columns = PAGE_SEGMENTS + 1, count = columns * (ROWS + 1);
    const geometry = new THREE.BufferGeometry();
    this.position = new THREE.BufferAttribute(new Float32Array(count * 3), 3); this.position.setUsage(THREE.DynamicDrawUsage);
    const uv = new THREE.BufferAttribute(new Float32Array(count * 2), 2), index: number[] = [];
    for (let j = 0; j <= ROWS; j++) for (let k = 0; k < columns; k++) {
      uv.setXY(j * columns + k, Math.pow(k / PAGE_SEGMENTS, 1.75), j / ROWS);
      if (j < ROWS && k < PAGE_SEGMENTS) { const a = j * columns + k; index.push(a, a + 1, a + columns + 1, a, a + columns + 1, a + columns); }
    }
    geometry.setAttribute('position', this.position); geometry.setAttribute('uv', uv); geometry.setIndex(index);
    // The same triangles are drawn twice: recto on their front, verso on their back.
    geometry.addGroup(0, index.length, 0); geometry.addGroup(0, index.length, 1);
    const material = (side: THREE.Side) => prepare(new THREE.MeshStandardMaterial({color: paper, roughness: .9, normalMap: tooth, normalScale: new THREE.Vector2(.3, .3), side, shadowSide: THREE.DoubleSide}));
    this.front = material(THREE.FrontSide); this.back = material(THREE.BackSide);
    this.mesh = new THREE.Mesh(geometry, [this.front, this.back]);
    this.mesh.castShadow = true; this.mesh.receiveShadow = true; this.mesh.frustumCulled = false;
    this.mesh.raycast = () => {};   // picking goes through the book itself
  }

  get progress() { return Math.min(1, Math.max(0, .5 * (this.root + this.tip))); }

  shape(section: Section, stations: Float32Array) {
    const {row, position} = this, columns = PAGE_SEGMENTS + 1, width = stations[PAGE_SEGMENTS];
    const from = section.rightTop, to = section.leftTop, half = this.pageH / 2;
    for (let j = 0; j <= ROWS; j++) {
      const v = j / ROWS;
      for (let k = 0; k < columns; k++) {
        const along = Math.pow(stations[k] / width, 1.5);
        const turn = Math.min(1, Math.max(0, this.root + (this.tip - this.root + this.twist * (v - .5)) * along));
        row.theta[k] = from.theta[k] + (to.theta[k] - from.theta[k]) * turn;
      }
      integrate(row, stations, from.x[0], from.z[0]);
      for (let k = 0; k < columns; k++) position.setXYZ(j * columns + k, row.x[k], (v - .5) * 2 * half, row.z[k]);
    }
    position.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
  }

  dispose() { this.mesh.geometry.dispose(); this.front.dispose(); this.back.dispose(); }
}
