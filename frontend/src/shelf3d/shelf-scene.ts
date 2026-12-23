import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {bookSpec, type BookLike, type BookSpec} from './book-spec';
import {BookRig, type Kit} from './book-rig';
import {arrange, buildBay, restMatrix, BOARD, type Bay, type Placement} from './bookcase';
import {bayUniforms} from './occlusion';
import {Focus} from './focus';
import {Handling, type Frame, type Shelved, type Stage} from './handling';
import {bookCloth, bookPaper, pageEdges, walnut} from './pbr-textures';

// The whole reading room is one WebGL scene: case, every book and the book in
// hand share the same lights, shadows and camera.

export type ShelfOptions = {
  coverUrl: (book: BookLike) => string | null;
  manualClock?: boolean;       // advance() is called by the host instead of requestAnimationFrame
  pixelRatio?: number;
  depthOfField?: boolean;      // false on low tiers: the shelf stays sharp behind a held book
  onChange?: (state: {stage: Stage; index: number; spread: number}) => void;
};

export class ShelfScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(24, 1, .05, 30);
  readonly shelved: Shelved[] = [];
  readonly bay: Bay;
  readonly key: THREE.DirectionalLight;
  private kit: Kit;
  private disposables: {dispose: () => void}[] = [];
  private frame = 0; private dirty = true; private disposed = false;
  private observer: ResizeObserver;
  private width = 1; private height = 1;
  private wallShadow!: {uCaseCenter: {value: THREE.Vector2}; uCaseHalf: {value: THREE.Vector2}; uCaseDepth: {value: number}; uShadowSlope: {value: THREE.Vector2}};
  private view = {target: new THREE.Vector3(), distance: 1.5, lift: .2, span: 1};
  frames = 0;
  private warmLeaf!: {mesh: THREE.Mesh; dispose: () => void};
  readonly handling: Handling;
  private frameInfo: Frame = {eyeY: 0, lift: 0, distance: 1, halfHeight: 1, aspect: 1, innerWidth: 1, innerHeight: 1};
  private lens: Focus;
  private raycaster = new THREE.Raycaster(); private pointer = new THREE.Vector2(); private last = 0;
  private press: {x: number; y: number; dragging: boolean} | null = null;

  constructor(private host: HTMLElement, books: BookLike[], private options: ShelfOptions) {
    const renderer = this.renderer = new THREE.WebGLRenderer({antialias: true, alpha: false, powerPreference: 'high-performance'});
    renderer.setPixelRatio(options.pixelRatio ?? Math.min(devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.VSMShadowMap;
    host.append(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
    const environment = pmrem.fromScene(room, .03); room.dispose(); pmrem.dispose();
    this.scene.environment = environment.texture; this.scene.environmentIntensity = .42;
    this.scene.background = new THREE.Color('#8f897e');
    this.disposables.push(environment);

    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const wood = walnut(anisotropy), cloth = bookCloth(anisotropy), paper = bookPaper(anisotropy), edges = pageEdges(anisotropy);
    const bay = bayUniforms();
    this.kit = {anisotropy, bay, cloth, paper, edges, keyDirection: {value: new THREE.Vector3(0, 1, 0)}, keyRadiance: {value: new THREE.Color()}};
    for (const set of [wood, cloth, paper, edges]) for (const texture of Object.values(set)) this.disposables.push(texture);

    const specs = books.map(bookSpec), {placements, innerWidth} = arrange(specs);
    const innerHeight = Math.max(...specs.map(s => s.height)) + .045, depth = Math.max(...specs.map(s => s.depth)) + .05;
    this.bay = buildBay(innerWidth, innerHeight, depth, wood, bay);
    this.scene.add(this.bay.group); this.disposables.push(this.bay);

    // Painted wall behind the case. The case never moves, so its shadow on
    // the wall is worked out in the shader: a box swept along the light, with
    // a penumbra that widens with the distance to the edge that casts it.
    const wallMaterial = new THREE.MeshStandardMaterial({color: '#b9b2a4', roughness: .94});
    const half = new THREE.Vector2(innerWidth / 2 + BOARD, innerHeight / 2 + BOARD);
    this.wallShadow = {uCaseCenter: {value: new THREE.Vector2(0, innerHeight / 2)}, uCaseHalf: {value: half}, uCaseDepth: {value: depth + .006}, uShadowSlope: {value: new THREE.Vector2()}};
    wallMaterial.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, this.wallShadow);
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vWall;').replace('#include <project_vertex>', '#include <project_vertex>\nvWall = (modelMatrix * vec4(transformed, 1.0)).xy;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', /* glsl */`#include <common>
        varying vec2 vWall; uniform vec2 uCaseCenter; uniform vec2 uCaseHalf; uniform float uCaseDepth; uniform vec2 uShadowSlope;
        float boxShade(vec2 p, float blur) { vec2 d = smoothstep(-blur, blur, uCaseHalf - abs(p - uCaseCenter)); return d.x * d.y; }`)
        .replace('#include <lights_fragment_end>', /* glsl */`#include <lights_fragment_end>
        float swept = 0.0;
        for (int i = 0; i < 8; i++) { float h = uCaseDepth * (float(i) + .5) / 8.0; swept = max(swept, boxShade(vWall - uShadowSlope * h, .003 + h * .16)); }
        reflectedLight.directDiffuse *= 1.0 - .96 * swept;
        reflectedLight.indirectDiffuse *= 1.0 - .5 * boxShade(vWall, .07);`);
    };
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(6, 4), wallMaterial);
    wall.position.set(0, innerHeight / 2, -depth - .0062); this.scene.add(wall);
    this.disposables.push(wall.geometry, wall.material);

    books.forEach((book, i) => {
      const spec = specs[i], rig = new BookRig(book, spec, this.kit), rest = restMatrix(spec, placements[i]);
      rig.group.matrixAutoUpdate = false; rig.group.matrix.copy(rest); rig.group.matrixWorldNeedsUpdate = true;
      this.scene.add(rig.group);
      rig.group.userData.index = i;
      this.shelved.push({index: i, book, spec, rig, placement: placements[i], rest, slotRest: new THREE.Vector4()});
      const url = book.cover ? options.coverUrl(book) : null;
      if (url) rig.loadCover(url, () => this.invalidate());
    });
    this.updateSlots();

    const key = this.key = new THREE.DirectionalLight('#fff0dc', 3.3);
    key.position.set(-1.25, innerHeight / 2 + 1.45, 1.55); key.target.position.set(0, innerHeight / 2, -depth / 2);
    key.castShadow = true; key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, {left: -.7, right: .7, top: .6, bottom: -.6, near: .4, far: 4.5});
    key.shadow.bias = -.0003; key.shadow.normalBias = .0024; key.shadow.radius = 7; key.shadow.blurSamples = 16;
    this.scene.add(key, key.target);
    const toLight = key.position.clone().sub(key.target.position);
    this.wallShadow.uShadowSlope.value.set(-toLight.x / toLight.z, -toLight.y / toLight.z);
    this.kit.keyDirection.value.copy(toLight).normalize(); this.kit.keyRadiance.value.copy(key.color).multiplyScalar(key.intensity);

    // A standing viewer looks slightly down on the shelf. The lens is shifted
    // rather than tilted, so the uprights of the case stay parallel.
    this.view = {target: new THREE.Vector3(0, innerHeight / 2, 0), distance: 1.5, lift: .2, span: innerWidth + 2 * BOARD};

    Object.assign(this.frameInfo, {innerWidth, innerHeight});
    this.handling = new Handling(this.shelved, this.frameInfo, anisotropy);
    this.handling.onChange = () => { this.dirty = true; options.onChange?.(this.state); };
    this.lens = new Focus(renderer); this.disposables.push(this.lens);
    this.observer = new ResizeObserver(() => this.resize()); this.observer.observe(host); this.resize();
    this.listen();
    // Build the loose-leaf shader now, off the main thread where the browser allows, so the first page turn does not wait for it.
    this.warmLeaf = this.shelved[0].rig.makeLeaf(); this.disposables.push(this.warmLeaf);
    void renderer.compileAsync(this.warmLeaf.mesh, this.camera, this.scene).then(() => { this.dirty = true; });
    if (options.depthOfField !== false) void this.lens.prepare(this.scene, this.camera, this.warmLeaf.mesh);
    if (!options.manualClock) this.frame = requestAnimationFrame(this.loop);
  }

  // Free span around each shelved book, for the slot term of the occlusion.
  private updateSlots() {
    const half = this.bay.innerWidth / 2;
    this.shelved.forEach((entry, i) => {
      const left = this.shelved[i - 1], right = this.shelved[i + 1];
      const x0 = entry.placement.x - entry.spec.thickness / 2, x1 = entry.placement.x + entry.spec.thickness / 2;
      const freeLeft = left ? Math.max(left.placement.x + left.spec.thickness / 2, -half) : -half, freeRight = right ? Math.min(right.placement.x - right.spec.thickness / 2, half) : half;
      const zLeft = left ? left.placement.spineZ : -1, zRight = right ? right.placement.spineZ : -1;
      entry.rig.slot.value.set(Math.min(x0, freeLeft), Math.max(x1, freeRight), Math.max(zLeft, zRight), 1);
      entry.slotRest.copy(entry.rig.slot.value);
    });
  }

  invalidate() { this.dirty = true; }

  private resize() {
    const width = this.host.clientWidth, height = this.host.clientHeight;
    if (width < 1 || height < 1) return;
    this.width = width; this.height = height;
    this.renderer.setSize(width, height);
    this.frameCamera();
    this.dirty = true;
    if (this.options.manualClock) this.render();
  }

  // Fit the case to the canvas and apply the lens shift.
  private frameCamera() {
    const {camera, view} = this, aspect = this.width / this.height;
    const outerHeight = this.bay.innerHeight + 2 * BOARD;
    // Field of view that fits the case with a margin, whichever side binds.
    const halfHeight = Math.max(outerHeight * .62, view.span * .56 / aspect);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(halfHeight / view.distance));
    camera.aspect = aspect;
    camera.position.set(view.target.x, view.target.y + view.lift, view.target.z + view.distance);
    camera.rotation.set(0, 0, 0); camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    camera.projectionMatrix.elements[9] = -view.lift / halfHeight;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    Object.assign(this.frameInfo, {eyeY: camera.position.y, lift: view.lift, distance: view.distance, halfHeight, aspect});
  }

  private loop = (now: number) => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.loop);
    const elapsed = this.last ? Math.min(.1, (now - this.last) / 1000) : 0; this.last = now;
    if (document.hidden) return;
    const wasBusy = this.handling.busy;
    if (wasBusy) this.handling.advance(elapsed);
    if (this.dirty || wasBusy) this.render();
  };

  render() {
    this.dirty = false; this.frames++;
    const held = this.handling.held, soft = this.options.depthOfField === false ? 0 : this.handling.focus;
    if (held && soft > .003) this.lens.render(this.scene, this.camera, soft, this.camera.position.z - held.entry.rig.group.matrix.elements[14]);
    else this.renderer.render(this.scene, this.camera);
  }

  // Manual clock: step the simulation by exactly this long, then draw.
  advance(seconds: number) { this.handling.advance(seconds); this.render(); }

  get state() { return {stage: this.handling.stage, index: this.handling.activeIndex, spread: this.handling.spread}; }
  hover(index: number) { this.handling.hover(index); this.dirty = true; }
  take(index: number) { this.handling.take(index); this.dirty = true; }
  open() { this.handling.open(); this.dirty = true; }
  close() { this.handling.close(); this.dirty = true; }
  putBack() { this.handling.putBack(); this.dirty = true; }
  turn(direction: 1 | -1) { this.handling.turnBy(direction); this.dirty = true; }

  // ----- pointer -----
  private aim(event: PointerEvent) {
    const box = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set((event.clientX - box.left) / box.width * 2 - 1, 1 - (event.clientY - box.top) / box.height * 2);
    this.raycaster.setFromCamera(this.pointer, this.camera);
  }
  private pick() {
    const hit = this.raycaster.intersectObjects(this.shelved.map(entry => entry.rig.group), true)[0];
    for (let object: THREE.Object3D | null = hit?.object ?? null; object; object = object.parent) if (typeof object.userData.index === 'number') return object.userData.index as number;
    return -1;
  }
  // Where the pointer meets the open book: +1 at the right fore-edge, -1 at the left.
  private onPage() {
    const held = this.handling.held;
    if (!held) return null;
    const {rig, spec} = held.entry, ray = this.raycaster.ray.clone().applyMatrix4(new THREE.Matrix4().copy(rig.body.matrixWorld).invert());
    const gutter = rig.section.rightTop, t = (gutter.z[0] - ray.origin.z) / ray.direction.z;
    if (!(t > 0)) return null;
    const x = ray.origin.x + ray.direction.x * t, y = ray.origin.y + ray.direction.y * t;
    return {across: (x - gutter.x[0]) / spec.pageW, height: y / (spec.pageH / 2)};
  }
  private listen() {
    const canvas = this.renderer.domElement; canvas.style.touchAction = 'none';
    canvas.addEventListener('pointermove', event => {
      this.aim(event);
      if (this.press?.dragging) { const at = this.onPage(); if (at) this.handling.drag(at.across); this.dirty = true; return; }
      const index = this.pick();
      canvas.style.cursor = index >= 0 ? 'pointer' : '';
      if (this.handling.stage === 'shelf' && event.pointerType !== 'touch') this.hover(index);
    });
    canvas.addEventListener('pointerleave', () => { if (this.handling.stage === 'shelf') this.hover(-1); });
    canvas.addEventListener('pointerdown', event => {
      this.aim(event); this.press = {x: event.clientX, y: event.clientY, dragging: false};
      if (this.handling.stage !== 'open' || this.pick() !== this.handling.activeIndex) return;
      const at = this.onPage();
      if (at && Math.abs(at.across) > .2 && Math.abs(at.across) < 1.05 && this.handling.grab(at.across, at.height)) { this.press.dragging = true; canvas.setPointerCapture(event.pointerId); this.dirty = true; }
    });
    const release = (event: PointerEvent) => {
      const press = this.press; this.press = null;
      if (!press) return;
      this.aim(event);
      const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6;
      if (press.dragging) {
        if (moved) { this.handling.releaseDrag(); this.dirty = true; return; }
        // A plain click on a page turns it.
        const at = this.onPage(); this.handling.releaseDrag(at && at.across > 0 ? 1 : 0); this.dirty = true;
        const sheets = this.handling.held?.entry.spec.sheets ?? 0;
        if (at && at.across > 0 && this.handling.spread === 1 && sheets > 2) this.turn(1); else if (at && at.across < 0) this.turn(-1);
        return;
      }
      if (moved || event.type === 'pointercancel') return;
      const index = this.pick(), {stage, activeIndex} = this.handling;
      if (stage === 'shelf') { if (index >= 0) this.take(index); }
      else if (index === activeIndex) { if (stage === 'held') this.open(); }
      else if (index >= 0) this.take(index);
      else this.putBack();
    };
    canvas.addEventListener('pointerup', release); canvas.addEventListener('pointercancel', release);
  }

  dispose() {
    this.disposed = true; cancelAnimationFrame(this.frame); this.observer.disconnect();
    for (const entry of this.shelved) entry.rig.dispose();
    for (const item of this.disposables) item.dispose();
    this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove();
  }
}
