import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {bookSpec, type BookLike, type BookSpec} from './book-spec';
import {BookRig, type Kit} from './book-rig';
import {buildBay, fillShelves, restMatrix, BOARD, type Bay} from './bookcase';
import {bayUniforms} from './occlusion';
import {Focus} from './focus';
import {Handling, type Frame, type Shelved, type Stage} from './handling';
import {bookCloth, bookPaper, pageEdges, walnut, type PbrSet} from './pbr-textures';

// The whole reading room is one WebGL scene: case, every book and the book in
// hand share the same lights, shadows and camera.
//
// The case is as tall as the catalog needs and scrolls with the page. The
// canvas covers only the part of it near the viewport and is moved, natively
// scrolled, inside the host; the eye follows the visible part, the way a reader
// stands in front of the shelves they are looking at. Books are built for the
// shelves near the viewport and released when those shelves are far away.
// While a book is out, the canvas covers the whole window instead (inside
// `overlay`, normally a modal dialog) so the book can come forward over the page.

export type ShelfState = {stage: Stage; index: number; spread: number; busy: boolean};
export type BookRect = {index: number; id: string; left: number; top: number; width: number; height: number};
export type ShelfLayout = {height: number; rects: BookRect[]};
export type ShelfOptions = {
  coverUrl: (book: BookLike) => string | null;
  manualClock?: boolean;       // advance() is called by the host instead of requestAnimationFrame
  pixelRatio?: number;
  quality?: 'high' | 'low';    // low (phones): fewer pixels, a smaller shadow map, and the shelf stays sharp behind a held book
  reducedMotion?: boolean;     // books change place at once instead of travelling
  pickOnShelf?: boolean;       // hover and click books through the canvas itself (the lab); the site lays real buttons over them
  overlay?: () => HTMLElement | null;
  onChange?: (state: ShelfState) => void;
  onLayout?: (layout: ShelfLayout) => void;
  onFull?: (full: boolean) => void;   // the canvas moved into the overlay (true) or back into the page (false)
  onLost?: () => void;
};

const INNER_HEIGHT = .296, DEPTH = .245, MAX_WIDTH = 1.15, OVERSCAN = 180, LOOK_DOWN = .1;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

