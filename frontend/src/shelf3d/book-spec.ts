import {bindingColor} from '../book-binding';

// Physical description of one volume, in meters. Every value is derived from
// the book id, so a book keeps its size and binding between visits.

export type BookLike = {
  id: string; title: string; author: string; cover?: string; sample?: boolean;
  source?: string; status?: string; category?: string; comment?: string; comment_source?: string; recommendation?: string; note_tags?: string[];
  // A photograph of the real spine and the four corners of the spine within it: top left, top right, bottom right, bottom left.
  spine?: {url: string; source?: string; width: number; height: number; points: [number, number][]} | null;
};
export type BookSpec = {
  id: string; seed: number;
  kind: 'cloth' | 'jacket';
  pageW: number; pageH: number; blockT: number;
  boardT: number; square: number; joint: number; clothT: number;
  round: number;        // half-turn of the closed spine arc, radians; 0 is a flat back
  flex: number;         // how far the sewn spine arches when opened, 0..1
  gloss: number;        // jacket lamination, 0 matte .. 1 gloss
  color: string; foil: 'gold' | 'silver' | 'cream' | 'black';
  paper: string; endpaper: string; headband: [string, string];
  spineStyle: number; sheets: number;
  // Outer size of the closed book.
  height: number; depth: number; thickness: number; spineOut: number;
};

export function hashId(text: string) {
  let h = 2166136261;
  for (const character of text) h = Math.imul(h ^ character.charCodeAt(0), 16777619) >>> 0;
  return h;
}
export function prng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const headbands: [string, string][] = [['#8c1c22', '#e8d9a8'], ['#1f3b63', '#e9e2cc'], ['#2f5a3a', '#d9c37a'], ['#2a2622', '#b9a98a'], ['#7a5a1e', '#f0e6c8']];

export function bookSpec(book: BookLike): BookSpec {
  const seed = hashId(book.id), random = prng(seed);
  const range = (a: number, b: number) => a + (b - a) * random();
  const format = random();
  const pageH = format < .2 ? range(.172, .19) : format < .84 ? range(.198, .232) : range(.236, .258);
  const aspect = format < .2 ? range(.62, .66) : format < .84 ? range(.64, .69) : range(.68, .74);
  const pageW = pageH * aspect;
  const drawn = .011 + Math.pow(random(), 1.5) * .034, corners = book.spine?.points;
  // A photographed spine keeps its proportions: the book is as thick as the photograph shows it.
  const span = (i: number, j: number) => Math.hypot(corners![i][0] - corners![j][0], corners![i][1] - corners![j][1]);
  const blockT = corners?.length === 4 ? Math.min(.05, Math.max(.009, (pageH + .006) * (span(0, 1) + span(2, 3)) / Math.max(1, span(0, 3) + span(1, 2)) - .0055)) : drawn;
  const kind = book.cover ? 'jacket' : 'cloth';
  const rounded = random() < (kind === 'cloth' ? .65 : .45);
  const round = rounded ? range(.22, .42) : 0;
  const color = bindingColor(book.id);
  const foilPick = random();
  const spec = {
    id: book.id, seed, kind, pageW, pageH, blockT,
    boardT: range(.0023, .0029), square: range(.0026, .0034), joint: range(.0058, .0072), clothT: .0011,
    round, flex: range(.5, .72), gloss: random(),
    color, foil: (foilPick < .6 ? 'gold' : foilPick < .78 ? 'silver' : 'cream') as BookSpec['foil'],
    paper: random() < .65 ? '#efe6d0' : '#f4f1e8',
    endpaper: random() < .5 ? '#e9dfc6' : color,
    headband: headbands[Math.floor(random() * headbands.length)],
    spineStyle: Math.floor(random() * 4), sheets: 28,
  } as const;
  const thickness = blockT + 2 * spec.boardT;
  // A rounded spine stands proud of the boards by the sagitta of its arc.
  const spineOut = .0009 + spec.clothT + (round ? thickness * (1 - Math.cos(round)) / (2 * Math.sin(round)) : 0);
  return {...spec, height: pageH + 2 * spec.square, depth: pageW + spec.square + spineOut, thickness, spineOut};
}
