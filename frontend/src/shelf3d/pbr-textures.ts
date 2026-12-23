import * as THREE from 'three';

// Procedural PBR sets (color, normal, roughness) generated once at runtime.
// Nothing here is downloaded, so the materials add no image bytes to the site.

export type PbrSet = {map: THREE.Texture; normalMap: THREE.Texture; roughnessMap: THREE.Texture};

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (n: number) => { n = clamp01(n); return n * n * (3 - 2 * n); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function lattice(seed: number, size: number) {
  const values = new Float32Array(size * size);
  let state = seed >>> 0;
  for (let i = 0; i < values.length; i++) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    values[i] = state / 4294967296;
  }
  return values;
}

// Periodic value noise: sampling x,y in [0,1) with integer periods tiles exactly.
function tileNoise(seed: number) {
  const size = 512, values = lattice(seed, size);
  return (x: number, y: number, px: number, py: number) => {
    x *= px; y *= py;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const at = (ix: number, iy: number) => values[(((iy % py) + py) % py % size) * size + (((ix % px) + px) % px % size)];
    return mix(mix(at(x0, y0), at(x0 + 1, y0), sx), mix(at(x0, y0 + 1), at(x0 + 1, y0 + 1), sx), sy);
  };
}

function dataTexture(pixels: Uint8Array, width: number, height: number, srgb: boolean, anisotropy: number) {
  const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat);
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
}

// Tangent-space normals from a tiling height field. `strength` is the height
// range expressed in texels, so the same value reads alike at any resolution.
function normalsFromHeight(height: Float32Array, width: number, rows: number, strength: number) {
  const out = new Uint8Array(width * rows * 4);
  for (let y = 0; y < rows; y++) for (let x = 0; x < width; x++) {
    const l = height[y * width + (x + width - 1) % width], r = height[y * width + (x + 1) % width];
    const d = height[((y + rows - 1) % rows) * width + x], u = height[((y + 1) % rows) * width + x];
    let nx = (l - r) * strength, ny = (d - u) * strength, nz = 1;
    const inv = 1 / Math.hypot(nx, ny, nz); nx *= inv; ny *= inv; nz *= inv;
    const i = 4 * (y * width + x);
    out[i] = 127.5 + 127.5 * nx; out[i + 1] = 127.5 + 127.5 * ny; out[i + 2] = 127.5 + 127.5 * nz; out[i + 3] = 255;
  }
  return out;
}

function grayTexture(values: Float32Array, width: number, height: number, anisotropy: number) {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < values.length; i++) { const v = 255 * clamp01(values[i]); out[4 * i] = v; out[4 * i + 1] = v; out[4 * i + 2] = v; out[4 * i + 3] = 255; }
  return dataTexture(out, width, height, false, anisotropy);
}

// Oiled black walnut, long grain along U. One tile covers `walnutTile` meters.
export const walnutTile = {u: .72, v: .3};
export function walnut(anisotropy = 8): PbrSet {
  const width = 1024, height = 1024;
  const slow = tileNoise(11), fine = tileNoise(23), pore = tileNoise(37), tone = tileNoise(53);
  const color = new Uint8Array(width * height * 4), heightField = new Float32Array(width * height), rough = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = x / width, v = y / height;
    // Growth rings: lines along the board that wander and now and then arch.
    const wander = slow(u, v, 2, 2) * 2.6 + slow(u, v, 5, 4) * .7 + fine(u, v, 14, 9) * .12;
    const rings = v * 22 + wander * 3.1;
    const phase = rings - Math.floor(rings);
    const latewood = smooth((phase - .6) / .34) * (1 - smooth((phase - .95) / .05));
    // Fibers: noise stretched hard along the grain, and broad color streaks.
    const fiber = fine(u, v, 16, 300) * .55 + fine(u, v, 48, 512) * .45;
    const streak = slow(u, v, 3, 40) * .6 + slow(u, v, 2, 11) * .4;
    // Open pores: hair-thin dashes a few millimeters long, denser in earlywood.
    const pores = smooth((pore(u, v, 96, 1024) * .62 + pore(u, v, 150, 1024) * .38 - (.735 + .06 * latewood)) / .05);
    const hue = tone(u, v, 2, 3);
    const shade = clamp01(.42 + .3 * latewood + .16 * (fiber - .5) + .34 * (streak - .5));
    // Chocolate heartwood with a gray-violet cast in places.
    let r = mix(.44, .2, shade) + .03 * (hue - .5), g = mix(.3, .125, shade) + .004 * (hue - .5), b = mix(.205, .082, shade) - .016 * (hue - .5);
    const dark = 1 - .17 * pores; r *= dark; g *= dark; b *= dark;
    const i = 4 * (y * width + x);
    color[i] = 255 * clamp01(r); color[i + 1] = 255 * clamp01(g); color[i + 2] = 255 * clamp01(b); color[i + 3] = 255;
    heightField[y * width + x] = -pores * .34 + (fiber - .5) * .2 - latewood * .05;
    rough[y * width + x] = .5 + .16 * pores + .1 * (fiber - .5) - .08 * latewood;
  }
  return {
    map: dataTexture(color, width, height, true, anisotropy),
    normalMap: dataTexture(normalsFromHeight(heightField, width, height, 1.5), width, height, false, anisotropy),
    roughnessMap: grayTexture(rough, width, height, anisotropy),
  };
}

