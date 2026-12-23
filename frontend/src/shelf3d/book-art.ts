import {spineLabel} from '../book-labels';
import type {BookLike, BookSpec} from './book-spec';

// Artwork for the outside of a book: the two boards and the wrap that runs
// from one hinge across the spine to the other. Each surface is drawn twice,
// once as color and once as a roughness/metalness map, so stamped foil is a
// real metal next to matte cloth. Only the catalog title and author are set;
// nothing else about the book is invented.

export const PIXELS_PER_METER = 3400;
export type Layer = {color: HTMLCanvasElement; orm: HTMLCanvasElement};
type Ink = {color: string; rough: number; metal: number};
type Ctx = CanvasRenderingContext2D;

const serif = '"DM Serif Display", "Instrument Serif", Georgia, serif';
const text = '"Instrument Serif", Georgia, serif';
const sans = '"DM Sans Variable", "Manrope Variable", Helvetica, Arial, sans-serif';
const foils: Record<BookSpec['foil'], Ink> = {
  gold: {color: '#e6bd62', rough: .3, metal: 1},
  silver: {color: '#d4d6d6', rough: .28, metal: 1},
  cream: {color: '#eadfc2', rough: .62, metal: 0},
  black: {color: '#1b1917', rough: .55, metal: 0},
};

function layer(width: number, height: number): Layer & {c: Ctx; o: Ctx} {
  const make = () => { const canvas = document.createElement('canvas'); canvas.width = Math.max(4, Math.round(width)); canvas.height = Math.max(4, Math.round(height)); return canvas; };
  const color = make(), orm = make();
  return {color, orm, c: color.getContext('2d')!, o: orm.getContext('2d')!};
}
const ormStyle = (ink: Ink) => `rgb(0,${Math.round(ink.rough * 255)},${Math.round(ink.metal * 255)})`;
function paint(target: {c: Ctx; o: Ctx}, ink: Ink, draw: (ctx: Ctx) => void) {
  for (const [ctx, style] of [[target.c, ink.color], [target.o, ormStyle(ink)]] as const) { ctx.save(); ctx.fillStyle = style; ctx.strokeStyle = style; draw(ctx); ctx.restore(); }
}
function shade(hex: string, amount: number) {
  const n = parseInt(hex.slice(1), 16), f = (v: number) => Math.round(Math.min(255, Math.max(0, amount < 0 ? v * (1 + amount) : v + (255 - v) * amount)));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}
function wrapLines(ctx: Ctx, value: string, width: number, limit: number) {
  const words = value.split(/\s+/), lines: string[] = []; let line = '';
  for (const word of words) {
    const next = line ? line + ' ' + word : word;
    if (ctx.measureText(next).width > width && line) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > limit) { lines.length = limit; let last = lines[limit - 1]; while (last.length > 1 && ctx.measureText(last + '…').width > width) last = last.slice(0, -1); lines[limit - 1] = last.trimEnd() + '…'; }
  return lines;
}
function ellipsize(ctx: Ctx, value: string, width: number) {
  if (ctx.measureText(value).width <= width) return value;
  while (value.length > 1 && ctx.measureText(value + '…').width > width) value = value.slice(0, -1);
  return value.trimEnd() + '…';
}
const authorLine = (author: string) => author.split(/\s+and\s+|,|;/)[0].trim();
const surname = (author: string) => authorLine(author).split(/\s+/).at(-1) ?? '';

