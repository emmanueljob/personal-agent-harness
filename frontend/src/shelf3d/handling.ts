import * as THREE from 'three';
import type {BookLike, BookSpec} from './book-spec';
import type {BookRig} from './book-rig';
import type {Placement} from './bookcase';
import type {Leaf} from './leaf';
import {pageSet} from './page-art';

// How a book is handled. Everything here is simulated at a fixed step and can
// be reversed at any moment: a book is never teleported, only steered.
//
// Taking a book out follows one path (tip the head out, slide it clear of its
// neighbors, then carry and turn it); putting it back follows another (bring
// it square to its slot, slide it in, push it flush). Both are functions of
// one number, `pull`, and a second number blends between the two paths, so a
// change of mind part-way never produces a jump.

export type Shelved = {index: number; book: BookLike; spec: BookSpec; rig: BookRig; placement: Placement; rest: THREE.Matrix4; slotRest: THREE.Vector4; slotTops: THREE.Vector2};
// The view a held book is presented in: the eye, and the part of the shelf plane the reader can see.
// `across` and `lift` say where the middle of that part lies, right of and below the eye.
export type Frame = {eyeY: number; lift: number; across: number; distance: number; halfHeight: number; aspect: number; innerWidth: number; innerHeight: number};
export type Stage = 'shelf' | 'held' | 'open';

