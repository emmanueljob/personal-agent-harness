// Synthetic library for development and captures. Every title, author and note
// here is generated from word lists and labeled as a fixture. Never replace
// this with an export of a real library.

export type SyntheticBook = {
  id: string; title: string; author: string; source: string; cover: string;
  spine: null; sample: boolean; status: string; category: string;
  comment: string; comment_source: string; recommendation: string; note_tags: string[];
};

const first = ['Quiet', 'Salt', 'Paper', 'Copper', 'Winter', 'Lantern', 'Hollow', 'Signal', 'Amber', 'Tidal', 'Granite', 'Velvet', 'Northern', 'Borrowed', 'Slow', 'Glass'];
const second = ['Machines', 'Harbors', 'Cartography', 'Orchards', 'Arithmetic', 'Weather', 'Engines', 'Gardens', 'Ledgers', 'Rivers', 'Circuits', 'Almanac', 'Lighthouses', 'Systems', 'Maps', 'Seasons'];
const forms = [
  (a: string, b: string) => `${a} ${b}`,
  (a: string, b: string) => `The ${a} ${b}`,
  (a: string, b: string) => `Notes on ${a} ${b}`,
  (a: string, b: string) => `${a} ${b}: A Field Guide for Fixture Testing`,
  (a: string, b: string) => `On ${b}`,
  (a: string, b: string) => `${b} of the ${a} Coast`,
];
const given = ['Mara', 'Ilse', 'Tobin', 'Odile', 'Caspian', 'Wren', 'Anselm', 'Petra', 'Lucan', 'Sunniva'];
const family = ['Ellison-Vane', 'Okoro-Lindqvist', 'Hartwell', 'Brandvold', 'Quillfeather', 'Achterberg', 'Nakagawa-Reyes', 'Thistlewood', 'Mbeki-Larsen', 'Varga'];

function mulberry(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function syntheticBooks(count: number): SyntheticBook[] {
  const random = mulberry(90210);
  const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)];
  return Array.from({length: count}, (_, index) => {
    const number = String(index + 1).padStart(3, '0');
    let title = pick(forms)(pick(first), pick(second));
    // Exercise long titles, missing covers, samples and missing notes.
    if (index % 11 === 4) title = `${title}: An Unreasonably Long Synthetic Subtitle That Keeps Going to Test Wrapping, Truncation and Spine Labels (Second Edition, Fully Revised)`;
    const hasCover = index % 5 !== 3;
    const hasNote = index % 4 !== 2;
    return {
      id: 'syn-' + number,
      title,
      author: index % 9 === 6 ? `${pick(given)} ${pick(family)} and ${pick(given)} ${pick(family)}` : `${pick(given)} ${pick(family)}`,
      source: 'Synthetic fixture',
      cover: hasCover ? 'synthetic:' + number : '',
      spine: null,
      sample: index % 13 === 7,
      status: index % 3 === 0 ? 'unknown' : 'Synthetic status',
      category: index % 3 === 1 ? 'personal' : 'work',
      comment: hasNote ? `Synthetic note ${number} for layout testing. It stands in for a recorded reading note and says nothing about a real book.` : '',
      comment_source: hasNote ? 'Synthetic fixture' : '',
      recommendation: index % 2 ? 'unknown' : 'Synthetic recommendation',
      note_tags: index % 2 ? ['fixture', 'layout'] : [],
    };
  });
}

function hash(text: string) {
  let h = 2166136261;
  for (const character of text) h = Math.imul(h ^ character.charCodeAt(0), 16777619) >>> 0;
  return h;
}

const escapeXml = (text: string) => text.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'}[c]!));

function wrap(text: string, max: number, limit: number) {
  const out: string[] = []; let line = '';
  for (const word of text.split(/\s+/)) {
    if ((line + ' ' + word).trim().length > max && line) { out.push(line); line = word; } else line = (line + ' ' + word).trim();
    if (out.length === limit) break;
  }
  if (line && out.length < limit) out.push(line);
  return out;
}

// A printed-jacket stand-in, drawn as SVG so no image files are needed.
export function syntheticCoverSvg(book: {id: string; title: string; author: string}) {
  const h = hash(book.id), hue = h % 360, style = (h >>> 9) % 4;
  const light = style === 1;
  const base = light ? `hsl(${hue} 32% 86%)` : `hsl(${hue} 42% ${22 + (h >>> 4) % 14}%)`;
  const accent = `hsl(${(hue + 150 + (h >>> 12) % 60) % 360} 62% ${light ? 38 : 62}%)`;
  const ink = light ? '#1d1a16' : '#f6efdf';
  const title = wrap(book.title.split(':')[0], 13, 4);
  const art = [
    `<circle cx="300" cy="590" r="170" fill="${accent}"/><circle cx="300" cy="590" r="96" fill="${base}"/>`,
    `<rect x="70" y="470" width="460" height="14" fill="${accent}"/><rect x="70" y="510" width="300" height="14" fill="${accent}"/><rect x="70" y="550" width="380" height="14" fill="${accent}"/>`,
    `<path d="M0 760 L170 520 L300 660 L430 470 L600 720 L600 900 L0 900Z" fill="${accent}"/>`,
    `<rect x="60" y="440" width="480" height="300" fill="none" stroke="${accent}" stroke-width="12"/><path d="M60 740 L540 440" stroke="${accent}" stroke-width="12"/>`,
  ][style];
  const lines = title.map((line, i) => `<text x="60" y="${150 + i * 76}" font-family="Georgia, serif" font-size="66" font-weight="700" fill="${ink}">${escapeXml(line)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900" viewBox="0 0 600 900"><rect width="600" height="900" fill="${base}"/>${art}${lines}<text x="60" y="842" font-family="Helvetica, Arial, sans-serif" font-size="30" letter-spacing="3" fill="${ink}">${escapeXml(book.author.toUpperCase().slice(0, 28))}</text></svg>`;
}