// Plain-weave book cloth. One tile is `clothTile` meters of fabric.
export const clothTile = 0.012;
export function bookCloth(anisotropy = 8) {
  const size = 256, threads = 16, jitter = tileNoise(71), slub = tileNoise(83);
  const heightField = new Float32Array(size * size), rough = new Float32Array(size * size), shade = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size * threads, v = y / size * threads;
    const cu = Math.floor(u), cv = Math.floor(v), fu = u - cu, fv = v - cv;
    const over = (cu + cv) % 2 === 0;
    // Each crossing is a rounded thread segment; warp runs over weft alternately.
    const across = over ? fv : fu, along = over ? fu : fv;
    const crown = Math.sin(Math.PI * across), arch = Math.sin(Math.PI * along);
    const thick = .82 + .36 * slub(x / size, y / size, over ? 3 : threads, over ? threads : 3);
    const h = Math.pow(crown, .7) * (.55 + .45 * arch) * thick + .05 * jitter(x / size, y / size, 64, 64);
    heightField[y * size + x] = h;
    rough[y * size + x] = .93 - .16 * h;
    const tone = 205 + 50 * h;
    const i = 4 * (y * size + x); shade[i] = tone; shade[i + 1] = tone; shade[i + 2] = tone; shade[i + 3] = 255;
  }
  return {
    // Multiplied with the binding color: darker in the gaps between threads.
    map: dataTexture(shade, size, size, true, anisotropy),
    normalMap: dataTexture(normalsFromHeight(heightField, size, size, 3.2), size, size, false, anisotropy),
    roughnessMap: grayTexture(rough, size, size, anisotropy),
  };
}

// Uncoated book paper: soft fiber clouds and a faint tooth.
export const paperTile = 0.06;
export function bookPaper(anisotropy = 8) {
  const size = 512, cloud = tileNoise(97), fiber = tileNoise(101);
  const heightField = new Float32Array(size * size), rough = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const h = cloud(u, v, 12, 12) * .45 + fiber(u, v, 90, 60) * .3 + fiber(u, v, 200, 256) * .25;
    heightField[y * size + x] = h; rough[y * size + x] = .86 + .1 * (h - .5);
  }
  return {
    normalMap: dataTexture(normalsFromHeight(heightField, size, size, 1.1), size, size, false, anisotropy),
    roughnessMap: grayTexture(rough, size, size, anisotropy),
  };
}

// The cut edges of a text block: hundreds of sheet edges, slightly uneven.
// Lines run along U; V counts sheets. `leaves` sheets per tile.
export function pageEdges(anisotropy = 8) {
  const width = 256, height = 512, leaves = 128;
  const wobble = tileNoise(113), tint = tileNoise(127);
  let state = 4099;
  const sheet = Array.from({length: leaves}, () => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return state / 4294967296; });
  const color = new Uint8Array(width * height * 4), heightField = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = x / width, v = y / height;
    const line = v * leaves + (wobble(u, v, 3, 16) - .5) * .5;
    const index = ((Math.floor(line) % leaves) + leaves) % leaves, frac = line - Math.floor(line);
    // A sheet edge is a tiny rounded ridge; the gap between sheets is darker.
    const ridge = Math.sin(Math.PI * frac);
    const stepOut = (sheet[index] - .5) * .55;
    const shadow = Math.pow(1 - ridge, 3);
    const tone = .93 + .05 * (sheet[index] - .5) - .3 * shadow + .03 * (tint(u, v, 4, 6) - .5);
    const i = 4 * (y * width + x);
    color[i] = 255 * clamp01(tone * .985); color[i + 1] = 255 * clamp01(tone * .955); color[i + 2] = 255 * clamp01(tone * .87); color[i + 3] = 255;
    heightField[y * width + x] = ridge * .5 + stepOut;
  }
  return {
    map: dataTexture(color, width, height, true, anisotropy),
    normalMap: dataTexture(normalsFromHeight(heightField, width, height, 1.6), width, height, false, anisotropy),
  };
}
