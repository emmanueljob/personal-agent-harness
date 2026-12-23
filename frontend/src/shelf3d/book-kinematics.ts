import type {BookSpec} from './book-spec';

// Cross-section of a case-bound book, solved in the plane across the spine.
// x runs from the spine to the fore-edge, z from the back board to the front.
// The origin is the back joint, on the inner face of the back board, which
// never moves. Everything else follows from two numbers: how far the front
// board has swung open (`alpha`, 0..pi) and how much of the text block still
// lies on the back board (`right`, 0..1).
//
// Pages are inextensible. Each curve below is a list of tangent angles that is
// integrated into positions, so every page keeps its length however it bends.

export const PAGE_SEGMENTS = 30;
export const SPINE_SEGMENTS = 20;
const ARC_SEGMENTS = 14, GROOVE_SEGMENTS = 6;

export type PageCurve = {x: Float32Array; z: Float32Array; theta: Float32Array};
export type Section = {
  alpha: number; right: number;
  swing: number; arch: number;                    // how far the sewn edge has swung over with the pages, and how much it arches
  spineX: Float32Array; spineZ: Float32Array;     // sewn edge of the text block
  frontJoint: [number, number];                   // inner face of the front board at its hinge
  frontEdge: [number, number];                    // where the front board itself begins
  rightTop: PageCurve; leftTop: PageCurve;        // uppermost page of each stack
  profile: Float32Array; profileNormal: Float32Array; profileLength: Float32Array; profileCount: number;
  spineRange: [number, number];                   // arc-length span of the spine panel within the profile
};

const smooth = (n: number) => { n = Math.min(1, Math.max(0, n)); return n * n * (3 - 2 * n); };

// Sample positions along a page, denser near the spine where it bends most.
export function pageStations(width: number) {
  const u = new Float32Array(PAGE_SEGMENTS + 1);
  for (let k = 0; k <= PAGE_SEGMENTS; k++) u[k] = width * Math.pow(k / PAGE_SEGMENTS, 1.75);
  return u;
}
export const newCurve = (): PageCurve => ({x: new Float32Array(PAGE_SEGMENTS + 1), z: new Float32Array(PAGE_SEGMENTS + 1), theta: new Float32Array(PAGE_SEGMENTS + 1)});

// Height of a sewn station above the back board when the book is shut.
export function closedHeight(spec: BookSpec, s: number) {
  const r = spec.round, t = spec.blockT;
  return r > 1e-4 ? t / (2 * r) * (Math.sin(r * (2 * s / t - 1)) + Math.sin(r)) : s;
}

function sineIntegral(x: number) { const x2 = x * x; return x * (1 - x2 / 18 * (1 - x2 * 3 / 100 * (1 - x2 * 5 / 294))); }

// Integrate tangent angles into positions (midpoint rule).
export function integrate(curve: PageCurve, stations: Float32Array, x0: number, z0: number) {
  curve.x[0] = x0; curve.z[0] = z0;
  for (let k = 0; k < PAGE_SEGMENTS; k++) {
    const mid = .5 * (curve.theta[k] + curve.theta[k + 1]), du = stations[k + 1] - stations[k];
    curve.x[k + 1] = curve.x[k] + Math.cos(mid) * du; curve.z[k + 1] = curve.z[k] + Math.sin(mid) * du;
  }
}