const HOVER = .075, STEP = 1 / 120, POOL = 10, OPEN = 2.88;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (n: number) => { n = clamp01(n); return n * n * (3 - 2 * n); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const X = new THREE.Vector3(1, 0, 0), ONE = new THREE.Vector3(1, 1, 1);

type Neighbor = {entry: Shelved; side: -1 | 1; drag: number; dragSpeed: number; dragMax: number; lean: number; leanSpeed: number; leanMax: number; across: number};
type Motion = {
  entry: Shelved; pull: number; speed: number; goal: number; target: number; returning: number; returnTarget: number;
  restPosition: THREE.Vector3; restTurn: THREE.Quaternion; slide: number; tipMax: number; neighbors: Neighbor[]; out: number;
};

const position = new THREE.Vector3(), turn = new THREE.Quaternion(), positionB = new THREE.Vector3(), turnB = new THREE.Quaternion();
const heldPosition = new THREE.Vector3(), heldTurn = new THREE.Quaternion(), scratch = new THREE.Vector3(), tipTurn = new THREE.Quaternion(), matrix = new THREE.Matrix4(), shift = new THREE.Matrix4();
const closedTurn = new THREE.Quaternion().setFromEuler(new THREE.Euler(-.1, .34, .012, 'YXZ')), openTurn = new THREE.Quaternion().setFromEuler(new THREE.Euler(-.3, 0, 0));

export class Handling {
  stage: Stage = 'shelf';
  focus = 0;      // 0 on the shelf .. 1 in the hand: how far the eye has left the shelf for the book
  held: Motion | null = null;
  onChange: () => void = () => {};
  private motions = new Map<number, Motion>();
  private alpha = 0; private alphaSpeed = 0; private alphaGoal = 0; private alphaTarget = 0;
  private turned = 0; private queue: {dest: 0 | 1; at: number}[] = []; private clock = 0; private random = 1;
  private dragLeaf: Leaf | null = null; private dragGoal = 0; private pending = -1; private posed = {alpha: -1, right: -1, left: false, top: false};
  private wantOpen = false; private wantStop = -1;

  constructor(private shelved: Shelved[], private frame: Frame, private anisotropy: number) {}

  get activeIndex() { return this.held ? this.held.entry.index : -1; }
  get spread() { const sheets = this.held?.entry.spec.sheets ?? 0; return this.turned === 0 ? 0 : this.turned >= sheets ? 2 : 1; }
  // True while anything is still moving, so the scene knows to keep drawing.
  get busy() {
    for (const m of this.motions.values()) {
      if (Math.abs(m.goal - m.target) > 1e-5 || Math.abs(m.pull - m.goal) > 2e-4 || Math.abs(m.speed) > 2e-3 || Math.abs(m.returning - m.returnTarget) > 2e-3) return true;
      if (m.neighbors.some(n => Math.abs(n.dragSpeed) > 1e-4 || Math.abs(n.leanSpeed) > 1e-3 || (n.leanMax > 0 && m.out > .97 && !m.returnTarget && n.lean < n.leanMax))) return true;
    }
    return !!this.held && !this.settled;
  }
  get settled() {
    if (!this.held) return this.motions.size === 0;
    const m = this.held, flying = m.entry.rig.leaves.some(leaf => leaf.flying);
    return Math.abs(m.pull - m.target) < .002 && Math.abs(m.speed) < .01 && Math.abs(this.alpha - this.alphaTarget) < .004 && Math.abs(this.alphaSpeed) < .02 && !flying && !this.queue.length;
  }

  private motion(index: number) {
    let m = this.motions.get(index);
    if (m) return m;
    const entry = this.shelved[index], {spec, placement} = entry, restPosition = new THREE.Vector3(), restTurn = new THREE.Quaternion();
    entry.rest.decompose(restPosition, restTurn, scratch);
    // Neighbors are the books beside it on the same shelf.
    const beside = (e?: Shelved) => e && e.placement.row === placement.row ? e : undefined;
    const left = beside(this.shelved[index - 1]), right = beside(this.shelved[index + 1]);
    const proud = Math.max(left ? left.placement.spineZ : -1, right ? right.placement.spineZ : -1, placement.spineZ);
    let tipMax = .2;
    while (tipMax > .05 && spec.height * Math.cos(tipMax) + spec.depth * Math.sin(tipMax) > this.frame.innerHeight - .004) tipMax -= .02;
    // The thinner upright neighbor loses its support and leans into the gap.
    const neighbors: Neighbor[] = [];
    const upright = (e?: Shelved) => !!e && e.placement.lean === 0;
    const faller = placement.lean !== 0 ? null : upright(left) && upright(right) ? (left!.spec.thickness < right!.spec.thickness ? left! : right!) : upright(right) ? right! : upright(left) ? left! : null;
    for (const [nb, side] of [[left, -1], [right, 1]] as const) {
      if (!nb) continue;
      const other = side < 0 ? right : left, gap = spec.thickness - .0006;
      let leanMax = 0;
      if (nb === faller) {
        const a = Math.asin(Math.min(.9, gap / nb.spec.height));
        leanMax = Math.min(.21, !other || other.spec.height >= nb.spec.height * Math.cos(a) ? a : Math.atan(gap / other.spec.height));
      }
      const seed = (nb.spec.seed >>> 3) % 100 / 100;
      neighbors.push({entry: nb, side, drag: 0, dragSpeed: 0, dragMax: .005 + .004 * seed, lean: 0, leanSpeed: 0, leanMax, across: other ? other.placement.x + side * other.spec.thickness / 2 : -side * this.frame.innerWidth / 2});
    }
    m = {entry, pull: 0, speed: 0, goal: 0, target: 0, returning: 0, returnTarget: 0, restPosition, restTurn, slide: spec.depth + .014 + proud - placement.spineZ, tipMax, neighbors, out: 0};
    this.motions.set(index, m);
    return m;
  }

  // ----- intent -----
  hover(index: number) {
    if (this.held) return;
    for (const m of this.motions.values()) if (m.entry.index !== index && m.target <= HOVER) m.target = 0;
    if (index >= 0) this.motion(index).target = HOVER;
  }
  take(index: number) {
    if (this.held && this.held.entry.index !== index) { this.pending = index; this.putBack(); return; }
    for (const m of this.motions.values()) if (m.entry.index !== index && m !== this.held) m.target = 0;
    const m = this.motion(index);
    m.target = 1; m.returnTarget = 0; this.held = m; this.pending = -1; this.stage = 'held'; this.onChange();
  }
  open() {
    if (!this.held) return;
    this.held.target = 1; this.held.returnTarget = 0;
    const {rig, book, spec} = this.held.entry;
    if (!rig.pages) { rig.beginReading(pageSet(book, spec, this.anisotropy), POOL); this.syncPages(); }
    this.wantOpen = true; this.alphaTarget = OPEN; this.stage = 'open'; this.onChange();
  }
  close() {
    if (!this.held) return;
    this.wantOpen = false; this.wantStop = -1; this.queue.length = 0; this.releaseDrag(0);
    this.alphaTarget = 0; this.stage = 'held'; this.onChange();
  }
  putBack() {
    if (!this.held) return;
    this.close(); this.held.target = 0; this.held.returnTarget = 1; this.stage = 'shelf'; this.onChange();
  }
  // Turn to the next or previous printed spread; the leaves between riffle past.
  turnBy(direction: 1 | -1) {
    if (!this.held || this.stage !== 'open') return;
    const sheets = this.held.entry.spec.sheets, stops = [0, 1, sheets], here = this.wantStop >= 0 ? this.wantStop : stops[this.spread];
    const next = stops[Math.min(2, Math.max(0, stops.indexOf(here) + direction))];
    if (next !== here) this.turnTo(next);
  }
  private turnTo(stop: number) {
    if (!this.held) return;
    const flying = this.held.entry.rig.leaves.filter(leaf => leaf.flying);
    for (const leaf of flying) if (!leaf.held) leaf.dest = stop > leaf.index ? 1 : 0;
    this.queue.length = 0;
    const settledAt = this.turned + flying.filter(leaf => leaf.dest === 1).length;
    this.wantStop = stop;
    let at = this.clock;
    // Leaves leave the thumb in uneven clumps: two or three together, then a pause.
    const gap = () => this.next() < .4 ? .012 + .014 * this.next() : .05 + .09 * this.next();
    for (let i = settledAt; i < stop; i++) { this.queue.push({dest: 1, at}); at += gap(); }
    for (let i = settledAt; i > stop; i--) { this.queue.push({dest: 0, at}); at += gap(); }
  }
  private next() { this.random = (Math.imul(this.random, 1664525) + 1013904223) >>> 0; return this.random / 4294967296; }

  // ----- dragging a page: `across` runs from +1 at the right fore-edge to -1 at the left -----
  grab(across: number, height: number) {
    if (!this.held || this.stage !== 'open' || this.dragLeaf || this.queue.length || Math.abs(this.alpha - OPEN) > .25) return false;
    const rig = this.held.entry.rig, sheets = this.held.entry.spec.sheets, forward = across > 0;
    if (rig.leaves.some(leaf => leaf.flying) || (forward ? this.turned >= sheets : this.turned <= 0)) return false;
    const leaf = this.launch(forward ? 1 : 0);
    if (!leaf) return false;
    leaf.held = true; leaf.pace = 1; leaf.twistGoal = (height < 0 ? 1 : -1) * (forward ? .2 : -.2);
    this.dragLeaf = leaf; this.grabAngle = Math.acos(Math.min(1, Math.max(-1, across))); this.dragForward = forward; this.dragGoal = forward ? 0 : 1;
    return true;
  }
  private grabAngle = 0; private dragForward = true;
  drag(across: number) {
    if (!this.dragLeaf) return;
    const angle = Math.acos(Math.min(1, Math.max(-1, across)));
    this.dragGoal = this.dragForward ? clamp01((angle - this.grabAngle) / Math.max(.2, Math.PI - this.grabAngle)) : clamp01(angle / Math.max(.2, this.grabAngle));
  }
  // Letting go: the page's own momentum decides which way it falls.
  releaseDrag(force?: 0 | 1) {
    const leaf = this.dragLeaf;
    if (!leaf || !this.held) return;
    leaf.held = false; leaf.twistGoal = 0; this.dragLeaf = null;
    leaf.dest = force ?? (leaf.tip + .16 * leaf.tipSpeed > .5 ? 1 : 0);
    const sheets = this.held.entry.spec.sheets, landing = this.turned + (leaf.dest ? 1 : 0);
    if (force === undefined && landing !== 0 && landing !== 1 && landing !== sheets) this.turnTo(this.dragForward ? sheets : 1);
  }

  private launch(dest: 0 | 1) {
    const rig = this.held!.entry.rig, leaf = rig.leaves.find(l => !l.flying), pages = rig.pages;
    if (!leaf || !pages) return null;
    const flying = rig.leaves.filter(l => l.flying).length;
    if (dest === 1) { leaf.index = this.turned + flying; leaf.root = leaf.tip = 0; }
    else { this.turned--; leaf.index = this.turned; leaf.root = leaf.tip = 1; }
    leaf.flying = true; leaf.held = false; leaf.dest = dest; leaf.rootSpeed = 0; leaf.tipSpeed = dest ? 1.6 : -1.6;
    leaf.twist = 0; leaf.twistGoal = (this.next() - .5) * .03; leaf.pace = .8 + .45 * this.next();
    leaf.front.map = pages.recto(leaf.index); leaf.back.map = pages.versoFlipped(leaf.index); leaf.mesh.visible = true;
    this.syncPages();
    return leaf;
  }
  // What shows on top of each stack once the flying leaves are discounted.
  private syncPages() {
    if (!this.held) return;
    const {rig, spec} = this.held.entry, pages = rig.pages;
    if (!pages) return;
    const top = this.turned + rig.leaves.filter(leaf => leaf.flying).length;
    if (top < spec.sheets) rig.pageMaterial.map = pages.recto(top);
    if (this.turned > 0) rig.facingMaterial.map = pages.verso(this.turned - 1);
  }

  // ----- simulation -----
  private residue = 0;
  // Above 1 the same motion plays faster. Reduced motion uses a pace so high that a book is
  // simply there in the hand, or back on the shelf, a frame or two later.
  pace = 1;
  advance(seconds: number) {
    this.residue += Math.min(seconds, .25) * this.pace;
    let moved = false;
    while (this.residue >= STEP) { this.residue -= STEP; this.step(STEP); moved = true; }
    if (moved) this.apply();
    // Pages are prepared while the book rests in the hand, where a pause cannot be seen.
    const m = this.held;
    if (m && !m.entry.rig.pages && m.target === 1 && m.pull > .97 && Math.abs(m.speed) < .03) { m.entry.rig.beginReading(pageSet(m.entry.book, m.entry.spec, this.anisotropy), POOL); this.syncPages(); }
    m?.entry.rig.pages?.warm();
    return this.busy;
  }

  private step(dt: number) {
    this.clock += dt;
    for (const m of this.motions.values()) {
      const rising = m.target > m.goal, holdingOpen = m === this.held && this.alpha > .06 && m.target < 1;
      const rate = holdingOpen ? 0 : rising ? (m.target <= HOVER ? 1.5 : .98 * (.38 + .62 * smooth(m.goal / .22))) : m.returnTarget ? (m.goal < .1 ? .36 : .86) : 1.3;
      m.goal += Math.min(rate * dt, Math.max(-rate * dt, m.target - m.goal));
      m.speed += (17 * 17 * (m.goal - m.pull) - 2 * .58 * 17 * m.speed) * dt; m.pull += m.speed * dt;
      m.returning += (m.returnTarget - m.returning) * (1 - Math.exp(-dt * 9));
      for (const n of m.neighbors) {
        const dragGoal = n.dragMax * smooth(m.out / .35);
        n.dragSpeed += (30 * 30 * (dragGoal - n.drag) - 60 * n.dragSpeed) * dt; n.drag += n.dragSpeed * dt;
        if (!n.leanMax) continue;
        if (m.returnTarget && m.out < .995) {
          // The returning book wedges its neighbor upright again.
          const limit = n.leanMax * smooth((m.out - .5) / .45);
          if (n.lean > limit) { n.lean = limit; n.leanSpeed = 0; }
        } else if (m.out > .97 && !m.returnTarget) {
          // An inverted pendulum: slow to start, quick at the end, one small knock.
          n.leanSpeed += (26 * (n.lean + .012) - 1.5 * n.leanSpeed) * dt; n.lean += n.leanSpeed * dt;
          if (n.lean > n.leanMax) { n.lean = n.leanMax; n.leanSpeed = n.leanSpeed > .25 ? -.22 * n.leanSpeed : 0; }
          if (n.lean < 0) { n.lean = 0; n.leanSpeed = 0; }
        }
      }
    }
    if (this.held) this.stepReading(dt);
    for (const [index, m] of this.motions) {
      if (m.target === 0 && m.goal === 0 && Math.abs(m.pull) < 4e-4 && Math.abs(m.speed) < .004 && m.neighbors.every(n => n.lean < 1e-4 && Math.abs(n.drag) < 2e-5)) {
        this.finish(m); this.motions.delete(index);
      }
    }
  }

  private stepReading(dt: number) {
    const m = this.held!, {rig, spec} = m.entry, arrived = m.pull > .93 && m.target === 1;
    // The cover: slow to start against the stiff hinge, then free.
    const want = this.alphaTarget > 0 && !arrived ? this.alphaGoal : this.alphaTarget;
    const rate = 2.5 * (.3 + .7 * smooth(this.alphaGoal / .55)) * (this.alphaTarget ? 1 : 1.25);
    this.alphaGoal += Math.min(rate * dt, Math.max(-rate * dt, want - this.alphaGoal));
    this.alphaSpeed += (13 * 13 * (this.alphaGoal - this.alpha) - 2 * .74 * 13 * this.alphaSpeed) * dt;
    this.alpha = Math.max(0, this.alpha + this.alphaSpeed * dt);
    if (this.alpha === 0 && this.alphaSpeed < 0) this.alphaSpeed *= -.12;

    const flat = Math.abs(this.alpha - OPEN) < .3;
    while (this.queue.length && this.queue[0].at <= this.clock && flat) {
      const {dest} = this.queue[0];
      if ((dest === 1 && this.turned + rig.leaves.filter(l => l.flying).length >= spec.sheets) || (dest === 0 && this.turned <= 0)) { this.queue.shift(); continue; }
      if (!this.launch(dest)) break;
      this.queue.shift();
    }
    const flying = rig.leaves.filter(leaf => leaf.flying);
    for (const leaf of flying) {
      if (leaf.held) {
        // In the fingers: the free edge follows the hand, the rest of the page follows it.
        leaf.tipSpeed += (55 * 55 * (this.dragGoal - leaf.tip) - 2 * 55 * leaf.tipSpeed) * dt;
        // A page is never a rigid flap: the part by the spine stays down longer, so it arcs.
        leaf.rootSpeed += (15 * 15 * (Math.pow(clamp01(leaf.tip), 1.7) - leaf.root) - 2 * .9 * 15 * leaf.rootSpeed) * dt;
      } else {
        // Let go: the page falls to its side, its free edge trailing in the air
        // and settling last on the cushion of air over the stack.
        const gap = Math.abs(leaf.dest - leaf.tip);
        // Its weight keeps pressing it down, so the last few degrees take a moment rather than forever.
        const weight = (leaf.dest ? 1 : -1) * 5;
        const fall = 7.6 * leaf.pace, follow = 12.5 * leaf.pace;
        leaf.rootSpeed += (fall * fall * (leaf.dest - leaf.root) - 2 * .96 * fall * leaf.rootSpeed + weight) * dt;
        leaf.tipSpeed += (follow * follow * (leaf.root - leaf.tip) - 2 * .52 * follow * leaf.tipSpeed - 1.1 * leaf.tipSpeed * Math.abs(leaf.tipSpeed) + weight * .8) * dt;
        leaf.tipSpeed *= Math.exp(-dt * 16 * smooth(1 - gap / .11));
      }
      leaf.root += leaf.rootSpeed * dt; leaf.tip += leaf.tipSpeed * dt;
      leaf.twist += (leaf.twistGoal - leaf.twist) * (1 - Math.exp(-dt * 7));
      for (const key of ['root', 'tip'] as const) {
        if (leaf[key] < 0) { leaf[key] = 0; leaf[`${key}Speed`] = Math.max(0, leaf[`${key}Speed`]); }
        if (leaf[key] > 1) { leaf[key] = 1; leaf[`${key}Speed`] = Math.min(0, leaf[`${key}Speed`]); }
      }
    }
    // Leaves cannot pass through each other: a later leaf stays under an earlier one.
    const gapBetween = .014;
    const forward = flying.filter(l => l.dest === 1).sort((a, b) => a.index - b.index), backward = flying.filter(l => l.dest === 0).sort((a, b) => b.index - a.index);
    for (let i = 1; i < forward.length; i++) for (const key of ['root', 'tip'] as const) {
      const limit = Math.max(0, forward[i - 1][key] - gapBetween);
      if (forward[i][key] > limit) { forward[i][key] = limit; forward[i][`${key}Speed`] = Math.min(forward[i][`${key}Speed`], forward[i - 1][`${key}Speed`]); }
    }
    for (let i = 1; i < backward.length; i++) for (const key of ['root', 'tip'] as const) {
      const limit = Math.min(1, backward[i - 1][key] + gapBetween);
      if (backward[i][key] < limit) { backward[i][key] = limit; backward[i][`${key}Speed`] = Math.max(backward[i][`${key}Speed`], backward[i - 1][`${key}Speed`]); }
    }
    let landed = false;
    for (const leaf of flying) {
      if (leaf.held || Math.abs(leaf.dest - leaf.root) > .002 || Math.abs(leaf.dest - leaf.tip) > .004) continue;
      leaf.flying = false; leaf.mesh.visible = false; landed = true;
      if (leaf.dest === 1) this.turned++;
    }
    if (landed) { this.syncPages(); if (this.turned === this.wantStop) this.wantStop = -1; this.onChange(); }
    // Closing the book lets every page fall back into the block.
    if (this.alphaTarget === 0 && this.alpha < .02 && this.turned > 0) { for (const leaf of rig.leaves) { leaf.flying = false; leaf.mesh.visible = false; } this.turned = 0; this.syncPages(); }
    if (this.alphaTarget === 0 && this.alpha < .004 && Math.abs(this.alphaSpeed) < .02 && m.target === 0 && rig.pages) rig.endReading();
  }

  private finish(m: Motion) {
    const {entry} = m;
    entry.rig.group.matrix.copy(entry.rest); entry.rig.group.matrixWorldNeedsUpdate = true; entry.rig.slot.value.copy(entry.slotRest);
    for (const n of m.neighbors) if (!this.motions.has(n.entry.index) || this.motions.get(n.entry.index) === m) { n.entry.rig.group.matrix.copy(n.entry.rest); n.entry.rig.group.matrixWorldNeedsUpdate = true; n.entry.rig.slot.value.copy(n.entry.slotRest); }
    if (m !== this.held) return;
    entry.rig.endReading(); entry.rig.pose(0, 1); this.posed = {alpha: -1, right: -1, left: false, top: false};
    this.held = null; this.focus = 0; this.alpha = this.alphaGoal = this.alphaSpeed = 0; this.turned = 0; this.onChange();
    if (this.pending >= 0) { const next = this.pending; this.pending = -1; this.take(next); }
  }

  // Where the book sits in the hand, closed or open, for the current window.
  private heldPose(m: Motion) {
    const {spec, rig} = m.entry, f = this.frame, open = smooth(this.alpha / 2.5), view = 2 * f.halfHeight / f.distance;
    const closedAt = Math.max(spec.height / (view * .68), rig.boardW / (view * f.aspect * .78));
    const openAt = Math.max(spec.height / (view * .78), (2 * spec.pageW + spec.blockT + .012) / (view * f.aspect * .9));
    const d = Math.min(f.distance - .17, mix(closedAt, openAt, open));
    heldTurn.copy(closedTurn).slerp(openTurn, open);
    // Closed, the cover is centered; open, the gutter is.
    scratch.set(-.1 * spec.blockT - rig.center.x, 0, -rig.center.z).multiplyScalar(open).applyQuaternion(heldTurn);
    heldPosition.set(f.across * d / f.distance, f.eyeY - f.lift * d / f.distance - .004 * (1 - open), f.distance - d).sub(scratch);
  }

  private path(m: Motion, returning: boolean, outPosition: THREE.Vector3, outTurn: THREE.Quaternion) {
    const p = m.pull, {placement} = m.entry;
    let tip = 0, y = 0, z = 0, carry = 0;
    if (!returning) {
      const tipping = smooth(p / .15), sliding = smooth((p - .13) / .32);
      carry = smooth((p - .42) / .58) + Math.max(0, p - 1) * 2.4;
      // The hand takes the book's weight as it leaves the shelf, so it rises a little on the way out.
      tip = m.tipMax * tipping * (1 - .72 * sliding) * (1 - clamp01(carry)); z = m.slide * sliding; y = .004 * sliding + .014 * smooth((p - .25) / .2);
    } else {
      // It arrives closed and square in front of its slot, waits a beat, then goes in.
      carry = smooth((p - .5) / .5) + Math.max(0, p - 1) * 2.4;
      z = .012 * clamp01(p / .1) + (m.slide - .012) * smooth((p - .1) / .32); y = .016 * smooth((p - .16) / .24);
    }
    // Tip about the foot of the spine, where the book's weight rests as its head comes out.
    tipTurn.setFromAxisAngle(X, tip);
    outPosition.copy(m.restPosition); outPosition.z -= placement.spineZ; outPosition.y -= placement.base;
    outPosition.applyQuaternion(tipTurn); outPosition.z += placement.spineZ + z; outPosition.y += placement.base + y;
    outTurn.copy(tipTurn).multiply(m.restTurn);
    if (carry > 0) {
      const lift = Math.sin(Math.PI * clamp01(carry));
      outPosition.lerp(heldPosition, carry); outPosition.z += .03 * lift; outPosition.y += .012 * lift;
      outTurn.slerp(heldTurn, carry);
    }
    lastCarry = clamp01(carry);
    return carry > 0 ? 1 : clamp01(z / m.slide);
  }

  private apply() {
    for (const m of this.motions.values()) {
      const {entry} = m, {rig} = entry;
      if (m === this.held || m.pull > .4) this.heldPose(m);
      const outA = this.path(m, false, position, turn), carryA = lastCarry, outB = m.returning > .001 ? this.path(m, true, positionB, turnB) : outA;
      if (m === this.held) this.focus = mix(carryA, lastCarry, m.returning);
      if (m.returning > .001) { position.lerp(positionB, m.returning); turn.slerp(turnB, m.returning); }
      m.out = mix(outA, outB, m.returning);
      rig.group.matrix.compose(position, turn, ONE); rig.group.matrixWorldNeedsUpdate = true;
      // The slot stops shading the book as it leaves, and its neighbors see daylight across the gap.
      const gone = smooth(m.out * 1.4);
      rig.slot.value.copy(entry.slotRest).setW(1 - gone);
      for (const n of m.neighbors) {
        const other = this.motions.get(n.entry.index);
        if (other && other !== m) continue;
        const e = n.entry, pivot = e.placement.x - n.side * e.spec.thickness / 2;
        matrix.copy(e.rest);
        if (n.lean) matrix.premultiply(shift.makeTranslation(-pivot, -e.placement.base, 0)).premultiply(tipMatrix.makeRotationZ(n.side * n.lean)).premultiply(shift.makeTranslation(pivot, e.placement.base, 0));
        matrix.premultiply(shift.makeTranslation(0, 0, n.drag));
        e.rig.group.matrix.copy(matrix); e.rig.group.matrixWorldNeedsUpdate = true;
        e.rig.slot.value.copy(e.slotRest);
        if (n.side < 0) e.rig.slot.value.y = mix(e.slotRest.y, Math.max(e.slotRest.y, n.across), gone); else e.rig.slot.value.x = mix(e.slotRest.x, Math.min(e.slotRest.x, n.across), gone);
      }
    }
    const m = this.held;
    if (!m) return;
    const {rig, spec} = m.entry, flying = rig.leaves.filter(leaf => leaf.flying);
    let over = this.turned; for (const leaf of flying) over += leaf.progress;
    const right = clamp01(1 - over / spec.sheets);
    // A stack is drawn only once a leaf has actually come to rest on it.
    const left = this.turned > 0, top = this.turned + flying.length < spec.sheets;
    if (Math.abs(this.alpha - this.posed.alpha) > 1e-5 || Math.abs(right - this.posed.right) > 1e-6 || left !== this.posed.left || top !== this.posed.top) { rig.pose(this.alpha, right, left, top); this.posed = {alpha: this.alpha, right, left, top}; }
    for (const leaf of flying) leaf.shape(rig.section, rig.stations);
  }
}
const tipMatrix = new THREE.Matrix4();
let lastCarry = 0;
