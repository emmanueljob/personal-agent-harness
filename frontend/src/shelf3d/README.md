# 3D bookshelf

One WebGL scene holds the bookcase, every book and the book in hand. The same
object stands on the shelf, is carried out, opens, has its pages turned and goes
back; nothing is swapped or cross-faded.

The spines view of the public bookshelf (`bookshelf.tsx`) mounts it through
`shelf-stage.tsx`. The covers view, the owner's `ShelfStudio` and the earlier
reader (`book-scene3d.tsx`) are unchanged; the earlier DOM shelf and reader
remain as the fallback when WebGL is unavailable or its context is lost.

## Running it

`npm run dev` in `frontend`. The site's bookshelf section shows the shelf with
whatever the API returns. `/shelf-lab.html` shows it on its own with synthetic
books only (`dev/synthetic-books.ts`); the lab is not part of the production
build, which bundles `index.html` alone.

- Hover a book: it tips out a little. Click: it is taken out. Click it again: it
  opens. Drag a page, or click it, to turn. Click away, or press Escape, to close
  and put it back. Arrow keys turn to the next or previous printed spread.
- Lab switches: `?n=120` sets the number of books, `?low` forces the phone
  quality tier, `?reduced` forces reduced motion, `?manual` hands the clock to
  `window.shelf.advance(seconds)` for exact-interval captures.

## Modules

| File | What it owns |
| --- | --- |
| `shelf-stage.tsx`, `shelf-stage.css` | The React mount: focusable buttons over the books, the dialog around a book in hand, events, fallbacks |
| `shelf-scene.ts` | Renderer, lights, camera, shelf layout, row loading, pointer input, render on demand |
| `handling.ts` | Taking out, putting back, opening, turning: simulation and state |
| `bookcase.ts` | The walnut case, its shelves, and where each book stands |
| `book-spec.ts` | Size and binding of each volume, derived from its id |
| `book-kinematics.ts` | Cross-section of a case-bound book: sewn spine, boards, page curves |
| `book-art.ts` | Cover, spine and jacket artwork (color and roughness/metal layers) |
| `book-rig.ts` | The meshes of one book, re-solved whenever it opens or a page moves |
| `leaf.ts` | A loose leaf in flight between the two stacks |
| `page-art.ts` | The four printed pages and the unreadable filler leaves |
| `occlusion.ts` | Ambient light reaching into each shelf and between books |
| `pbr-textures.ts` | Procedural walnut, book cloth, paper and page-edge maps |
| `focus.ts` | Depth of field while a book is in the hand; skipped while all books are shelved |

## On the page

Layout. Books are dealt onto shelves a fixed width apart, as many shelves as the
list needs, and the stage element is given the height of the whole case so the
page scrolls natively. One meter is 1100 CSS pixels (990 on narrow screens).

One canvas for any number of books. The canvas covers the visible part of the
stage plus a margin and moves only when scrolling nears its edge. The camera
uses an off-axis frustum that maps stage pixels onto the plane of the spines,
so the shelf stays registered with the page while the eye stays level with the
middle of the window: upper shelves are seen from below, lower ones from above.
Rows near the window get their books built a few milliseconds at a time; rows
far from it are released. With 400 books on 15 shelves about 110 are live.

In the hand. Taking a book moves the same canvas into a modal `<dialog>` that
fills the window, so the book can leave the case, the page behind cannot be
scrolled or reached, and focus is held. When the book is back and at rest the
canvas returns to the page. The key light's shadow map is cached and redrawn
only when something moves.

Access. Every book has a real `<button>` laid over it (`Inspect <title> by
<author>`). Focus tips the book as hover does; Enter takes it; focus moves to
the action button; Arrow keys turn spreads; Escape returns the book and focus
goes back to its button. `Read text` shows the notes as ordinary text, and the
same text is always present for screen readers. Search, category filters and
the covers view are the page's own and unchanged. `portfolio:open-book` is
answered with `portfolio:book-opened`, including the refusal for an unknown id.

Fallbacks. If WebGL cannot start, or the context is lost, `onUnavailable`
switches the page back to the DOM shelf and the earlier reader. Leaving the
section, an empty search and unmounting dispose every geometry, texture and
render target and drop the context.

Quality tiers. Phones and machines with four cores or fewer get the low tier:
fewer pixels (2.4 against 5.6 million), a smaller shadow map, lower anisotropy
and no depth of field; a dark veil over the case stands in for it. Shelved books
keep small canvases (spine at 0.65 scale, boards at a quarter, roughness layers
at half of those) and are redrawn at full size when pointed at or taken.

Reduced motion. Every motion runs at forty times its pace, so a book or page
is in its end position almost at once, and hover does not tip a book.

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

Motion. Frames are captured at fixed intervals from the lab with a manual clock
and laid out as contact sheets. A separate reviewer that sees only images, never
the code, lists what still reads as computer-generated; the list is worked
through and the frames captured again.

Behavior. A headless-Chrome script drives the real page against a mocked API
with 120 synthetic books and asserts: a named button per book; search, empty
state and category filter; the keyboard path out, open, turn, back, with focus
return; the agent events; `Read text`; `Ask`; release on leaving and rebuild on
return; the covers view; forced context loss; no WebGL; reduced motion; and a
touch phone viewport (tap out, tap open, turn, tap away, no page scroll under
the book, no sideways overflow).

Measured on an Apple M5 Pro in headless Chrome, 120 books, 1440 by 900 at 2x:
nothing is drawn while idle; scrolling, taking out, opening, turning, riffling
and returning hold 60 frames a second, apart from one frame of about 33 ms at
the click that takes a book, when the canvas is resized to the window. At rest the scene
is about 1450 draw calls and 220 thousand triangles, with an estimated 90 MB of
GPU textures. The phone tier at 390 by 844 was measured on the same machine only;
it has not been run on a phone.

## Assets and provenance

Nothing was downloaded. All textures are generated at runtime
(`pbr-textures.ts`, `book-art.ts`, `page-art.ts`); the bay is built in code;
fonts are `@fontsource` packages already in the project's dependencies. No
image, model or texture files are added to the repository. Blender was not used.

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
  that could hold stale book shadows. Ambient light inside each shelf is an
  analytic term per fragment that responds when a book leaves.
- Books are separate meshes, not instanced, and their art is drawn to canvases,
  not packed into atlases or KTX2: each book has its own size, rounding and
  artwork, and only the rows near the window exist at any time.
- The shelf no longer stands one book of each row face-out, and the brass
  range labels of the DOM shelf are not reproduced.