// The color a jacket's spine most plausibly carries on: the commonest color of
// the cover rather than its average, which turns two strong colors into mud.
function averageColor(image: CanvasImageSource) {
  const canvas = document.createElement('canvas'); canvas.width = 24; canvas.height = 36;
  const ctx = canvas.getContext('2d', {willReadFrequently: true})!;
  try {
    ctx.drawImage(image, 0, 0, 24, 36);
    const data = ctx.getImageData(0, 0, 24, 36).data, bins = new Map<number, [number, number, number, number]>();
    for (let i = 0; i < data.length; i += 4) {
      const key = (data[i] >> 5) << 6 | (data[i + 1] >> 5) << 3 | data[i + 2] >> 5, bin = bins.get(key) ?? [0, 0, 0, 0];
      bin[0] += data[i]; bin[1] += data[i + 1]; bin[2] += data[i + 2]; bin[3]++; bins.set(key, bin);
    }
    let best: [number, number, number, number] = [0, 0, 0, 0];
    for (const bin of bins.values()) if (bin[3] > best[3]) best = bin;
    return '#' + [best[0], best[1], best[2]].map(v => Math.round(v / best[3]).toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}
const luminance = (hex: string) => { const n = parseInt(hex.slice(1), 16); return (.2126 * (n >> 16) + .7152 * ((n >> 8) & 255) + .0722 * (n & 255)) / 255; };

type Picture = CanvasImageSource & {width: number; height: number};
export type BookArt = {
  front: Layer; back: Layer; wrap: Layer; base: string;
  setCover: (image: Picture) => void;
  // The photographed spine and its four corners in the photograph (top left, top right, bottom right, bottom left).
  setSpine: (image: Picture, corners: [number, number][]) => void;
  // Board faces are drawn small while the book is shelved, where only a sliver of them shows, and in full once it is handled.
  setSharp: (sharp: boolean) => void;
};

// Draw the part of a photograph bounded by `corners` into a rectangle, undoing its perspective.
// Canvas has no projective transform, so the rectangle is cut into small triangles that are each mapped affinely.
function drawQuad(ctx: Ctx, image: Picture, corners: [number, number][], x: number, y: number, w: number, h: number) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = corners;
  const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3, det = dx1 * dy2 - dx2 * dy1;
  const g = det ? (sx * dy2 - dx2 * sy) / det : 0, k = det ? (dx1 * sy - sx * dy1) / det : 0;
  const a = x1 - x0 + g * x1, b = x3 - x0 + k * x3, d = y1 - y0 + g * y1, e = y3 - y0 + k * y3;
  const source = (u: number, v: number): [number, number] => { const q = g * u + k * v + 1; return [(a * u + b * v + x0) / q, (d * u + e * v + y0) / q]; };
  const columns = 4, rows = Math.max(8, Math.round(columns * h / Math.max(1, w) * .5));
  const triangle = (p: [number, number][], s: [number, number][]) => {
    const den = (s[0][0] - s[2][0]) * (s[1][1] - s[2][1]) - (s[1][0] - s[2][0]) * (s[0][1] - s[2][1]);
    if (Math.abs(den) < 1e-9) return;
    const m = (i: 0 | 1) => {
      const A = ((p[0][i] - p[2][i]) * (s[1][1] - s[2][1]) - (p[1][i] - p[2][i]) * (s[0][1] - s[2][1])) / den;
      const C = ((p[1][i] - p[2][i]) * (s[0][0] - s[2][0]) - (p[0][i] - p[2][i]) * (s[1][0] - s[2][0])) / den;
      return [A, C, p[2][i] - A * s[2][0] - C * s[2][1]];
    };
    const [ax, cx, ex] = m(0), [ay, cy, ey] = m(1);
    // Grow the clip a little about its middle so neighboring triangles leave no hairline.
    const mx = (p[0][0] + p[1][0] + p[2][0]) / 3, my = (p[0][1] + p[1][1] + p[2][1]) / 3;
    ctx.save(); ctx.beginPath();
    p.forEach(([px, py], i) => { const gx = px + Math.sign(px - mx) * .7, gy = py + Math.sign(py - my) * .7; if (i) ctx.lineTo(gx, gy); else ctx.moveTo(gx, gy); });
    ctx.closePath(); ctx.clip(); ctx.transform(ax, ay, cx, cy, ex, ey); ctx.drawImage(image, 0, 0); ctx.restore();
  };
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
    const u0 = c / columns, u1 = (c + 1) / columns, v0 = r / rows, v1 = (r + 1) / rows;
    const P = (u: number, v: number): [number, number] => [x + u * w, y + v * h];
    triangle([P(u0, v0), P(u1, v0), P(u1, v1)], [source(u0, v0), source(u1, v0), source(u1, v1)]);
    triangle([P(u0, v0), P(u1, v1), P(u0, v1)], [source(u0, v0), source(u1, v1), source(u0, v1)]);
  }
}

