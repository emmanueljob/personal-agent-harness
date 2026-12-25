import * as THREE from 'three';
import type {BookLike, BookSpec} from './book-spec';

// What is printed inside the book: the same four pages the reader has always
// shown (title page, reading notes, library record, colophon), drawn from the
// catalog fields and nothing else. Every other leaf is blank paper or a
// greeked filler that cannot be read, so no book text is ever invented.

const ink = '#332d25', muted = '#69583f', WIDTH = 1024;

function lines(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, lineHeight: number, maxLines = 100) {
  const words = text.split(/\s+/); let line = '', count = 0;
  for (let i = 0; i < words.length; i++) {
    const next = line ? line + ' ' + words[i] : words[i];
    if (ctx.measureText(next).width > width && line) {
      ctx.fillText(line, x, y); y += lineHeight; count++; line = words[i];
      if (count >= maxLines - 1) {
        let end = words.slice(i).join(' ');
        if (ctx.measureText(end).width > width) { while (ctx.measureText(end + '…').width > width && end.length) end = end.slice(0, -1); end += '…'; }
        ctx.fillText(end, x, y); return y + lineHeight;
      }
    } else line = next;
  }
  if (line) ctx.fillText(line, x, y);
  return y + lineHeight;
}

// The tooth of the paper: light and dark specks, drawn once and laid over every page as a fill.
// Speck by speck on each page it was thousands of separate fills, enough to hold up the frames
// in which a book's pages are prepared.
let specks: HTMLCanvasElement | null = null;
function tooth() {
  if (specks) return specks;
  specks = document.createElement('canvas'); specks.width = WIDTH; specks.height = 1536;
  const c = specks.getContext('2d')!;
  for (const [style, phase] of [['#ffffff1c', 0], ['#8a745a0a', 1]] as const) {
    c.fillStyle = style; c.beginPath();
    for (let i = phase; i < 2600; i += 2) c.rect((i * 137.503) % specks.width, (i * 71.871) % specks.height, 1.5, 1.5);
    c.fill();
  }
  return specks;
}

// Paper with a little tooth and the shade that gathers in the gutter. `verso`
// pages have the spine on their right.
function sheet(spec: BookSpec, verso: boolean, width = WIDTH) {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = Math.round(width * spec.pageH / spec.pageW);
  const c = canvas.getContext('2d')!;
  c.fillStyle = spec.paper; c.fillRect(0, 0, canvas.width, canvas.height);
  c.fillStyle = c.createPattern(tooth(), 'repeat')!; c.fillRect(0, 0, canvas.width, canvas.height);
  const shade = c.createLinearGradient(verso ? canvas.width : 0, 0, verso ? canvas.width * .62 : canvas.width * .38, 0);
  shade.addColorStop(0, '#2a1c0e8c'); shade.addColorStop(.07, '#3b2a1658'); shade.addColorStop(.3, '#5a44261e'); shade.addColorStop(1, '#5a442600');
  c.fillStyle = shade; c.fillRect(0, 0, canvas.width, canvas.height);
  return {canvas, c, k: canvas.height / 1480};
}
function furniture(c: CanvasRenderingContext2D, k: number, label: string, folio: string) {
  c.fillStyle = muted; c.font = '24px "DM Mono", monospace'; c.textAlign = 'left'; c.fillText(label, 95, 96 * k);
  c.fillStyle = '#b3a18455'; c.fillRect(95, 135 * k, 834, 1);
  c.textAlign = 'center'; c.fillStyle = muted; c.fillText(folio, 512, 1410 * k); c.textAlign = 'left';
}

