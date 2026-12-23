# 3D bookshelf (vertical slice)

One WebGL scene holds the bookcase, every book and the book in hand. The same
object stands on the shelf, is carried out, opens, has its pages turned and goes
back; nothing is swapped or cross-faded.

This is a slice for review: one bay, twelve books. It is not wired into the
site yet. `bookshelf.tsx`, `book-scene3d.tsx` and the owner's `ShelfStudio` are
untouched.

## Running it

`npm run dev` in `frontend`, then open `/shelf-lab.html`. The lab uses synthetic
books only (`dev/synthetic-books.ts`) and is not part of the production build:
Vite bundles `index.html` alone.

- Hover a book: it tips out a little. Click: it is taken out. Click it again: it
  opens. Drag a page, or click it, to turn. Click away, or press Escape, to close
  and put it back. Arrow keys turn to the next or previous printed spread.
- `?n=12` sets the number of books, `?manual` hands the clock to
  `window.shelf.advance(seconds)` for exact-interval captures.

## Modules

| File | What it owns |
| --- | --- |
| `book-spec.ts` | Size and binding of each volume, derived from its id |
| `book-kinematics.ts` | Cross-section of a case-bound book: sewn spine, boards, page curves |
| `book-art.ts` | Cover, spine and jacket artwork (color and roughness/metal layers) |
| `book-rig.ts` | The meshes of one book, re-solved whenever it opens or a page moves |
| `leaf.ts` | A loose leaf in flight between the two stacks |
| `page-art.ts` | The four printed pages and the unreadable filler leaves |
| `handling.ts` | Taking out, putting back, opening, turning: simulation and state |
| `bookcase.ts` | The walnut bay and where each book stands |
| `occlusion.ts` | Ambient light reaching into the bay and between books |
| `pbr-textures.ts` | Procedural walnut, book cloth, paper and page-edge maps |
| `focus.ts` | Depth of field while a book is in the hand; skipped while all books are shelved |
| `shelf-scene.ts` | Renderer, lights, camera, pointer input, render on demand |

## What a real shelf and a real book do (the cues this is built against)

No reference photographs or videos were downloaded. These are written from
handling books, and each maps to something in the code.

Bookcase
- Books differ in height, depth and thickness; spines do not line up. Some sit a
  few millimeters back, a few lean on a neighbor, the last ones slump against
  the side of the case.
- The bay gets darker towards the back and into each gap between books. Where a
  book meets the shelf there is a tight dark line, not a soft halo.
- Grain runs along each board; end grain shows where a board is cut across.
- Cloth is matte with a faint sheen at grazing angles; foil stamping is the only
  metal; a laminated jacket has a sharper, cooler highlight than cloth.
- The text block sits inside the boards (squares), a hollow marks the hinge, and
  a rounded spine shows a crescent of page ends at the head.

Taking a book out (about 1.4 s to settle)
- A finger hooks the head of the spine: the book tips about the foot of the
  spine by roughly 10 degrees before it travels (the first 0.3 s).
- It then slides straight out along the shelf. Friction drags both neighbors
  forward a few millimeters.
- Only when it is clear of its neighbors does it turn to face the reader.
- It starts slowly, because it has weight, and settles with a slight overshoot.
- Once it is in the hand the eye is on the book: the shelf behind goes soft and
  a little darker.
- With its support gone, the thinner neighbor falls into the gap: slow at first,
  quick at the end, one small knock.
- Hovering is the first few degrees of the same tip, and nothing more.

Putting it back (about 1.7 s, its own motion, not the reverse)
- It arrives closed and square in front of its slot, is slid in until it is about a centimeter proud,
  then pushed flush more slowly. On the way in it wedges the leaning neighbor
  upright and pushes both neighbors back into line.

Opening and turning
- The cover resists at the hinge, then swings freely. Lifting the cover alone
  does not throw the spine; the spine swings over and arches only as pages
  accumulate on the left.
- The two stacks change thickness as leaves pass from one to the other.
- A page keeps its length. Dragged by its edge it arcs, with the part near the
  spine staying down longest. Let go, it falls to whichever side its momentum
  carries it, the free edge trailing and landing last on a cushion of air.
- A lifted page lets a little warm light through and shadows the page beneath.
- Riffling releases leaves in uneven clumps, two or three together and then a
  pause, each falling at its own pace; a later leaf never passes an earlier one.

## How it was checked

Frames are captured at fixed intervals from the lab with a manual clock and laid
out as contact sheets. A separate reviewer that sees only those images and the
cue list above, never the code, lists what still reads as computer-generated;
the list is worked through and the frames captured again.

## Assets and provenance

Nothing was downloaded. All textures are generated at runtime
(`pbr-textures.ts`, `book-art.ts`, `page-art.ts`); the bay is built in code;
fonts are the `@fontsource` packages the site already ships. The slice adds no
image, model or texture files to the repository. Blender was not used.

Page content is the title page, reading notes, library record and colophon the
existing reader shows, drawn from the same catalog fields. Other leaves carry
gray strokes with no glyphs. No book text, quote, note or reading status is
generated.

## Deliberate differences from the brief

- Leaf deformation runs on the CPU and rewrites the vertex buffer, rather than
  in the vertex shader. A leaf is 217 vertices, and this keeps the shadow pass
  on exactly the same shape as the visible page with no second shader to keep in
  step. It can move to the GPU later if profiling on phones asks for it.
- The bookcase is procedural (no baked Blender scene), so no baked light exists
  that could hold stale book shadows. Ambient light inside the bay is an
  analytic term per fragment that responds when a book leaves.
