// Development page for the 3D bookshelf. It runs on synthetic books only and
// is not part of the production build (Vite bundles index.html alone).
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/manrope';
import '@fontsource/dm-serif-display/latin-400.css';
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/dm-mono/latin-400.css';
import {ShelfScene} from '../shelf-scene';
import {syntheticBooks, syntheticCoverSvg} from './synthetic-books';

const params = new URLSearchParams(location.search);
const books = syntheticBooks(Number(params.get('n') ?? 120));
const host = document.getElementById('stage')!;

async function start() {
  // Canvas text needs the faces loaded before the first spine is drawn.
  await Promise.all(['400 40px "DM Serif Display"', '400 40px "Instrument Serif"', '400 40px "DM Sans Variable"', '600 40px "DM Sans Variable"'].map(font => document.fonts.load(font)));
  const scene = new ShelfScene(host, books, {
    coverUrl: book => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(syntheticCoverSvg(book)),
    manualClock: params.has('manual'),
    pixelRatio: params.has('dpr') ? Number(params.get('dpr')) : undefined,
    reducedMotion: params.has('reduced') || matchMedia('(prefers-reduced-motion: reduce)').matches,
    quality: params.has('low') ? 'low' : 'high',
    pickOnShelf: true,
  });
  Object.assign(window, {shelf: scene});
  const controls = document.getElementById('controls')!;
  const actions: [string, () => void][] = [['Take book 6', () => scene.take(5)], ['Open', () => scene.open()], ['Previous', () => scene.turn(-1)], ['Next', () => scene.turn(1)], ['Close', () => scene.close()], ['Put back', () => scene.putBack()]];
  for (const [label, run] of actions) { const button = document.createElement('button'); button.textContent = label; button.onclick = run; controls.append(button); }
  addEventListener('keydown', event => {
    if (event.key === 'Escape') scene.state.stage === 'open' ? scene.close() : scene.putBack();
    if (event.key === 'ArrowRight') scene.turn(1);
    if (event.key === 'ArrowLeft') scene.turn(-1);
  });
  document.documentElement.dataset.ready = 'true';
}
void start();