function titlePage(book: BookLike, spec: BookSpec) {
  const {canvas, c, k} = sheet(spec, false);
  furniture(c, k, 'TITLE PAGE', '01'); c.textAlign = 'center'; c.fillStyle = ink; c.font = '76px "DM Serif Display", Georgia';
  const y = lines(c, book.title, 512, 500 * k, 790, 89, 6);
  c.fillStyle = muted; c.fillRect(477, y + 42, 70, 2);
  c.font = 'italic 42px "Instrument Serif", Georgia'; lines(c, book.author, 512, y + 136, 790, 56, 3);
  return canvas;
}
function notesPage(book: BookLike, spec: BookSpec) {
  const {canvas, c, k} = sheet(spec, true);
  furniture(c, k, 'READING NOTES', '02'); c.fillStyle = '#b7a172'; c.font = '240px "DM Serif Display", Georgia'; c.fillText('“', 100, 440 * k);
  if (book.comment) {
    c.fillStyle = ink; const size = book.comment.length > 280 ? 48 : book.comment.length > 100 ? 62 : 94; c.font = `${size}px "DM Serif Display", Georgia`;
    const y = lines(c, book.comment, 100, 540 * k, 804, size * 1.3, 7);
    c.fillStyle = muted; c.font = '30px "DM Sans Variable", sans-serif'; lines(c, book.comment_source ?? '', 100, y + 55, 804, 36, 3);
  } else {
    c.fillStyle = ink; c.font = '68px "DM Serif Display", Georgia'; lines(c, 'An unwritten margin.', 100, 550 * k, 790, 80);
    c.font = '30px "DM Sans Variable", sans-serif'; c.fillStyle = muted; lines(c, 'No personal comment recorded yet.', 100, 760 * k, 770, 45);
  }
  return canvas;
}
function recordPage(book: BookLike, spec: BookSpec) {
  const {canvas, c, k} = sheet(spec, false);
  furniture(c, k, 'LIBRARY RECORD', '03'); c.fillStyle = '#94672e'; c.font = '23px "DM Mono", monospace';
  c.fillText(book.category === 'work' ? 'WORK & IDEAS' : book.category === 'personal' ? 'OTHER WORLDS' : 'FROM THE LIBRARY', 95, 235 * k);
  c.fillStyle = ink; c.font = '76px "DM Serif Display", Georgia'; let y = lines(c, book.title.split(':')[0], 95, 340 * k, 824, 86, 4);
  if (book.title.includes(':')) { c.fillStyle = muted; c.font = '32px "DM Serif Display", Georgia'; y = lines(c, book.title.split(':').slice(1).join(':').trim(), 95, y + 15, 815, 43, 3); }
  c.fillStyle = muted; c.font = '34px "DM Sans Variable", sans-serif'; y = lines(c, book.author, 95, y + 35, 820, 39, 2) + 60;
  const unknown = (value?: string) => !value || value === 'unknown' ? 'Not recorded' : value;
  for (const [label, value] of [['READING', unknown(book.status)], ['RECOMMENDATION', unknown(book.recommendation)], ['METADATA', book.source || 'Not recorded']]) {
    c.fillStyle = '#b3a18466'; c.fillRect(95, y, 834, 1); c.fillStyle = muted; c.font = '24px "DM Mono", monospace'; c.fillText(label, 95, y + 43);
    c.fillStyle = ink; c.font = '34px "DM Sans Variable", sans-serif'; y = lines(c, value, 95, y + 89, 810, 37, 2) + 30;
  }
  return canvas;
}
function colophonPage(book: BookLike, spec: BookSpec) {
  const {canvas, c, k} = sheet(spec, true);
  furniture(c, k, 'COLOPHON', '04'); c.fillStyle = ink; c.font = '78px "DM Serif Display", Georgia'; c.fillText('Colophon', 95, 320 * k); let y = 440 * k;
  for (const [label, value] of [['Catalog source', book.source], ['Notes from', book.comment_source], ['Subjects', book.note_tags?.join(' · ')], ['Edition', book.sample ? 'Sample' : '']] as const) {
    if (!value) continue;
    c.fillStyle = muted; c.font = '24px "DM Mono", monospace'; c.fillText(label.toUpperCase(), 95, y);
    c.fillStyle = ink; c.font = '42px "Instrument Serif", Georgia'; y = lines(c, value, 95, y + 62, 820, 52, 3) + 70;
  }
  return canvas;
}
// A page of body text seen too fast to read: soft gray strokes the length of
// words, with no glyphs in them.
function filler(spec: BookSpec, verso: boolean, seed: number) {
  const {canvas, c} = sheet(spec, verso, 768);
  let state = seed >>> 0; const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
  const left = verso ? 84 : 104, width = 580, top = 112, bottom = canvas.height - 128;
  // The strokes are drawn sharp on a layer of their own and softened in one pass. With the blur set
  // on the page itself every stroke was filtered separately, several hundred times a page.
  const layer = document.createElement('canvas'); layer.width = canvas.width; layer.height = canvas.height;
  const strokes = layer.getContext('2d')!; strokes.fillStyle = '#3f372c5c';
  for (let y = top; y < bottom; y += 15) {
    const last = random() < .1, end = left + (last ? .2 + .6 * random() : 1) * width;
    for (let x = left + (random() < .1 ? 22 : 0); x < end - 8;) { const word = Math.min(end - x, 10 + 46 * random() * random()); strokes.fillRect(x, y, word, 3.4); x += word + 6.5; }
    if (last) y += 6;
  }
  c.filter = 'blur(.9px)'; c.drawImage(layer, 0, 0); c.filter = 'none';
  return canvas;
}