// `wrapLength` is the outside distance from board edge to board edge;
// `spineRange` is the part of it that is the flat spine panel.
export function drawBookArt(book: BookLike, spec: BookSpec, boardW: number, wrapLength: number, spineRange: [number, number]): BookArt {
  const ppm = PIXELS_PER_METER, W = boardW * ppm, H = spec.height * ppm;
  const front = layer(W, H), back = layer(W, H), wrap = layer(wrapLength * ppm, H);
  const title = spineLabel(book.title), author = authorLine(book.author);
  const jacket = spec.kind === 'jacket';
  const art: BookArt = {front, back, wrap, base: spec.color, setCover: () => {}, setSpine: () => {}, setSharp: () => {}};
  // Everything is drawn in full-size units. A shelved book keeps small canvases: its spine at about the
  // resolution a screen shows it, its boards (seen edge-on, if at all) at a quarter, and the
  // roughness and metal layers at half of those. In the hand it is redrawn at full size.
  let sharp = false, lastCover: Picture | null = null, photo: {image: Picture; corners: [number, number][]} | null = null;
  const sizeLayers = () => {
    const sizes = [[front, W, sharp ? 1 : .25], [back, W, sharp ? 1 : .25], [wrap, wrapLength * ppm, sharp ? 1 : .65]] as const;
    for (const [surface, width, k] of sizes) for (const [canvas, ctx, scale] of [[surface.color, surface.c, k], [surface.orm, surface.o, sharp ? 1 : k / 2]] as const) {
      canvas.width = Math.max(4, Math.round(width * scale)); canvas.height = Math.max(4, Math.round(H * scale)); ctx.setTransform(canvas.width / width, 0, 0, canvas.height / H, 0, 0);
    }
  };
  sizeLayers();
  const draw = (cover: (CanvasImageSource & {width: number; height: number}) | null) => {
    const base = cover ? averageColor(cover) ?? spec.color : spec.color;
    art.base = base;
    const light = luminance(base) > .56;
    const ground: Ink = jacket ? {color: base, rough: .62 - .36 * spec.gloss, metal: 0} : {color: base, rough: .93, metal: 0};
    const ink: Ink = jacket ? {color: light ? '#1c1a17' : '#f4eedf', rough: ground.rough, metal: 0} : foils[spec.foil];
    for (const surface of [front, back, wrap]) paint(surface, ground, ctx => ctx.fillRect(0, 0, 1e5, 1e5));

    // Front board.
    if (cover) {
      const scale = Math.max(W / cover.width, H / cover.height), w = cover.width * scale, h = cover.height * scale;
      front.c.drawImage(cover, (W - w) / 2, (H - h) / 2, w, h);
    } else if (jacket) {
      // The jacket image has not arrived (or failed): set the title plainly.
      paint(front, ink, ctx => { ctx.font = `${Math.round(H * .075)}px ${serif}`; ctx.textBaseline = 'top'; wrapLines(ctx, title, W * .78, 5).forEach((line, i) => ctx.fillText(line, W * .11, H * .12 + i * H * .088)); ctx.font = `${Math.round(H * .034)}px ${sans}`; ctx.fillText(ellipsize(ctx, author, W * .78), W * .11, H * .86); });
    } else {
      const frame: Ink = {color: shade(base, -.16), rough: .8, metal: 0};
      if (spec.spineStyle !== 3) paint(front, frame, ctx => { ctx.lineWidth = H * .0035; ctx.strokeRect(W * .075, H * .05, W * .85, H * .9); });
      paint(front, ink, ctx => {
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        let size = H * .07; ctx.font = `${Math.round(size)}px ${serif}`;
        let lines = wrapLines(ctx, title, W * .7, 4);
        while (lines.some(line => ctx.measureText(line).width > W * .72) && size > H * .034) { size *= .92; ctx.font = `${Math.round(size)}px ${serif}`; lines = wrapLines(ctx, title, W * .7, 4); }
        lines.forEach((line, i) => ctx.fillText(line, W / 2, H * .22 + i * size * 1.22));
        const y = H * .22 + lines.length * size * 1.22 + size * .1;
        ctx.fillRect(W / 2 - W * .07, y, W * .14, Math.max(2, H * .0022));
        ctx.font = `${Math.round(H * .03)}px ${sans}`; ctx.fillText(ellipsize(ctx, author.toUpperCase(), W * .72), W / 2, H * .87);
        if (spec.spineStyle % 2 === 0) { ctx.lineWidth = Math.max(2, H * .0024); const r = W * .1; ctx.beginPath(); ctx.arc(W / 2, H * .62, r, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.moveTo(W / 2, H * .62 - r * .62); ctx.lineTo(W / 2 + r * .5, H * .62); ctx.lineTo(W / 2, H * .62 + r * .62); ctx.lineTo(W / 2 - r * .5, H * .62); ctx.closePath(); ctx.stroke(); }
      });
    }

    // Spine panel. The canvas runs back board → spine → front board, so text
    // set to read down the spine has its head towards the front cover.
    const x0 = spineRange[0] * ppm, x1 = spineRange[1] * ppm, sw = x1 - x0, cx = (x0 + x1) / 2;
    const style = spec.spineStyle, mm = ppm / 1000;
    const rule = (y: number, weight = .45) => paint(wrap, ink, ctx => ctx.fillRect(x0 + sw * .1, y, sw * .8, Math.max(2, weight * mm)));
    let top = H * .09, bottom = H * .9;
    if (!jacket) {
      if (style === 0 || style === 2) { rule(H * .045); rule(H * .045 + 1.3 * mm, .25); rule(H * .952); rule(H * .952 - 1.3 * mm, .25); }
      if (style === 2) for (const y of [.2, .8]) { rule(H * y, .3); rule(H * y + 1.1 * mm, .3); }
      if (style === 2) { top = H * .225; bottom = H * .785; }
      if (style === 1) {
        // A pasted label in a contrasting skin, ruled in foil.
        const label: Ink = {color: luminance(base) > .3 ? '#2a1612' : '#5c1c1a', rough: .58, metal: 0};
        paint(wrap, label, ctx => ctx.fillRect(x0 + sw * .07, H * .13, sw * .86, H * .5));
        paint(wrap, ink, ctx => { ctx.lineWidth = Math.max(2, .3 * mm); ctx.strokeRect(x0 + sw * .13, H * .13 + sw * .06, sw * .74, H * .5 - sw * .12); });
        top = H * .16; bottom = H * .6;
      }
    }
    // Author: across the foot when the spine is wide enough, otherwise along it.
    const name = surname(book.author).toUpperCase();
    const footFont = `${Math.round(Math.min(sw * .2, 3.3 * mm))}px ${sans}`;
    wrap.c.font = footFont;
    const across = !!name && wrap.c.measureText(name).width < sw * .8 && sw > 15 * mm;
    if (across) { paint(wrap, ink, ctx => { ctx.font = footFont; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(name, cx, H * (style === 1 && !jacket ? .82 : .905 - .02 * ((spec.seed >>> 15) % 5) / 4)); }); if (!(style === 1 && !jacket)) bottom = Math.min(bottom, H * .86); }
    const titleFont = (size: number) => `${jacket && style % 2 ? '600 ' : ''}${Math.round(size)}px ${jacket && style % 2 ? sans : style === 3 ? text : serif}`;
    paint(wrap, ink, ctx => {
      // A pasted label holds only the title; elsewhere a name set along the spine takes the foot.
      const label = style === 1 && !jacket, room = bottom - top - (across || !name || label ? 0 : H * .2);
      let size = Math.min(sw * .56, 9 * mm), value = style === 3 && !jacket ? title.toUpperCase() : title;
      ctx.font = titleFont(size); ctx.textBaseline = 'middle';
      const fits = () => ctx.measureText(value).width <= room;
      const shrink = (floor: number) => { while (!fits() && size > floor) { size *= .94; ctx.font = titleFont(size); } };
      // A long title is set smaller, then on two lines, then smaller still: a printed spine never
      // trails off, so the title is cut short only when nothing else fits.
      shrink(Math.max(2.6 * mm, sw * .3));
      let lines = [value];
      if (!fits() && sw > 15 * mm) {
        size = Math.min(sw * .3, 7 * mm); ctx.font = titleFont(size); lines = wrapLines(ctx, value, room, 2);
        while (lines.at(-1)!.endsWith('…') && size > 2.3 * mm) { size *= .94; ctx.font = titleFont(size); lines = wrapLines(ctx, value, room, 2); }
      } else if (!fits()) { shrink(2.1 * mm); lines = [ellipsize(ctx, value, room)]; }
      const longest = Math.max(...lines.map(line => ctx.measureText(line).width));
      ctx.translate(cx, label ? top + (room - longest) / 2 : top); ctx.rotate(Math.PI / 2);
      lines.forEach((line, i) => ctx.fillText(line, 0, lines.length === 1 ? 0 : (i ? 1 : -1) * size * .62));
    });
    if (!across && name) paint(wrap, ink, ctx => { ctx.font = `${Math.round(Math.min(sw * .34, 3.6 * mm))}px ${sans}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'right'; ctx.translate(cx, H * .9); ctx.rotate(Math.PI / 2); ctx.fillText(ellipsize(ctx, name, H * .17), 0, 0); });
    // A small device at the foot; an abstract mark, not a real imprint.
    // Not every spine carries one, and no two publishers put it at the same height.
    if ((style === 3 || jacket) && (spec.seed >>> 7) % 4) paint(wrap, ink, ctx => { const r = Math.min(sw * .16, (1.5 + .9 * ((spec.seed >>> 9) % 5) / 4) * mm), y = H - Math.min((7 + 9 * ((spec.seed >>> 12) % 8) / 7) * mm, H * .1 - r - 3.5 * mm); ctx.lineWidth = Math.max(2, .35 * mm); ctx.beginPath(); if (spec.seed % 2) ctx.arc(cx, y, r, 0, Math.PI * 2); else { ctx.moveTo(cx, y - r); ctx.lineTo(cx + r, y); ctx.lineTo(cx, y + r); ctx.lineTo(cx - r, y); ctx.closePath(); } ctx.stroke(); });
    // Boards shelved for years: the head and the spine edges are a little sunned.
    if (!jacket) for (const surface of [wrap]) { const fade = surface.c.createLinearGradient(0, 0, 0, H); fade.addColorStop(0, 'rgba(255,240,205,.07)'); fade.addColorStop(.12, 'rgba(255,240,205,0)'); fade.addColorStop(.9, 'rgba(0,0,0,0)'); fade.addColorStop(1, 'rgba(0,0,0,.1)'); surface.c.fillStyle = fade; surface.c.fillRect(0, 0, surface.color.width, H); }
  };
  const redraw = () => {
    draw(lastCover);
    // A photograph of the real spine replaces the set title; nothing about the spine is invented.
    if (photo) {
      const x0 = spineRange[0] * ppm, x1 = spineRange[1] * ppm;
      wrap.o.fillStyle = ormStyle({color: '', rough: .58, metal: 0}); wrap.o.fillRect(x0, 0, x1 - x0, H);
      drawQuad(wrap.c, photo.image, photo.corners, x0, 0, x1 - x0, H);
    }
  };
  redraw();
  art.setCover = image => { lastCover = image; redraw(); };
  art.setSpine = (image, corners) => { photo = {image, corners}; redraw(); };
  art.setSharp = on => { if (on === sharp) return; sharp = on; sizeLayers(); redraw(); };
  return art;
}
