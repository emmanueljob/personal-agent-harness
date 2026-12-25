import {useEffect, useRef, useState} from 'react';
import type {Book} from '../bookshelf';
import {ShelfScene, type ShelfLayout, type ShelfState} from './shelf-scene';
import './shelf-stage.css';

// The 3D shelf as the page uses it. The picture is one WebGL scene; everything a
// reader operates is a real element laid over it: a button on every book, and,
// while a book is out, a modal dialog with the controls and the readable text.

const SPREADS = ['Title page', 'Reading notes', 'Colophon'];
const FACES = ['400 40px "DM Serif Display"', '400 40px "Instrument Serif"', '400 40px "DM Sans Variable"', '600 40px "DM Sans Variable"', '400 40px "DM Mono"', '600 40px "Manrope Variable"'];
const AT_REST: ShelfState = {stage: 'shelf', index: -1, spread: 0, busy: false};
const NOTHING: ShelfLayout = {height: 0, rects: []};

// `request` asks for a book to be taken out and opened (an agent's doing); each new `serial` is one request.
export default function ShelfStage({books, ask, enabled, request, onUnavailable}: {books: Book[]; ask: (question: string) => void; enabled: boolean; request?: {id: string; serial: number; at: number} | null; onUnavailable: () => void}) {
  const host = useRef<HTMLDivElement>(null), dialog = useRef<HTMLDialogElement>(null), action = useRef<HTMLButtonElement>(null);
  const scene = useRef<ShelfScene | null>(null), opener = useRef<string | null>(null), afterReturn = useRef<null | (() => void)>(null), answered = useRef(0);
  const [layout, setLayout] = useState(NOTHING), [state, setState] = useState(AT_REST), [active, setActive] = useState<Book | null>(null), [readable, setReadable] = useState(false);
  const latest = useRef({books, ask, onUnavailable}); latest.current = {books, ask, onUnavailable};
  const byId = new Map(books.map(book => [book.id, book]));
  const layoutRef = useRef(layout); layoutRef.current = layout;

  const take = (id: string, open = false) => {
    const index = scene.current ? layoutRef.current.rects.find(rect => rect.id === id)?.index ?? -1 : -1, book = latest.current.books.find(b => b.id === id), surface = dialog.current;
    if (index < 0 || !book || !surface || !scene.current) return false;
    opener.current = id; setActive(book); setReadable(false);
    // The dialog is open before the canvas moves into it.
    if (!surface.open) surface.showModal();
    scene.current.take(index); if (open) scene.current.open();
    return true;
  };
  const takeRef = useRef(take); takeRef.current = take;

  // The scene lives only while the bookshelf is on screen; leaving releases the GPU.
  useEffect(() => {
    const stage = host.current, surface = dialog.current;
    if (!enabled || !stage || !surface) return;
    let made: ShelfScene | null = null, stopped = false, unlisten = () => {};
    const reduced = matchMedia('(prefers-reduced-motion: reduce)'), phone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 700;
    const start = () => {
      if (stopped) return;
      try {
        made = scene.current = new ShelfScene(stage, latest.current.books, {
          coverUrl: book => '/api/bookshelf/cover/' + book.id,
          quality: phone || (navigator.hardwareConcurrency ?? 8) <= 4 ? 'low' : 'high',
          reducedMotion: reduced.matches,
          overlay: () => dialog.current,
          onChange: setState,
          onLayout: next => { layoutRef.current = next; setLayout(next); },
          onLost: () => latest.current.onUnavailable(),
          onFull: full => {
            if (full) return;
            // The book is back in its place: the page is the page again.
            if (dialog.current?.open) dialog.current.close();
            setActive(null); setReadable(false);
            const id = opener.current; opener.current = null;
            if (id) stage.parentElement?.querySelector<HTMLButtonElement>('[data-book-id="' + CSS.escape(id) + '"]')?.focus({preventScroll: true});
            const then = afterReturn.current; afterReturn.current = null; then?.();
          },
        });
      } catch { latest.current.onUnavailable(); return; }
      unlisten = made.listen(surface);
    };
    // Spines are drawn to canvases, which need their typefaces loaded first.
    void Promise.all(FACES.map(face => document.fonts.load(face))).catch(() => {}).then(start);
    const motion = () => made?.setReducedMotion(reduced.matches);
    reduced.addEventListener('change', motion);
    // A wheel or a swipe over the held book must not scroll the page away under it.
    const hold = (event: Event) => { if (!(event.target instanceof Element && event.target.closest('.shelf3d-notes'))) event.preventDefault(); };
    surface.addEventListener('wheel', hold, {passive: false}); surface.addEventListener('touchmove', hold, {passive: false});
    return () => {
      stopped = true; reduced.removeEventListener('change', motion); unlisten();
      surface.removeEventListener('wheel', hold); surface.removeEventListener('touchmove', hold);
      made?.dispose(); scene.current = null; afterReturn.current = null; opener.current = null;
      if (surface.open) surface.close();
      layoutRef.current = NOTHING; setLayout(NOTHING); setState(AT_REST); setActive(null);
    };
  }, [enabled]);

  // Search, filters and agent selections change which books stand on the shelf.
  const catalog = books.map(book => book.id).join('\n');
  useEffect(() => { scene.current?.setBooks(latest.current.books); }, [catalog]);

  // An agent's request is answered once the shelf it refers to has been laid out.
  useEffect(() => {
    if (!request || answered.current === request.serial || !enabled) return;
    // A request from before this shelf was last put away is not replayed.
    if (performance.now() - request.at > 6000) { answered.current = request.serial; return; }
    const refuse = () => { answered.current = request.serial; window.dispatchEvent(new CustomEvent('portfolio:book-opened', {detail: {book_id: request.id, error: 'Published book is not visible on the shelf.'}})); };
    if (!latest.current.books.some(book => book.id === request.id)) { refuse(); return; }
    if (!scene.current || !layout.rects.some(rect => rect.id === request.id)) return;
    answered.current = request.serial;
    host.current?.parentElement?.querySelector('[data-book-id="' + CSS.escape(request.id) + '"]')?.scrollIntoView({block: 'center', behavior: 'instant'});
    if (!takeRef.current(request.id, true)) refuse();
  }, [request, layout, enabled]);
  const out = state.stage !== 'shelf' && active ? active.id : null;
  useEffect(() => { if (out) window.dispatchEvent(new CustomEvent('portfolio:book-opened', {detail: {book_id: out}})); }, [out]);
  // Keyboard focus lands on what the reader does next with the book.
  useEffect(() => { if (out && dialog.current?.open) action.current?.focus({preventScroll: true}); }, [out]);

  const stage = state.stage, open = stage === 'open', returning = stage === 'shelf';
  const putBack = () => scene.current?.putBack();
  const turn = (direction: 1 | -1) => { if (open && (direction > 0 ? state.spread < SPREADS.length - 1 : state.spread > 0)) scene.current?.turn(direction); };
  const askActive = () => {
    if (!active) return;
    const title = active.title;
    afterReturn.current = () => latest.current.ask('What has the owner said about “' + title + '”? Use the recorded reading notes and attribute any comments. If no personal comment is recorded, say so.');
    putBack();
  };
  const keys = (event: React.KeyboardEvent) => {
    if (!open || (event.target instanceof Element && event.target.closest('.shelf3d-notes'))) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); turn(event.key === 'ArrowRight' ? 1 : -1); }
  };

  return <div className="shelf3d">
    <div className="shelf3d-stage" ref={host}/>
    {layout.height === 0 && <div className="shelf3d-preparing" role="status">Preparing the reading room…</div>}
    <div className="shelf3d-hits">{layout.rects.map(rect => {
      const book = byId.get(rect.id);
      return book && <button key={rect.id} className="shelf3d-hit" data-book-id={rect.id} aria-label={'Inspect ' + book.title + ' by ' + book.author + (book.sample ? ' (sample)' : '')}
        style={{left: rect.left, top: rect.top, width: rect.width, height: rect.height}}
        onPointerEnter={event => { if (event.pointerType === 'mouse') scene.current?.hover(rect.index); }}
        onPointerLeave={event => { if (document.activeElement !== event.currentTarget) scene.current?.hover(-1); }}
        onPointerDown={() => scene.current?.prime(rect.index)}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) { scene.current?.hover(rect.index); scene.current?.prime(rect.index); } }}
        onBlur={() => scene.current?.hover(-1)}
        onClick={() => take(rect.id)}>{book.sample && <span className="shelf3d-sample">Sample</span>}</button>;
    })}</div>
    <dialog ref={dialog} className={'shelf3d-dialog is-' + stage + (readable ? ' is-reading' : '')} aria-label={active ? active.title + ' — book details' : 'Book details'}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); putBack(); }} onKeyDown={keys}>
      {active && <>
        <div className="shelf3d-topline"><span className="eyebrow">{active.title}</span><button className="close-button" aria-label="Return book to shelf" disabled={returning} onClick={putBack}>×</button></div>
        <p className="shelf3d-hint" aria-hidden="true"><span>{returning ? 'Returning to the shelf…' : open ? 'Drag a page to turn it' : 'Select the book to open it'}</span></p>
        {open && <section className={readable ? 'shelf3d-notes' : 'sr-only'} aria-label="Book notes and details">
          <div><h3>{active.title}</h3><p>{active.author}</p>
            {state.spread === 1 && (active.comment ? <><blockquote>{active.comment}</blockquote><small>{active.comment_source}</small></> : <p>No personal comment recorded yet.</p>)}
            {state.spread === 2 && active.spine && <a href={active.spine.source} target="_blank" rel="noreferrer">Spine photo reference ↗</a>}
          </div><div>
            {state.spread === 1 && <dl>{[['Reading', active.status], ['Recommendation', active.recommendation]].map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value === 'unknown' ? 'Not recorded' : value}</dd></div>)}</dl>}
            {state.spread === 2 && <dl>{[['Catalog source', active.source], ['Notes from', active.comment_source], ['Subjects', active.note_tags?.join(' · ')], ['Edition', active.sample ? 'Sample' : '']].map(([key, value]) => value && <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}
            <button className="shelf3d-ask" onClick={askActive}>Ask about this book ↗</button>
          </div>
        </section>}
        <div className="shelf3d-controls">
          {open && <nav className="shelf3d-folio" aria-label="Book pages">
            <button aria-label="Previous spread" aria-disabled={state.spread === 0} onClick={() => turn(-1)}>←</button>
            <span aria-live="polite">{SPREADS[state.spread]} <small>{state.spread + 1} / {SPREADS.length}</small></span>
            <button aria-label="Next spread" aria-disabled={state.spread === SPREADS.length - 1} onClick={() => turn(1)}>→</button>
          </nav>}
          {open && <button className="shelf3d-text" aria-expanded={readable} onClick={() => setReadable(!readable)}>{readable ? 'Hide text' : 'Read text'}</button>}
          <button ref={action} className="shelf3d-action" disabled={returning} onClick={() => open ? scene.current?.close() : scene.current?.open()}>{open ? 'Close the book' : 'Open the book'} <span aria-hidden="true">{open ? '↶' : '↗'}</span></button>
          <button className="shelf3d-return" disabled={returning} onClick={putBack}>Return to shelf</button>
        </div>
      </>}
    </dialog>
  </div>;
}