// The top page of a stack leaves the spine square to the sewing and relaxes
// onto the stack. Solve the one free parameter so that its far end rests at
// the stack's true thickness above the board.
function solveTop(curve: PageCurve, stations: Float32Array, x0: number, z0: number, theta0: number, thetaEnd: number, px: number, pz: number, nx: number, nz: number, target: number) {
  const width = stations[PAGE_SEGMENTS], delta = theta0 - thetaEnd;
  const rise = target - ((x0 - px) * nx + (z0 - pz) * nz);
  const natural = sineIntegral(Math.min(Math.abs(delta), 3.1));
  // Paper is stiff: it cannot fold tighter than about a centimeter, so near the
  // gutter the top page lifts off the stack in a broad curve instead of a crease.
  const lambda = Math.abs(delta) > .04 ? Math.min(.22 * width, Math.max(.065 * width, rise / Math.max(natural, .02))) : .1 * width;
  const evaluate = (c: number) => {
    for (let k = 0; k <= PAGE_SEGMENTS; k++) { const e = stations[k] / lambda, decay = Math.exp(-e); curve.theta[k] = thetaEnd + delta * decay + c * e * decay; }
    integrate(curve, stations, x0, z0);
    return (curve.x[PAGE_SEGMENTS] - px) * nx + (curve.z[PAGE_SEGMENTS] - pz) * nz - target;
  };
  let c0 = 0, f0 = evaluate(c0);
  if (Math.abs(f0) < 1e-5) return;
  let c1 = f0 > 0 ? -.3 : .3; if (thetaEnd > 1e-6 && delta < 0) c1 = -c1;
  let f1 = evaluate(c1);
  for (let i = 0; i < 10 && Math.abs(f1) > 1e-5 && Math.abs(f1 - f0) > 1e-9; i++) {
    const c2 = Math.min(4, Math.max(-4, c1 - f1 * (c1 - c0) / (f1 - f0)));
    c0 = c1; f0 = f1; c1 = c2; f1 = evaluate(c1);
  }
}

export function newSection(): Section {
  const count = 2 + 2 * (GROOVE_SEGMENTS + 1) + ARC_SEGMENTS - 1;
  return {
    alpha: 0, right: 1, swing: 0, arch: 0, spineX: new Float32Array(SPINE_SEGMENTS + 1), spineZ: new Float32Array(SPINE_SEGMENTS + 1),
    frontJoint: [0, 0], frontEdge: [0, 0], rightTop: newCurve(), leftTop: newCurve(),
    profile: new Float32Array(count * 2), profileNormal: new Float32Array(count * 2), profileLength: new Float32Array(count), profileCount: count, spineRange: [0, 1],
  };
}

// Station s (0..blockT) along the sewn edge → position and the direction its page leaves in.
export function spineAt(section: Section, spec: BookSpec, s: number) {
  const f = Math.min(1, Math.max(0, s / spec.blockT)) * SPINE_SEGMENTS, i = Math.min(SPINE_SEGMENTS - 1, Math.floor(f)), t = f - i;
  return {
    x: section.spineX[i] + (section.spineX[i + 1] - section.spineX[i]) * t,
    z: section.spineZ[i] + (section.spineZ[i + 1] - section.spineZ[i]) * t,
    theta: section.swing + (2 * s / spec.blockT - 1) * section.arch,
  };
}