export class ShelfScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(24, 1, .05, 30);
  handling!: Handling;
  frames = 0;
  private shelved: Shelved[] = [];
  private rows: number[][] = [];
  private rigs = new Map<string, BookRig>();
  private specs = new Map<string, BookSpec>();
  private bay: Bay | null = null;
  private kit: Kit; private wood: PbrSet;
  private key: THREE.DirectionalLight; private toLight = new THREE.Vector3(-1.25, 1.45, 1.55);
  private wall: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private scrim: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private lens: Focus;
  private disposables: {dispose: () => void}[] = [];
  private frame = 0; private dirty = true; private placeDirty = true; private disposed = false; private last = 0;
  private observer: ResizeObserver;
  private width = 0; private stageHeight = 1; private scale = 1100; private margin = {side: 28, top: 30, bottom: 84};
  private window = {top: 0, height: 0}; private full = false; private size = {width: 0, height: 0};
  private shadowAt = 1e9; private shadowSpan = 0;
  private frameInfo: Frame = {eyeY: 0, lift: 0, across: 0, distance: 1.5, halfHeight: .4, aspect: 1, innerWidth: 1, innerHeight: INNER_HEIGHT};
  private pending: BookLike[] | null = null;
  private sharp: BookRig | null = null;
  private raycaster = new THREE.Raycaster(); private pointer = new THREE.Vector2();
  private press: {x: number; y: number; dragging: boolean} | null = null;
  private unbind: (() => void)[] = [];
  private low: boolean; private warmed = false;

  constructor(private host: HTMLElement, private books: BookLike[], private options: ShelfOptions) {
    this.low = options.quality === 'low';
    const renderer = this.renderer = new THREE.WebGLRenderer({antialias: true, alpha: true, powerPreference: 'high-performance'});
    renderer.setPixelRatio(options.pixelRatio ?? Math.min(devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.VSMShadowMap;
    renderer.setClearColor(0x000000, 0);
    const canvas = renderer.domElement;
    Object.assign(canvas.style, {position: 'absolute', left: '0', top: '0', pointerEvents: options.pickOnShelf ? 'auto' : 'none', display: 'block', touchAction: options.pickOnShelf ? 'none' : ''});
    canvas.setAttribute('aria-hidden', 'true');
    canvas.addEventListener('webglcontextlost', this.lost);
    host.append(canvas);

    const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
    const environment = pmrem.fromScene(room, .03); room.dispose(); pmrem.dispose();
    this.scene.environment = environment.texture; this.scene.environmentIntensity = .42;
    this.disposables.push(environment);

    const anisotropy = Math.min(this.low ? 4 : 8, renderer.capabilities.getMaxAnisotropy());
    const wood = this.wood = walnut(anisotropy), cloth = bookCloth(anisotropy), paper = bookPaper(anisotropy), edges = pageEdges(anisotropy);
    this.kit = {anisotropy, bay: bayUniforms(), cloth, paper, edges, keyDirection: {value: new THREE.Vector3(0, 1, 0)}, keyRadiance: {value: new THREE.Color()}};
    for (const set of [wood, cloth, paper, edges]) for (const texture of Object.values(set)) this.disposables.push(texture);

    // The page is the wall. The case never moves, so the shadow it throws on
    // the wall is worked out in the shader (a box swept along the light, its
    // penumbra widening with the distance to the edge that casts it) and laid
    // over the page as darkness alone; the canvas is clear everywhere else.
    this.wall = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: {uCaseCenter: {value: new THREE.Vector2()}, uCaseHalf: {value: new THREE.Vector2()}, uCaseDepth: {value: DEPTH + .006}, uShadowSlope: {value: new THREE.Vector2()}, uEdge: {value: new THREE.Vector2(.02, .02)}},
      vertexShader: 'varying vec2 vWall; varying vec2 vUv; void main() { vUv = uv; vWall = (modelMatrix * vec4(position, 1.0)).xy; gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */`
        varying vec2 vWall; varying vec2 vUv; uniform vec2 uCaseCenter; uniform vec2 uCaseHalf; uniform float uCaseDepth; uniform vec2 uShadowSlope; uniform vec2 uEdge;
        float boxShade(vec2 p, float blur) { vec2 d = smoothstep(-blur, blur, uCaseHalf - abs(p - uCaseCenter)); return d.x * d.y; }
        void main() {
          float swept = 0.0;
          for (int i = 0; i < 8; i++) { float h = uCaseDepth * (float(i) + .5) / 8.0; swept = max(swept, boxShade(vWall - uShadowSlope * h, .003 + h * .16)); }
          // The shadow thins out towards the edge of the stage so it never ends on a line.
          vec2 inset = smoothstep(vec2(0.0), uEdge, min(vUv, 1.0 - vUv));
          gl_FragColor = vec4(0.0, 0.0, 0.0, (.44 * swept + .1 * boxShade(vWall, .07)) * inset.x * inset.y);
        }`,
    }));
    this.scene.add(this.wall); this.disposables.push(this.wall.geometry, this.wall.material);

    // While a book is in hand the case behind it falls back: a veil across the front of the case,
    // behind anything that has come forward of it.
    this.scrim = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({color: 0x070605, transparent: true, opacity: 0, depthWrite: false, toneMapped: false}));
    this.scrim.visible = false; this.scrim.renderOrder = 2;
    this.scene.add(this.scrim); this.disposables.push(this.scrim.geometry, this.scrim.material);

    const key = this.key = new THREE.DirectionalLight('#fff0dc', 3.3);
    key.castShadow = true;
    // Shadows are redrawn only when something moved or the light followed the reader to other shelves.
    key.shadow.autoUpdate = false;
    key.shadow.bias = -.0003; key.shadow.normalBias = .0024; key.shadow.radius = 7; key.shadow.blurSamples = this.low ? 8 : 16;
    this.scene.add(key, key.target);
    this.wall.material.uniforms.uShadowSlope.value.set(-this.toLight.x / this.toLight.z, -this.toLight.y / this.toLight.z);
    this.kit.keyDirection.value.copy(this.toLight).normalize(); this.kit.keyRadiance.value.copy(key.color).multiplyScalar(key.intensity);

    this.lens = new Focus(renderer); this.disposables.push(this.lens);
    this.layout();
    this.observer = new ResizeObserver(() => { if (this.host.clientWidth !== this.width) this.layout(); this.placeDirty = true; this.invalidate(); });
    this.observer.observe(host);
    const moved = () => { this.placeDirty = true; this.invalidate(); };
    addEventListener('scroll', moved, {passive: true, capture: true}); addEventListener('resize', moved);
    this.unbind.push(() => { removeEventListener('scroll', moved, {capture: true}); removeEventListener('resize', moved); });
    if (options.pickOnShelf) this.unbind.push(this.listen(canvas));
    this.invalidate();
  }

  // ----- layout: which book stands where, and how tall the stage is -----
  setBooks(books: BookLike[]) {
    if (this.handling.stage !== 'shelf' || this.handling.busy) { this.pending = books; return; }
    this.books = books; this.layout();
  }

  private layout() {
    const width = this.width = Math.max(1, this.host.clientWidth), phone = width < 560, books = this.books;
    this.scale = phone ? 990 : 1100; this.margin = phone ? {side: 8, top: 18, bottom: 52} : {side: 28, top: 30, bottom: 84};
    const {scale, margin} = this, innerWidth = Math.max(.12, Math.min(MAX_WIDTH, width / scale - 2 * margin.side / scale - 2 * BOARD)), pitch = INNER_HEIGHT + BOARD;
    const specs = books.map(book => { let spec = this.specs.get(book.id); if (!spec) this.specs.set(book.id, spec = bookSpec(book)); return spec; });
    const {placements, rows} = fillShelves(specs, innerWidth, pitch);
    const shelves = Math.max(1, rows.length);
    if (!this.bay || this.bay.shelves !== shelves || Math.abs(this.bay.innerWidth - innerWidth) > 1e-6) {
      if (this.bay) { this.scene.remove(this.bay.group); this.bay.dispose(); }
      this.bay = buildBay(innerWidth, INNER_HEIGHT, DEPTH, this.wood, this.kit.bay, shelves); this.scene.add(this.bay.group);
    }
    const bay = this.bay, stageHeight = this.stageHeight = Math.round(margin.top + margin.bottom + bay.outerHeight * scale);
    // The stage in world units: the wall plane that catches the case's shadow.
    this.wall.scale.set(width / scale, stageHeight / scale, 1);
    this.wall.position.set(0, this.worldY(stageHeight / 2), -DEPTH - .0062);
    const u = this.wall.material.uniforms;
    this.scrim.scale.set(innerWidth + 2 * BOARD, bay.outerHeight, 1); this.scrim.position.set(0, bay.middle, .0045);
    u.uCaseCenter.value.set(0, bay.middle); u.uCaseHalf.value.set(innerWidth / 2 + BOARD, bay.outerHeight / 2); u.uEdge.value.set(18 / width, 22 / stageHeight);

    // Books that stay keep the rig they have; the rest are released.
    const keep = new Set(books.map(book => book.id));
    this.sharp?.setSharp(false); this.sharp = null;
    for (const [id, rig] of this.rigs) if (!keep.has(id)) { this.scene.remove(rig.group); rig.dispose(); this.rigs.delete(id); }
    this.rows = rows;
    this.shelved = books.map((book, index) => {
      const spec = specs[index], placement = placements[index], rig = this.rigs.get(book.id) as BookRig, rest = restMatrix(spec, placement);
      if (rig) { rig.setSharp(false); rig.group.matrix.copy(rest); rig.group.matrixWorldNeedsUpdate = true; rig.group.userData.index = index; }
      return {index, book, spec, rig, placement, rest, slotRest: new THREE.Vector4(), slotTops: new THREE.Vector2(1e3, 1e3)};
    });
    rows.forEach((_, row) => this.updateSlots(row));
    Object.assign(this.frameInfo, {innerWidth, innerHeight: INNER_HEIGHT});
    this.handling = new Handling(this.shelved, this.frameInfo, this.kit.anisotropy);
    this.handling.pace = this.options.reducedMotion ? 40 : 1;
    this.handling.onChange = () => { this.dirty = true; this.options.onChange?.(this.state); this.invalidate(); };
    this.host.style.height = stageHeight + 'px';
    this.options.onLayout?.({height: stageHeight, rects: this.shelved.map(entry => this.rect(entry))});
    this.placeDirty = true; this.shadowAt = 1e9; this.dirty = true; this.invalidate();
  }

  private worldX(px: number) { return (px - this.width / 2) / this.scale; }
  private worldY(px: number) { return INNER_HEIGHT + BOARD + (this.margin.top - px) / this.scale; }

  // Where a shelved book is on the stage, in CSS pixels: the place for its button.
  private rect({index, spec, placement}: Shelved): BookRect {
    const reach = Math.abs(Math.sin(placement.lean)) * spec.height, x0 = placement.x - spec.thickness / 2 - (placement.lean < 0 ? reach : 0), x1 = placement.x + spec.thickness / 2 + (placement.lean > 0 ? reach : 0);
    const top = this.margin.top + (INNER_HEIGHT + BOARD - placement.base - spec.height) * this.scale;
    return {index, id: this.books[index].id, left: this.width / 2 + x0 * this.scale, top, width: (x1 - x0) * this.scale, height: spec.height * this.scale};
  }

  // Free span around each shelved book, for the slot term of the occlusion.
  private updateSlots(row: number) {
    const half = this.bay!.innerWidth / 2, indices = this.rows[row] ?? [];
    indices.forEach((index, i) => {
      const entry = this.shelved[index], left = i ? this.shelved[indices[i - 1]] : undefined, right = i < indices.length - 1 ? this.shelved[indices[i + 1]] : undefined;
      const x0 = entry.placement.x - entry.spec.thickness / 2, x1 = entry.placement.x + entry.spec.thickness / 2;
      const freeLeft = left ? Math.max(left.placement.x + left.spec.thickness / 2, -half) : -half, freeRight = right ? Math.min(right.placement.x - right.spec.thickness / 2, half) : half;
      entry.slotRest.set(Math.min(x0, freeLeft), Math.max(x1, freeRight), Math.max(left ? left.placement.spineZ : -1, right ? right.placement.spineZ : -1), 1);
      const top = (e?: Shelved) => e ? e.placement.base + e.spec.height * Math.cos(e.placement.lean) : -1e3;
      entry.slotTops.set(top(left), top(right));
      entry.rig?.slot.value.copy(entry.slotRest); entry.rig?.slot.tops.value.copy(entry.slotTops);
    });
  }

  // ----- books near the viewport exist; the rest do not -----
  private make(entry: Shelved) {
    const {book, spec} = entry, rig = new BookRig(book, spec, this.kit);
    rig.group.matrixAutoUpdate = false; rig.group.matrix.copy(entry.rest); rig.group.matrixWorldNeedsUpdate = true; rig.group.userData.index = entry.index;
    rig.slot.value.copy(entry.slotRest); rig.slot.tops.value.copy(entry.slotTops);
    this.scene.add(rig.group); this.rigs.set(book.id, rig); entry.rig = rig;
    const changed = () => { this.dirty = true; this.invalidate(); };
    const cover = book.cover ? this.options.coverUrl(book) : null;
    if (cover) rig.loadCover(cover, changed);
    if (book.spine?.url && book.spine.points?.length === 4) rig.loadSpine(book.spine.url, book.spine.points, changed);
  }
  private rowMiddle(row: number) { return this.margin.top + (row + .5) * this.bay!.pitch * this.scale; }
  // Build what is missing near the viewport, a few milliseconds at a time, and let go of what is far from it.
  // Returns true while there is more to build.
  private build(budget: number) {
    const {top, height} = this.window, middle = top + height / 2, half = this.bay!.pitch * this.scale / 2, near = height / 2 + 160, far = height * 1.5 + 900, start = performance.now();
    const order = this.rows.map((_, row) => row).sort((a, b) => Math.abs(this.rowMiddle(a) - middle) - Math.abs(this.rowMiddle(b) - middle));
    const idle = this.handling.stage === 'shelf' && !this.handling.busy, heldIndex = this.handling.held?.entry.index ?? -1;
    let waiting = false, changed = false;
    for (const row of order) {
      const distance = Math.max(0, Math.abs(this.rowMiddle(row) - middle) - half), shown = distance <= near;
      for (const index of this.rows[row]) {
        const entry = this.shelved[index];
        if (shown && !entry.rig) {
          if (performance.now() - start > budget) { waiting = true; break; }
          this.make(entry); changed = true;
        } else if (distance > far && idle && entry.rig) {
          if (entry.rig === this.sharp) this.sharp = null;
          this.scene.remove(entry.rig.group); entry.rig.dispose(); this.rigs.delete(entry.book.id); entry.rig = undefined as unknown as BookRig; changed = true;
        }
        // Shelves the canvas cannot show are not drawn at all.
        if (entry.rig && index !== heldIndex) entry.rig.group.visible = shown;
      }
    }
    if (changed) { this.dirty = true; this.shadowAt = 1e9; this.placeDirty = true; }
    return waiting;
  }
  // Shader programs for a turning leaf and for the offscreen focus pass are compiled once the first
  // shelves exist, so the first pull-out is as quick as the rest.
  private warm() {
    const rig = this.rigs.values().next().value;
    if (this.warmed || !rig) return;
    this.warmed = true;
    const leaf = rig.makeLeaf(); this.disposables.push(leaf);
    void this.renderer.compileAsync(leaf.mesh, this.camera, this.scene).then(() => { this.dirty = true; this.invalidate(); });
    if (!this.low) void this.lens.prepare(this.scene, this.camera, leaf.mesh);
  }
  // A book that is about to be taken (pointer down on it, keyboard focus) has its art redrawn at
  // full size ahead of the click.
  prime(index: number) {
    const rig = this.shelved[index]?.rig;
    if (!rig || rig === this.sharp || this.full || this.handling.stage !== 'shelf') return;
    this.sharp?.setSharp(false); rig.setSharp(true); this.sharp = rig; this.dirty = true; this.invalidate();
  }
  private ensure(index: number) {
    const entry = this.shelved[index];
    if (!entry) return false;
    for (const i of this.rows[entry.placement.row]) if (!this.shelved[i].rig) this.make(this.shelved[i]);
    return true;
  }

  // ----- canvas window and camera -----
  private place() {
    this.placeDirty = false;
    const canvas = this.renderer.domElement, box = this.host.getBoundingClientRect(), vw = innerWidth, vh = innerHeight, {scale, stageHeight, width} = this;
    // The part of the stage the reader can see.
    let seenTop = clamp(-box.top, 0, stageHeight), seenBottom = clamp(vh - box.top, 0, stageHeight);
    if (seenBottom - seenTop < 1) { seenTop = clamp(seenTop - 1, 0, stageHeight - 1); seenBottom = seenTop + 1; }
    let left = 0, top = this.window.top, w = width, h = Math.min(stageHeight, vh + 2 * OVERSCAN);
    if (this.full) { left = -box.left; top = -box.top; w = vw; h = vh; }
    else {
      // The canvas scrolls with the page and is only moved when the view nears its edge.
      const edge = Math.min(60, OVERSCAN / 2);
      if (h !== this.size.height || (seenTop < top + edge && top > 0) || (seenBottom > top + h - edge && top + h < stageHeight) || top + h > stageHeight) top = clamp(Math.round((seenTop + seenBottom - h) / 2), 0, stageHeight - h);
    }
    const parent = this.full ? this.options.overlay?.() ?? document.body : this.host;
    if (canvas.parentElement !== parent) parent.prepend(canvas);
    Object.assign(canvas.style, this.full ? {position: 'fixed', top: '0'} : {position: 'absolute', top: top + 'px'});
    this.resize(w, h);
    this.window = this.full ? {top: seenTop, height: seenBottom - seenTop} : {top, height: h};

    // The eye stands in front of the middle of what is visible and looks slightly down on it.
    // The lens is shifted, never tilted, so the uprights of the case stay parallel.
    // Far enough back that shelves near the edge of the view are not seen steeply from above or below.
    const distance = clamp(2.7 * vh / scale, 1.5, 2.8), near = this.camera.near;
    const eyeY = this.worldY((seenTop + seenBottom) / 2) + LOOK_DOWN;
    this.camera.position.set(0, eyeY, distance); this.camera.rotation.set(0, 0, 0); this.camera.updateMatrixWorld();
    const k = near / distance;
    this.camera.projectionMatrix.makePerspective(this.worldX(left) * k, this.worldX(left + w) * k, (this.worldY(top) - eyeY) * k, (this.worldY(top + h) - eyeY) * k, near, this.camera.far);
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    // A held book is presented in the middle of the window, wherever the stage is in it.
    // It keeps clear of the strip along the bottom where the controls are.
    const usable = vh - (vw < 560 ? 138 : 104);
    Object.assign(this.frameInfo, {eyeY, lift: eyeY - this.worldY(usable / 2 - box.top), across: this.worldX(vw / 2 - box.left), distance, halfHeight: usable / scale / 2, aspect: vw / usable});

    // The key light follows in steps, so its shadow map is redrawn now and then, not on every scroll.
    const at = Math.round(this.worldY((seenTop + seenBottom) / 2) / .12) * .12;
    if (at !== this.shadowAt || this.shadowSpan !== vh) {
      const key = this.key, halfHeight = Math.max(.6, vh / scale / 2 + .32), halfWidth = Math.max(.7, this.bay!.innerWidth / 2 + .2);
      key.target.position.set(0, at, -DEPTH / 2); key.position.copy(key.target.position).add(this.toLight); key.target.updateMatrixWorld();
      if (this.shadowSpan !== vh) {
        key.shadow.map?.dispose(); key.shadow.map = null;
        key.shadow.mapSize.setScalar(this.low ? 1024 : halfHeight > .95 && this.renderer.capabilities.maxTextureSize >= 4096 ? 4096 : 2048);
      }
      Object.assign(key.shadow.camera, {left: -halfWidth, right: halfWidth, top: halfHeight, bottom: -halfHeight, near: .4, far: 5.2}); key.shadow.camera.updateProjectionMatrix();
      this.shadowAt = at; this.shadowSpan = vh; key.shadow.needsUpdate = true;
    }
    this.dirty = true;
  }

  private resize(w: number, h: number) {
    if (w === this.size.width && h === this.size.height) return;
    // A tall window is drawn a little less finely, never more pixels than a laptop GPU fills at 60 a second.
    // Size and pixel ratio are set together: each change to a WebGL canvas's width or height reallocates
    // its drawing buffer, and setPixelRatio followed by setSize would do that four times.
    this.renderer.setDrawingBufferSize(w, h, Math.min(this.options.pixelRatio ?? Math.min(devicePixelRatio, 2), Math.sqrt((this.low ? 2.4e6 : 5.6e6) / (w * h))));
    Object.assign(this.renderer.domElement.style, {width: w + 'px', height: h + 'px'}); this.size = {width: w, height: h};
  }
  private setFull(full: boolean) { if (full !== this.full) { this.full = full; this.place(); this.options.onFull?.(full); } }
  setReducedMotion(reduced: boolean) { this.options.reducedMotion = reduced; this.handling.pace = reduced ? 40 : 1; if (reduced) this.handling.hover(-1); this.invalidate(); }

  // ----- frame loop: runs only while something is changing -----
  invalidate() { if (!this.frame && !this.disposed && !this.options.manualClock) this.frame = requestAnimationFrame(this.loop); }
  private loop = (now: number) => {
    this.frame = 0;
    if (this.disposed) return;
    const dt = Math.min(.05, this.last ? (now - this.last) / 1000 : 1 / 60), busy = this.handling.busy;
    if (busy || this.handling.held) this.handling.advance(dt);
    this.settle();
    if (this.placeDirty) this.place();
    const waiting = this.build(5);
    if (!waiting) this.warm();
    if (this.dirty || busy) this.render();
    const more = this.handling.busy || waiting || this.dirty || this.placeDirty;
    this.last = more ? now : 0;
    if (more) this.invalidate();
  };
  // Back on the shelf with nothing moving: the canvas returns to the page, the cover art goes back
  // to its shelf size, and a catalog change that was waiting is applied.
  private settle() {
    const {stage, busy, held} = this.handling;
    if (stage !== 'shelf' || busy || held) return;
    if (this.full) { if (this.sharp) { this.sharp.setSharp(false); this.sharp = null; this.dirty = true; } this.setFull(false); }
    if (this.pending) { const books = this.pending; this.pending = null; this.books = books; this.layout(); }
  }

  render() {
    if (this.placeDirty) this.place();
    if (this.options.manualClock) { while (this.build(50)) { /* everything at once */ } this.warm(); }
    if (this.placeDirty) this.place();
    this.dirty = false; this.frames++;
    const held = this.handling.held, soft = this.low ? 0 : this.handling.focus;
    if (this.handling.busy || held) this.key.shadow.needsUpdate = true;
    const veil = (this.low ? .52 : .3) * this.handling.focus;
    this.scrim.visible = veil > .004; this.scrim.material.opacity = veil;
    if (held && soft > .003) this.lens.render(this.scene, this.camera, soft, this.camera.position.z - held.entry.rig.group.matrix.elements[14]);
    else this.renderer.render(this.scene, this.camera);
  }

  // Manual clock: step the simulation by exactly this long, then draw (unless the caller is only passing time).
  advance(seconds: number, draw = true) { this.handling.advance(seconds); this.settle(); if (draw) this.render(); }

  get state(): ShelfState { return {stage: this.handling.stage, index: this.handling.activeIndex, spread: this.handling.spread, busy: this.handling.busy}; }
  get count() { return this.shelved.length; }
  hover(index: number) {
    if (this.options.reducedMotion || this.handling.stage !== 'shelf') return;
    if (index >= 0 && !this.shelved[index]?.rig) return;
    this.handling.hover(index); this.dirty = true; this.invalidate();
  }
  take(index: number) {
    if (!this.ensure(index)) return;
    const rig = this.shelved[index].rig;
    if (this.sharp && this.sharp !== rig) this.sharp.setSharp(false);
    rig.setSharp(true); this.sharp = rig; rig.group.visible = true;
    this.setFull(true);
    this.handling.take(index); this.dirty = true; this.invalidate();
  }
  open() { this.handling.open(); this.dirty = true; this.invalidate(); }
  close() { this.handling.close(); this.dirty = true; this.invalidate(); }
  putBack() { this.handling.putBack(); this.dirty = true; this.invalidate(); }
  turn(direction: 1 | -1) { this.handling.turnBy(direction); this.dirty = true; this.invalidate(); }

  // ----- pointer -----
  private aim(event: PointerEvent) {
    const box = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set((event.clientX - box.left) / box.width * 2 - 1, 1 - (event.clientY - box.top) / box.height * 2);
    this.raycaster.setFromCamera(this.pointer, this.camera);
  }
  private pick(all: boolean) {
    const held = this.handling.held, groups = all ? this.shelved.filter(entry => entry.rig?.group.visible).map(entry => entry.rig.group) : held ? [held.entry.rig.group] : [];
    const hit = this.raycaster.intersectObjects(groups, true)[0];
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
  // Take pointer input from `surface`: the canvas itself, or whatever lies over it while a book is out.
  // Controls inside the surface keep their own clicks.
  listen(surface: HTMLElement) {
    const shelf = !!this.options.pickOnShelf, mine = (event: Event) => !(event.target instanceof Element && event.target !== surface && event.target.closest('button, a, input, nav, section, [data-shelf-ui]'));
    const move = (event: PointerEvent) => {
      if (!mine(event) && !this.press?.dragging) return;
      this.aim(event);
      if (this.press?.dragging) { const at = this.onPage(); if (at) this.handling.drag(at.across); this.dirty = true; this.invalidate(); return; }
      const {stage, activeIndex} = this.handling, index = this.pick(shelf && stage === 'shelf');
      surface.style.cursor = index >= 0 && (stage !== 'open' || index !== activeIndex) ? 'pointer' : '';
      if (shelf && stage === 'shelf' && event.pointerType !== 'touch') this.hover(index);
    };
    const leave = () => { if (shelf && this.handling.stage === 'shelf') this.hover(-1); };
    const down = (event: PointerEvent) => {
      if (!mine(event)) return;
      this.aim(event); this.press = {x: event.clientX, y: event.clientY, dragging: false};
      if (shelf && this.handling.stage === 'shelf') this.prime(this.pick(true));
      if (this.handling.stage !== 'open' || this.pick(false) !== this.handling.activeIndex) return;
      const at = this.onPage();
      if (at && Math.abs(at.across) > .2 && Math.abs(at.across) < 1.05 && this.handling.grab(at.across, at.height)) { this.press.dragging = true; surface.setPointerCapture(event.pointerId); this.dirty = true; this.invalidate(); }
    };
    const release = (event: PointerEvent) => {
      const press = this.press; this.press = null;
      if (!press) return;
      this.aim(event);
      const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6;
      if (press.dragging) {
        if (moved) { this.handling.releaseDrag(); this.dirty = true; this.invalidate(); return; }
        // A plain click on a page turns it.
        const at = this.onPage(); this.handling.releaseDrag(at && at.across > 0 ? 1 : 0); this.dirty = true;
        const sheets = this.handling.held?.entry.spec.sheets ?? 0;
        if (at && at.across > 0 && this.handling.spread === 1 && sheets > 2) this.turn(1); else if (at && at.across < 0) this.turn(-1);
        this.invalidate(); return;
      }
      if (moved || event.type === 'pointercancel') return;
      const {stage, activeIndex} = this.handling, index = this.pick(shelf && stage === 'shelf');
      if (stage === 'shelf') { if (index >= 0) this.take(index); }
      else if (index === activeIndex) { if (stage === 'held') this.open(); }
      else this.putBack();
    };
    surface.addEventListener('pointermove', move); surface.addEventListener('pointerleave', leave); surface.addEventListener('pointerdown', down);
    surface.addEventListener('pointerup', release); surface.addEventListener('pointercancel', release);
    return () => {
      surface.removeEventListener('pointermove', move); surface.removeEventListener('pointerleave', leave); surface.removeEventListener('pointerdown', down);
      surface.removeEventListener('pointerup', release); surface.removeEventListener('pointercancel', release);
    };
  }

  private lost = (event: Event) => { event.preventDefault(); if (!this.disposed) this.options.onLost?.(); };

  // Everything the scene holds on the GPU is released, and the context with it.
  dispose() {
    this.disposed = true; cancelAnimationFrame(this.frame); this.observer.disconnect();
    for (const off of this.unbind) off();
    const canvas = this.renderer.domElement; canvas.removeEventListener('webglcontextlost', this.lost);
    for (const rig of this.rigs.values()) rig.dispose();
    this.rigs.clear(); this.bay?.dispose();
    for (const item of this.disposables) item.dispose();
    this.key.shadow.map?.dispose();
    this.renderer.dispose(); this.renderer.forceContextLoss(); canvas.remove();
    this.host.style.height = '';
  }
}