export type PageSet = {
  recto: (leaf: number) => THREE.Texture;      // right-hand face of a leaf, as read
  verso: (leaf: number) => THREE.Texture;      // its other face, as read
  versoFlipped: (leaf: number) => THREE.Texture;   // the same face, mirrored for the back of a flying leaf
  warm: () => boolean;                         // draw one more page ahead of need; false once all exist
  dispose: () => void;
};

// Pages are drawn when first wanted, or one per frame ahead of time through
// `warm`, so opening a book never stalls on drawing all of them at once.
export function pageSet(book: BookLike, spec: BookSpec, anisotropy: number): PageSet {
  const made = new Map<string, THREE.Texture>();
  const page = (key: string, draw: () => HTMLCanvasElement) => () => {
    let t = made.get(key);
    if (!t) { t = new THREE.CanvasTexture(draw()); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = anisotropy; made.set(key, t); }
    return t;
  };
  const mirrored = (key: string, source: () => THREE.Texture) => () => {
    let t = made.get(key);
    if (!t) { t = source().clone(); t.wrapS = THREE.RepeatWrapping; t.repeat.x = -1; t.offset.x = 1; t.needsUpdate = true; made.set(key, t); }
    return t;
  };
  const last = spec.sheets - 1;
  const title = page('title', () => titlePage(book, spec)), notes = page('notes', () => notesPage(book, spec)), record = page('record', () => recordPage(book, spec)), colophon = page('colophon', () => colophonPage(book, spec));
  const fillRecto = [page('r0', () => filler(spec, false, 11)), page('r1', () => filler(spec, false, 29))], fillVerso = [page('v0', () => filler(spec, true, 47)), page('v1', () => filler(spec, true, 83))];
  const notesFlipped = mirrored('notes~', notes), colophonFlipped = mirrored('colophon~', colophon), fillFlipped = [mirrored('v0~', fillVerso[0]), mirrored('v1~', fillVerso[1])];
  const all = [title, notes, notesFlipped, record, ...fillRecto, ...fillVerso, ...fillFlipped, colophon, colophonFlipped];
  return {
    recto: leaf => (leaf === 0 ? title : leaf === 1 ? record : fillRecto[leaf % 2])(),
    verso: leaf => (leaf === 0 ? notes : leaf === last ? colophon : fillVerso[leaf % 2])(),
    versoFlipped: leaf => (leaf === 0 ? notesFlipped : leaf === last ? colophonFlipped : fillFlipped[leaf % 2])(),
    warm: () => { if (made.size >= all.length) return false; const before = made.size; for (const make of all) { make(); if (made.size > before) break; } return made.size < all.length; },
    dispose: () => { for (const t of made.values()) t.dispose(); made.clear(); },
  };
}