export function solveSection(section: Section, spec: BookSpec, stations: Float32Array, alpha: number, right: number) {
  const {blockT: T, boardT: b, joint} = spec;
  section.alpha = alpha; section.right = right;
  // Sewn edge: a circular arc of fixed length. It stays square to whichever
  // board the pages lie on, so it swings over as they are turned, and it only
  // arches up towards the reader when the book is open somewhere in its middle.
  // Lifting the cover alone leaves the block, and a rounded back, as they were.
  const middle = Math.pow(4 * right * (1 - right), .6), swing = alpha * (1 - right);
  const arch = spec.flex * alpha / 2 * middle, round = spec.round * (1 - smooth(alpha / 1.1) * middle), psi = Math.PI / 2 + swing;
  section.swing = swing; section.arch = arch;
  section.spineX[0] = 0; section.spineZ[0] = 0;
  for (let i = 0; i < SPINE_SEGMENTS; i++) {
    const tau = psi + (2 * (i + .5) / SPINE_SEGMENTS - 1) * (arch - round), ds = T / SPINE_SEGMENTS;
    section.spineX[i + 1] = section.spineX[i] + Math.cos(tau) * ds; section.spineZ[i + 1] = section.spineZ[i] + Math.sin(tau) * ds;
  }
  const ax = section.spineX[SPINE_SEGMENTS], az = section.spineZ[SPINE_SEGMENTS];
  const dx = Math.cos(alpha), dz = Math.sin(alpha), nx = Math.sin(alpha), nz = -Math.cos(alpha);  // front board direction, inner normal
  section.frontJoint = [ax, az];
  section.frontEdge = [ax + joint * dx, az + joint * dz];

  const sg = right * T, gutter = spineAt(section, spec, sg);
  solveTop(section.rightTop, stations, gutter.x, gutter.z, gutter.theta, 0, 0, 0, 0, 1, closedHeight(spec, sg));
  solveTop(section.leftTop, stations, gutter.x, gutter.z, gutter.theta, alpha, ax, az, nx, nz, closedHeight(spec, T) - closedHeight(spec, sg));

  // Outside of the case: back board edge, hinge, spine panel, hinge, front board edge.
  const p = section.profile; let n = 0;
  const push = (x: number, z: number) => { p[2 * n] = x; p[2 * n + 1] = z; n++; };
  const gap = .0009 + spec.clothT, hinge = joint + gap, eta = .3 * alpha;
  const dip = (spec.kind === 'jacket' ? .12 : .78) * b;
  const bbx = joint, bbz = -b;
  const ebx = bbx + hinge * Math.cos(Math.PI + eta), ebz = bbz + hinge * Math.sin(Math.PI + eta);
  const bfx = section.frontEdge[0] - b * nx, bfz = section.frontEdge[1] - b * nz;
  const efx = bfx + hinge * Math.cos(alpha + Math.PI - eta), efz = bfz + hinge * Math.sin(alpha + Math.PI - eta);
  const groove = (x0: number, z0: number, x1: number, z1: number) => {
    const lx = x1 - x0, lz = z1 - z0, len = Math.hypot(lx, lz) || 1, ix = lz / len, iz = -lx / len;   // towards the pages
    for (let k = 0; k <= GROOVE_SEGMENTS; k++) { const t = k / GROOVE_SEGMENTS, d = dip * Math.pow(Math.sin(Math.PI * t), 1.6); push(x0 + lx * t + ix * d, z0 + lz * t + iz * d); }
  };
  push(bbx + .0025, bbz - .00012);
  groove(bbx, bbz, ebx, ebz);
  const spineStart = n - 1;
  // Spine panel: fixed-length arc between the hinge ends, bowing outwards.
  const chord = Math.hypot(efx - ebx, efz - ebz), closedChord = closedHeight(spec, T) + 2 * b;
  const length = closedChord * (spec.round > 1e-4 ? spec.round / Math.sin(spec.round) : 1);
  let phi = 0;
  if (chord < length * .9999) { let lo = 0, hi = Math.PI; for (let i = 0; i < 24; i++) { phi = .5 * (lo + hi); if (Math.sin(phi) / phi > chord / length) lo = phi; else hi = phi; } }
  const chordAngle = Math.atan2(efz - ebz, efx - ebx), step = (phi > 1e-4 ? length : chord) / ARC_SEGMENTS;
  let cx = ebx, cz = ebz;
  for (let k = 0; k < ARC_SEGMENTS - 1; k++) {
    const tangent = chordAngle + phi * (1 - 2 * (k + .5) / ARC_SEGMENTS);
    cx += Math.cos(tangent) * step; cz += Math.sin(tangent) * step; push(cx, cz);
  }
  const spineEnd = n;
  groove(efx, efz, bfx, bfz);
  push(bfx + .0025 * dx - .00012 * nx, bfz + .0025 * dz - .00012 * nz);
  // Outward normals (pages lie to the right of the direction of travel) and running length.
  const normal = section.profileNormal, run = section.profileLength;
  run[0] = 0;
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
    const tx = p[2 * i1] - p[2 * i0], tz = p[2 * i1 + 1] - p[2 * i0 + 1], len = Math.hypot(tx, tz) || 1;
    normal[2 * i] = -tz / len; normal[2 * i + 1] = tx / len;
    if (i) run[i] = run[i - 1] + Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1]);
  }
  section.spineRange = [run[spineStart], run[spineEnd]];
  return section;
}
