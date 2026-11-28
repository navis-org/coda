# The published pages

The overview, tutorial, node guide, dataset guide, the MCP page, the changelog and the pack guides —
extra vite entries that ship beside the app.

## The overview page

A **fourth** vite entry — `overview.html` at the root, `src/overview/{main.ts,overview.css}` —
and the front door of the documents that ship beside the app. The set reads in one order: this
one is what Coda *is*, the field guide is how it works, the node guide is what each node does,
and the dataset guide is which connectome to point it at. Somebody deciding whether to open the
editor at all reads this and nothing else.

Same construction as the other two: plain TypeScript, no React and no store import, importing
nothing from `src/ui` but `theme.css`. Verify with `pnpm build` — `overview-*.js` is **0.8 kB
raw / 0.46 kB gzipped**, its CSS is 30 kB (nearly all of it `theme.css`;
the analyses section cost 1.3 kB of it), and
`dist/overview.html` must reference no `main-*` chunk. If it ever does, something reached into
`src/ui` past the stylesheet.

The **dashboard** section sits directly after the editor thesis, because it is the same claim
turned round: having said the canvas is the document, it says you do not have to look at it. Its
figure is the arrangement the "Build a Dashboard" tour ends on — Explore top left, the selection
as a table below, Neuroglancer down the right at full height — so the page and the tour show one
composition rather than two. The figure is hand-placed with `grid-template` rather than the app's
auto-flow: it is a picture of a layout, and one that had to be reasoned about to draw would be the
wrong kind of copy of the thing it illustrates. Its neuroglancer panel takes the same literal
black the tutorial's does, and its viewBox is **landscape**, because the cell it fills is — a
portrait one under `slice` crops the arbours off at the top, which reads as a mistake rather than
as a close-up.

The **analyses** section sits between the editor thesis and the dashboard, because the thesis
shows *that* nodes compose and this shows *what they compose into*: partners, clustering by
shape, clustering by connectivity, and influence/paths. Four cards, each a vertical chain of
node **chips** with the value between them named and typed.

**A grid, not a carousel** — the shape that was asked for and the shape that was built are
different. Tabs would be the first state this page's script has ever held, and three of four
chains would be behind a click for a reader who is still deciding whether to open the editor;
they would also repeat the stage figure directly above them four times over. A chip is a node
card reduced to its **header**, reading the same `--cat-head` / `--cat-ink` pair out of
`theme.css` that the real card and the mock cards above already read, so a chip cannot advertise
a colour the editor stopped drawing. The connector between two chips carries all three socket
channels — colour (`--sock` off `data-fam`), shape (`data-shape`) and the port's own visible
label — because a wire with only the colour fails exactly the readers the socket vocabulary
exists for.

Two things it forced, both found in a browser and neither visible to the suite. **A ring
socket's border is its colour and its fill is the hole**, which `.sock[data-shape='ring']` swaps;
the rule blending a socket's rim into the card's surface was written flat and therefore painted
every ring invisible — `Connections`, `Vectors` and `Tree` all drew as a faint grey circle on a
coloured wire, which reads as a rendering artefact rather than as a socket. Its arm is separate
now. And **`.sock--inline` returns the socket to `position: static`, which costs the diamond its
rotation**, the transform that centred it having also turned it; `.ports__cell` two figures away
already carried the same restoration.

Its icon is the **dendrogram bracket out of `glyphs.ts`** — `cluster.linkage`'s own drawing
rather than a fifth icon set — restroked from that table's 1.6 to this page's 2, which is the one
thing a section icon does not share with a node's glyph.

**Its script is a scroll reveal and a theme read, and that is the whole of it.** The page has no
camera and no pinned canvas — the field guide already owns that idiom, and repeating it here
would make the front door the longest of the three to get through. Every figure is static markup
in the app's own vocabulary: node cards with typed sockets, the Connections panel, a scatter
feeding a neuroglancer frame, two exported code cells, the assistant's plan, a share link.

**The sections are peers, so they are not numbered.** The field guide numbers its chapters
because it is a sequence read front to back; an overview's highlights are a set, and `01 / 02 /
03` down the side of one would be a structural device encoding something untrue. What they carry
instead is an **icon**, and three of the seven are `<use>`d straight out of the shapes in
`src/ui/Icons.tsx` — Connections' branch, the assistant's robot head, Share's box-with-an-arrow
— so the page and the toolbar draw the same glyph. They are **achromatic** on the same rule
`CodaMark` follows: every hue on this page already means a socket type, and a coloured section
icon would read as a typed port rather than as chrome.

The icon sits *before* the heading with `align-items: flex-start`, not `center`. Two of the
titles wrap to three lines at the default width, and a centred icon on one of those floats
halfway down the block beside nothing in particular.

### What the page claims, and what checks it

`overview.test.ts` exists because a static document is not a route: nothing in the app fails when
it goes stale, and this one had **already drifted before it shipped** — the mock-up it was built
from listed CAVE as "in progress" and CATMAID as "planned", months after both had landed. So two
claims are asserted against the registry rather than against a snapshot:

- **Every backend with a name, and every non-synthetic dataset family, must appear in the text.**
  A fourth backend or a seventh neuPrint dataset is then a failing test rather than a page that
  quietly under-reports what Coda reads. Both were confirmed by mutation.
- **The node count is a floor** (`100+ nodes`), compared against `listableNodeDefs().length`.
  A floor rather than an exact count, so adding a node does not fail a test that is about the
  page being *wrong*.
- **Every chip in the analyses section names a real node, and says its category.** Each carries
  `data-node`, and the label and the `data-cat` are both checked against the registry — the
  second because `theme.css` colours the chip from it, so a recategorised node leaves a chip in
  the wrong colour on a page whose whole chromatic vocabulary is that colour meaning something.
  Both arms confirmed by mutation. The count is asserted too: the chips are matched with a
  pattern rather than parsed, so one written with its attributes in another order is invisible to
  the test and zero chips would otherwise pass everything.

The test flattens the markup before matching, because the typography and the prose disagree about
how to spell a hyphen — `FIB-19` in the dataset card and `FIB&#8209;19` in the sentence beside it
are the same dataset to a reader and two strings to `toContain`.

**What is deliberately not asserted is the layout.** jsdom performs no layout, so the geometry,
the reveal and the mock widgets have the standing the tutorial's do: driven by hand.

### Two things the theme forced

**The wires in the canvas figure take their colour from CSS, never a `stroke` attribute.** A
presentation attribute does not resolve `var()`, so `stroke="var(--socket-dataset)"` comes out
black with nothing failing — the trap `tutorial/main.ts` records hitting from the other
direction. The paths carry `data-fam` and the stylesheet colours them.

**The syntax palette in the two code figures is per-mode, and it had to be.** Those are 11.5px
glyphs, so the floor is 4.5:1 rather than the 3:1 a mark gets, and the socket hues fail exactly
where a light-theme reader reads them: `--socket-dataset` is **2.67:1** on the light panel.
Measured against `--surface-1` in each mode — light `#0a7a52` 5.08, `#1f63b4` 5.69, `#4a3aa7`
8.12, `#6d6b66` 5.05; dark `#199e70` 5.27, `#3987e5` 4.93, `#9085e9` 5.74, `#898781` 4.99. Same
reasoning and the same three-block shape as theme.css's own `--status-warn`.

The neuroglancer figure's blacks and EM greys are the one place a literal is right: neuroglancer
renders on black whatever theme Coda is in, which is also why `out.neuroglancer` resolves its
segment colours in dark mode regardless. The orange in it is that dark-mode Matrix hue, so the
lassoed points and the segments they became are the same colour on screen.

Three entry points, all through `import.meta.env.BASE_URL`: the toolbar's `? ▾` (first of the
three, ahead of both guides), the start page's credits row, and the README.
`startPage.test.tsx` covers the two in-app ones.

## The tutorial page

A second vite entry — `tutorial.html` at the root, `src/tutorial/{main.ts,tutorial.css}` — built
into `dist/` alongside the app and published to GitHub Pages with it. Ten chapters. The first six
share one pinned canvas that builds a real pipeline as you read — `Hemibrain → Find Neurons →
Connectivity → Filter → Group By → Bar Chart` — then Explore Dataset/Neuron Profile, neuPrint, the keyboard and
saving get their own set-pieces.

**It imports nothing from the app but `theme.css`, and that one import is the whole design.** The
page draws node cards, sockets, wires and a run ring in plain CSS rather than mounting React Flow —
so a tutorial about what a Dataset socket looks like cannot disagree with the editor about it, while
costing none of React, sigma or three. Verify with `pnpm build`: `tutorial-*.js` should stay around
4 kB and `dist/tutorial.html` should reference no `main-*` chunk. If it ever does, something reached
into `src/ui` beyond the stylesheet.

**Naming both entries in `build.rollupOptions.input` is what keeps it.** Vite otherwise treats
`index.html` as the only root and drops the second page silently — it builds green and 404s in
production.

**The palette is used semantically, never decoratively.** Green means Dataset, blue means
Table/Neurons, orange means Matrix/Network, on the page exactly as on the canvas — including inline
in running text (`.ty--dataset` and friends). That is the entire chromatic vocabulary; everything
else is the warm neutral the canvas already is. Chips go through `--chip-1..8` rather than literal
hex, so they re-resolve on a theme switch like the real ones.

**Hidden-until-scrolled states are gated on a `js` class the script claims on `<html>`, and the
script is wrapped in a try/catch that gives it back.** Found by running the page under jsdom, which
has no `matchMedia`: the script threw on line one, and because `.rise` carried `opacity: 0`
unconditionally, _every section of the page stayed invisible_. A static page is a fine failure; a
blank one is not.

**Chapter 3 is the one the camera cannot serve.** It is about the _execution model_, and Run,
Auto-run and the per-node ▶ are toolbar and header chrome rather than things in the world the
camera pans over. So that chapter dims the canvas and draws the toolbar cluster and a card header
large over it, with a pulsing ring on the two controls. The frame is deliberately identical to
chapter 2's, so the canvas does not move under the overlay.

**The camera is given a box to fit, never a zoom level.** `FRAMES` names a world rectangle per
chapter and `camera()` solves for scale, so the framing holds at any viewport instead of being
tuned against one. `FRAMES_NARROW` is a genuinely different composition rather than the same one
smaller — a phone stage is about a third of a desktop one, and the desktop frames put the card text
under legibility there, so the narrow set holds fewer cards each and the anatomy callouts stand
down. Chapter 6's wide shot is deliberately illegible: the cards are texture and the point is the
shape of the chain.

**Wire colours go through `style.stroke`, not `setAttribute('stroke', …)`.** A presentation
attribute does not resolve `var()`, so the wires come out black with nothing failing.

**Socket positions are walked through `offsetParent`, not measured.** The world carries a
`scale()`, so a bounding rect would be in screen pixels and would change with the camera;
`offsetLeft`/`offsetTop` stay in world units. Same distinction as the auto-layout note above, for
the same reason.

**The run ring is sized explicitly.** `inset: -6px` on an `<svg>` is over-constrained, so
`right`/`bottom` are dropped and it renders at its 300×150 intrinsic size — the same trap
`NodeRunRing.tsx` documents, hit again here.

**Sticky becomes block flow under 980px.** A sticky grid item can only stick within its own row, so
the stacked mobile layout would scroll the canvas away the moment the prose began.

Three entry points, all through `import.meta.env.BASE_URL` since `base` is `'./'`: the start page's
credits row, the toolbar's `? ▾`, and the README. Its outro links on to the node guide, which is the
reference half of the pair. **`Docs` on the welcome screen is this page**, not
the repository's `docs/` folder — that folder is written for someone extending Coda, and the link is
read by someone who has just opened it. `startPage.test.tsx` covers both in-app ones; a second vite
entry has no route for anything else to catch going missing.

The page itself has no test. jsdom does no layout, so the camera, the pinned stage and the wires
are exactly the class of thing it cannot see; what was checked by hand is that it runs clean under
jsdom across five viewport widths with every chapter resolving. Same standing as the WebGL viewers.

## The dataset guide

A **fifth** vite entry — `datasets.html` at the root, `src/datasetguide/`. It answers the one
question the other three do not: *which connectome*. Linked from `? ▸ Documentation` beside the
other documents, and from the Workflow Wizard's first question, which is where somebody meets the
thirteen dataset names with nothing to choose between them.

### It has no client renderer, and that is the whole design

The node guide draws its grid in the browser and splices a static index in at build time, because
it has a search box and 102 tiles. This page has a card per dataset, no filter and no state, so
the split would buy nothing — and the static half is the half that matters. `render.ts` builds the
entire document body and `vite/renderedPages.ts` splices it into `datasets.html` in place of
`<!--@dataset-guide-->`; `main.ts` carries the stylesheet and the stored-theme read, and is the
whole of the client script. Measured: **76 kB of HTML, 0.28 kB of JS, 19 kB of CSS** (nearly all
of it `theme.css`), and `dist/datasets.html` references no `main-*` chunk.

The reason is [seo.md](seo.md)'s: a page whose content arrives with the script is a page most
crawlers never read, and "which fly connectome should I use" is asked of a search box and of a
language model in roughly equal measure. Both get the whole document.

### The content is a table, and three of its fields are a deliberate second spelling

`src/datasetguide/datasets.ts` is the page. Every entry carries prose, specs, strengths, caveats,
repositories and citations that exist nowhere else — `DatasetFamily.description` and `.guide` are
a card's one-liner and a card's tooltip, written for somebody who has already picked.

It also repeats three fields off the family table — `label`, `backend`, `glyph` — because the
page **cannot import `nodes/lib/datasetFamilies.ts`**: that module reaches
`data/catmaid/registry.ts` for `L1_CATMAID_SOURCE_ID`, which constructs a `CatmaidSource`, and
`tableOps` for `aggColumnName`. The node guide's answer to the same problem is an SSR server that
loads the registry in Node (660 kB, ~250 ms per build); that is the right trade for 102 nodes
drawn from 102 definitions and the wrong one for three fields on a dozen rows. So the copy is
made and `datasetGuide.test.ts` pins it, which is `anatomy.test.ts`' arrangement exactly — a
hand-written document whose every borrowed value is held against the source it depicts.

The properties there are what catch a dataset added next month: every family is listed **or
declared in `EXCLUDED`**, every entry names a family, no key is in both, the three borrowed
fields agree, and **a family the family table marks `starter: false` is in the `historical` tier
here** — so a recommendation cannot outlive the thing it recommends. The converse is deliberately
not asserted: a dataset can be a poor starting point for reasons the family table does not record.

### The specimen tabs are CSS, because the page has no script to hang them on

The comparison table filters to **All / Fly / Fly larva / Mouse**, and the strip behind that is a
radio group plus a `:has()` rule — no JavaScript, which is what lets the page keep the property
the section above is about. The inputs are real and visually hidden, each label is a `for=` pill,
and one generated rule per clade hides the rows of every other. Keyboard behaviour, focus and the
radio role are the browser's own.

Five decisions, and four of them are silent when wrong:

- **`:has()` rather than a stamped attribute**, inverting `editor.css`' rule on purpose: that one
  exists where something in React *can* stamp an attribute, and nothing here can. The sibling
  combinator (`~`) is supported further back and would also work, at the cost of putting the
  inputs outside the element that carries `role="radiogroup"` — which leaves the radios with no
  accessible group name. `@supports not selector(:has(*))` withdraws the strip instead, since a
  tab that does nothing is worse than no tab.
- **The filter rules are generated** from `CLADES` into a `<style>` beside the strip, not written
  into `datasetguide.css`. Hand-written they would be the fourth place a clade id is spelled and
  the one nothing would catch.
- **The default is All**, so the no-CSS, no-JS and crawler views are the whole table.
- **The inputs are hidden with the clip pattern**, never `display: none` or `visibility: hidden`
  — both take the control out of the tab order. That is `canvas-interaction.md`'s add-menu trap reached from
  the other side: there a closed surface had to be *unmounted* so its buttons left the tab order;
  here a control has to stay in it while leaving the page.
- **A clade is a field, not a substring of `specs.specimen`.** That cell is prose ("Adult male
  Drosophila", "First-instar Drosophila larva"), and a tab whose membership is decided by a
  match on it loses a dataset the day somebody rewords a cell. `render.ts` draws only the clades
  that have a row, and none at all below two — so a zebrafish dataset gets a tab by being given a
  clade.

`pnpm probe:dataset-tabs` is the browser half, at 1440/900/412: each tab shows exactly the rows
it counts, All shows every row, a hidden radio still takes focus, and the document is never wider
than the viewport. jsdom can see none of it — it matches no `:has()` selector and answers `null`
for `offsetParent` on everything — so `datasetGuide.test.ts` pins the strings (a tab per clade, a
generated rule per tab, a `data-clade` per row, exactly one `checked`) and the probe pins the
behaviour. **Its first run failed on its own arithmetic**: the rows are static html, so waiting
for one let a measurement through before any CSS had applied, and the unstyled table — with no
`overflow-x` container around it — read as 613px of document in a 412px viewport. It waits on a
computed style the stylesheet is the only source of now.

### Leaving a dataset out is a declaration, not an omission

`Demo Data` is the synthetic connectome generated in the browser, and it has no row in the
comparison table: no specimen, no resolution, nothing to cite, so its row would be six cells of
"n/a" beside one real claim. It is still the answer to "I have no token yet", so it is not simply
deleted — `EXCLUDED` carries the key, a `why`, and the `footnote` that is drawn under the table
instead.

That shape exists so the test can ask the question in the strong direction: a family that is
neither listed nor excluded **fails**, which means dropping one from the guide has to be typed
out with a reason rather than achieved by nobody noticing.

### The masthead's count is hand-written and therefore pinned

`datasets.html` opens by saying how many datasets Coda preconfigures, in words, and no build step
can derive that — the file is markup spliced *into*, not generated. So `datasetGuide.test.ts`
reads the file and holds the numeral against `DATASET_GUIDE.length` through `numberWord`. It
earned its place immediately: the first draft said "thirteen" for a set of twelve, and the count
then moved again when Demo Data left. A page that opens by misreporting its own contents is both
invisible in review and the first thing a reader checks.

### Ordered by recommendation, which is not how anything else orders them

Three tiers — start here, reach for these, superseded but still cited — and within a tier, the
array's own order. Not the family table's grouping, which is by backend because the New menu is;
a reader who does not know which dataset to use is not asking which backend serves it.

### No colour carries information

A card's accent is its backend, and the four tokens are `theme.css`' own
(`--cat-dataset`, `--cat-dataset-cave`, `--cat-dataset-catmaid`, `--cat-dataset-mock`) — mapped
onto `--cat` in `datasetguide.css` because `theme.css` gives `[data-backend]` only `--cat-head`
and `--cat-ink`, which is what a node *card* reads. Strengths and caveats are told apart by their
heading and by a `+` / `−` marker, never by a red/green pair: that would be the page's only new
hue and would fail the same colourblind gate `src/style/colors.ts` records.

### What is still open

The entries carry `// TODO(facts)` markers wherever a number or a reference was not verifiable
from inside this repository, and `datasets.html` carries a visible **Draft** note that goes with
them. Every DOI that is there came from something already committed —
`data/neuprint/__fixtures__/datasets.json`, `data/cave/spec.ts`, `src/help/nodes/*.md`.


## The node guide

A **third** vite entry — `nodes.html` at the root, `src/nodeguide/{main.ts,data.ts,nodeguide.css}`
— and the reference half of a pair whose other half is the field guide. That one is read once,
front to back, and teaches the model; this one is come back to with a node in mind. Same
construction: plain TypeScript, no React, importing nothing from `src/ui` but `theme.css`.

A grid of every listable node grouped by where it sits in a pipeline, a search that dims
everything it does not match, and a detail pane that renders the node's paragraph, its sockets,
its settings and **the card it draws on the canvas**, built the way the editor builds one.

**Nothing on the page names a node.** Tiles, preview cards, socket shapes, settings, defaults,
category counts and the examples cross-reference are all read off the real `NodeDefinition`s. A
node added next month gets a correct entry without anybody opening `src/nodeguide`. The two
strings that are not derived are `description` and the new **`guide`** — two or three sentences,
required, and `nodeGuide.test.ts` fails a node that ships without one or whose `guide` merely
repeats its `description`.

### How a static page reads the registry, and why not the two obvious ways

**Importing `src/nodes` into the page costs 660 kB (211 kB gzipped)**, plus elkjs and the Draco
decoder, on a page whose whole point is that it is 5 kB. Measured, not estimated — the registry
drags in `src/core`, `src/data` and, through the neuroglancer node, a corner of `src/ui`.

**Committing a generated JSON** with a golden test to catch staleness — the idiom
`src/export/__fixtures__` already uses — works, and pays for a file in the repo that has to be
regenerated by hand and reviewed in every diff that touches a node definition.

So `vite/nodeGuideData.ts` loads it **at build time**: `ssrLoadModule('/src/nodeguide/data.ts')`
runs the extraction in Node through Vite's own TypeScript pipeline, and the result is inlined as
`virtual:node-guide-data`. ~250 ms, once per build. Nothing is committed and nothing can drift.

Dev and build take different servers, and that is not an oversight: `configureServer` hands over
the running one, so editing a node definition updates the guide on reload; a production build has
none, so one is created for the length of the call with `configFile: false` — loading this config
from inside itself would recurse. Nothing in `src/nodes` uses the `@` alias, which is checked and
is why `data.ts` imports by relative path. `handleHotUpdate` invalidates the virtual module on any
change under `src/nodes`, `src/core` or `src/examples`, or dev would keep serving whatever the
registry said when the page first loaded — the one failure that would make this worse than a
committed file.

Verify with `pnpm build`: `nodes-*.js` is **225.1 kB (54.7 kB gzipped)**, almost all of it the
inlined registry, so the page's own logic is a few kB of that; `dist/nodes.html` must reference no
`main-*` chunk. (Earlier figures here said ~86 kB, then 198.8 kB, then 230.4; the registry keeps
growing and shrinking under it, and each number was re-measured rather than reasoned forward.)

**The page is not a 5 kB document and has not been one since the registry dump landed**, which is
worth saying because the sentence above still calls 660 kB unaffordable and both are true. The
whole entry costs **423 kB raw / 100.1 kB gzipped** — `nodes.html` 128.0/28.5, `nodes-*.js`
225.1/54.7, `nodes-*.css` 37.9/8.0, the shared `glyphs-*.js` 32.6/8.9 — against the field guide's
43.8/10.5 plus 4.4 kB of script. What survives from the 5 kB argument is the *rule*, not the number: the page must import
nothing from `src/nodes`, `src/core` or `src/ui` beyond the glyph table, and the check for that is
the chunk list rather than a byte count.

### "Open in a workflow": a link that names a node, not a graph

Every entry carries a link that opens a real workflow with that node in it — in the detail pane as
a button, and in the static index as a sentence. The graph is **built by the app on arrival**, from
`src/wizard/demo.ts` — which is where it lives because that is what it is made of: the plans are
a projection of `everyCombination`, the start is `resolveOption`, and the whole search is over
the wizard's own answer space. The link carries a node type and a plan, and no payload at all.
`useShareLink` reaches it through a dynamic `import()`, on the pattern `ui/export.ts` and
`ZooGate` follow, so the builder and its two memos are a 2.2 kB chunk nobody who never opens a
demo link pays for.

**Three ways to do this, and the sizes decided it.** Packing each workflow into a `c1.` share
fragment and putting *that* in the link was the obvious version and was measured first: 37 packed
graphs came to 36.9 kB raw / **27.7 kB gzipped**, base64 being almost incompressible, and at all
102 nodes roughly 100 kB / 75 kB. Most of it would have landed in the appendix — the half of this
page a crawler and a language model actually read — as a thousand characters of noise between every
paragraph and the next, about four times the section's gzipped weight. Inlining the graphs as
*plain JSON* and packing in the browser was much better (81.3 kB raw but **6.6 kB gzipped**, since
37 wizard graphs are nearly the same text) and still put a payload in a document whose point is
prose. Naming the node instead costs **+15.0 kB raw / +1.55 kB gzipped** on `nodes.html` and
+8.0/+1.17 on `nodes-*.js`: 2.7 kB gzipped for 102 openable workflows.

The link is also the only one of the three a reader can *read*:
`#!demo://core.filterTable/mock.opticlobe/partners/table/0` — node, dataset, analysis, viewer, and
which pass of the wiring search won. See [persistence.md](persistence.md) for the grammar and
`src/wizard/demo.ts` for why the plan is in the link rather than derived on the click.

**A few demos are written by hand, and the link says so by carrying no plan.** The search asks
what a node type-checks in, never what it is *for*, and for a node that transforms something those
differ — it found Select Neurons a workflow in which it selected the list its own skeletons were
fetched with. `wizard/curated.ts` holds a workflow per such type, `demoGraph` asks it before any
plan or search, `demoPlan` does not search for one, and the guide writes a bare `demo://<type>`
for them (`isCurated`). They arrive through `demoGraph`, so `demo.test.ts` holds them to the
inference checks every demo meets and `placeGuards.test.ts` sweeps them for overlap alongside the
searched ones; `curated.test.ts` adds the one the search failed, running each and refusing an
empty focus card.

**The synthetic dataset card carries a dismissable hint**, docked to it the way the wizard docks
its three stage hints: *the data here is synthetic — swap this card for a real connectome and run
the same chain against it*. It is on the demos and not on the wizard's own Demo Data workflows,
because there the dataset was **asked for** — the dialog offered every connectome and this is the
answer somebody gave — where a demo link hands synthetic data to somebody who clicked "Open in a
workflow" on Filter Table. Dismissal is `localStorage` keyed on the hint's text (see
[canvas-editing.md](canvas-editing.md)), so it is read once and then gone from all 102. A hint's box is its card's
width and a dataset card is among the narrowest on the canvas, which is what set the length: the
first draft wrapped to six lines under it.

**A demo starts with a structured search, not the wizard's first answer.** That is `browse`
wherever a source has a neuron index — an Explore card that opens with nothing ticked, which is
right in the dialog and wrong here: the Paths demo opened on two empty cards, auto-run fired, and
the first thing on screen was a red "No neuronIds in the incoming Sources table". A demo is looked
at before it is touched, so it wants the start that produces rows on its own.

**The search runs here, at build time.** `guideData()` calls `demoPlans()`, which is another
~250 ms on top of the registry dump's own ~250 ms. That is not an optimisation: scoring a demo means
running `inferGraph` over candidate graphs whose dataset nodes belong to every backend, and
`inferOutputs` on a dataset node *peeks* — so doing it on a click fired project listings at two
CATMAID servers and a datastack listing at CAVE, and opened a Connections dialog demanding a token
over a workflow about filtering a table. Seen in a browser; jsdom reaches none of it.

**The wiring is scored, not reasoned about.** Half the ports a demo has to fill are declared
`any` — Mirror, Transform, Stack Neurons, For Each, Select One — and `any` says nothing about what
a node wants: a first-compatible rule handed Mirror the neuron table, and its demo opened saying
it takes skeletons, meshes or points. So `bestAppend` (`src/wizard/demo.ts`) builds candidates and
keeps the arrangement with the fewest inference issues, and the viewer on the end is chosen from
the node's **inferred** output type, never its declared one.

**Optional ports compose, until one node's do not.** The wiring pass fills every input port that
has a compatible source, which is right for `neuron.connectivity`'s `neurons` and `labels` — a
second wire there adds something. `core.embed`'s three inputs are *alternatives*: a score matrix, a
feature table and a k-NN table are three ways of arriving at one k-NN graph, so all three were wired
from the same neuron table and the demo opened on the node's own refusal, `Features and Neighbours
are both wired`. `PortDef.exclusiveGroup` is what a node says it with and `append` skips a group
already claimed, first wired winning, which is declaration order. Two things about the shape: the
node still keeps its **own** refusal message rather than the builder silencing it, because a second
wire made by hand deserves a sentence naming the port to disconnect; and `demo.test.ts` asks it of
**every** node rather than of this one, since a rule tested where it was found is a rule the second
case escapes.

**The "Seen in" chips are chips, not links, and that is a repair.** They were `<a href="./index.html">`
— every one of them, on every node — from the commit that added this page, when they named the four
bundled example graphs the start page listed. The examples became wizard analyses, whose names appear
on no surface in the app, and the link went on pointing at a page where the word it carried does not
exist. `nodeGuide.test.ts` asserted the names were derived correctly and never that they resolved to
anything, which is why nothing caught it.

### "Reading a card": the annotated pair at the top

Everything else on the page answers *which node do I want*. Nothing answered **what are all these
little buttons** — and a card carries eleven of them: a run badge, `▶`, `⤢`, `⇥`, `?`, `☰`, `▾`, a
cache clause, an edge-set button, a `… N more` line and a selection row. Each has a `title`, which
is a fine answer to "what is *this* one" and no answer at all to "what is on a card", because a
tooltip is only read by somebody who already suspected the control was there.

So the page opens with two real cards wired together — a neuPrint dataset feeding an Explore
Dataset — with eighteen parts boxed, a leader to each, and a note that opens on hover.
`src/nodeguide/anatomy.ts` is the markup and the table; `src/nodeguide/anatomyStage.ts` is the
geometry.

**Two cards, because the chrome is not the same on every card.** An edge set and a cache age exist
only on a dataset node; `⤢`, `⇥` and `?` appear only on a node with a result to open and a document
to open beside it. Which card carries which callout follows from that, and the two run states are
picked to make the controls honest: the dataset is `✓` and its `▶` is drawn at the disabled 0.4
opacity a card really uses for *Already up to date*, while Explore is `!` and its `▶ ⤢ ⇥` carry the
`--surface-3` chip a stale card really gives them. Getting that pair the other way round would have
meant drawing a live-looking Run on a node with nothing to do.

**Hand-written, like the socket legend and unlike everything else here.** `main.ts` names no node,
no socket and no parameter. This section names two, and it is the same exception `LEGEND` already
is: a *lesson* rather than an inventory. A figure generated from whatever two nodes sorted first
would draw whichever chrome those two happened to carry, which is the one thing this section may
not leave to chance. What *is* derived is the run-state table — `STATE_GLYPH` / `STATE_TEXT`, in the
app's own order, so a state added to the scheduler appears here rather than leaving the guide one
glyph short.

**Spliced in at build time, on the appendix's route** (`<!--@node-anatomy-->`, the second marker
`vite/nodeGuideData.ts` handles). Not for weight — the module would cost about a kilobyte in the
page — but because the notes are *content*: they are the paragraph that says what a Coda card is,
and rendering them after load would put them in the shipped file nowhere. That decision also fixes
the fallback: the notes are ordinary text in the document, and the stylesheet folds them into hover
panels only under `.js` and above its own breakpoint, so a phone, a reader with no script and a
crawler all get the same words as a numbered list under two stacked cards.

**Labels are authored, boxes and the wire are measured.** Where a label goes is a composition, so
the eighteen coordinates are typed into the table. Where a *box* goes is a fact about an element,
and a rectangle typed out beside a label drifts the first time a font falls back or a card grows a
row — silently, pointing an inch below the button it names. So every box and every leader endpoint
comes from `getBoundingClientRect`, re-taken on a resize and once more when the web fonts land; the
wire's `d` is generated from its two sockets, with React Flow's own cubic. Three things this cost:

- **The box lives in the item's coordinate space and the measurement in the stage's.** The box is a
  child of its callout so that hovering the label can light it with a selector rather than a third
  class toggle — and a positioned callout is then the box's containing block. That subtraction was
  missing first, and eighteen boxes drew in the wrong place while every leader was correct.
- **A hover panel is `visibility: hidden`, not absent, so it still takes part in layout.** One
  hanging off the right of a right-hand label made the *document* 1130px wide in a 1024px viewport —
  at every width, invisibly, with a sideways scrollbar traceable to nothing on screen. `NOTE_W` and
  a per-callout `data-notex` hang each panel from whichever end keeps it on the stage.
- **The breakpoint is asked of the stylesheet rather than restated.** `anatomyStage.ts` reads
  `display` off the leader canvas instead of repeating the media query in a `matchMedia` string:
  the labels are positioned by CSS and the lines by that file, so a disagreement between the two
  numbers leaves labels scattered round two cards with nothing pointing at anything.

**Two boxes, because two things want different widths.** The canvas (`.anat__canvas`) is the page's
own column — the same width as the node grid below it, so the section shares the document's left and
right edge rather than sitting in a narrower one of its own. The stage inside it is the fixed px
world every label is placed in, centred there and **never stretched**: `--x` and `--y` are authored
against exactly that box, so widening it would move every label away from the part it names. The
extra width goes to the canvas, which is the one part of this figure that still means something when
it is empty. Nor does the stage *scale* — it stands down to the list below 1060px instead. A leader
pointing at a 14px button has to be authored against a fixed geometry, and scaling a 10.5px mono
label down to fit a phone makes a figure *about small controls* unreadable rather than smaller. The
breakpoint sits above 940 plus two gutters with room to spare, since the gutter is a `clamp` on
`vw` and "just fits" would be a coincidence of one viewport rather than a property.

**It also repaired the preview card's header.** `.node__head` was a 16% tint of the category
colour — what the editor's card looked like when this page was written and has not looked like
since. `theme.css` declares `--cat-head` / `--cat-ink` once, listing the stylesheets that read it,
and this file was the fifth copy that comment warns about. A section about *reading* a card cannot
be the one place a header is the wrong colour, so the guide's card now reads the pair off its own
`data-cat` like every other surface.

Cost: `dist/nodes.html` 106.2 → 128.1 kB raw and 24.0 → 28.5 kB gzipped, `nodes-*.css` +9.0/+1.5,
`nodes-*.js` +2.8/+1.2 for the geometry pass — **+7.2 kB gzipped** for the section.

`anatomy.test.ts` pins what a table can pin: every callout points at a part and every marked part
has a callout, the notes are sentences rather than captions, every run state is named, no two
labels share a coordinate (checked with an estimated wrapped height, which is the collision that
happened twice while this was being arranged), and — the one that matters most — **every glyph and
`title` the figure draws still appears in `CodaNodeView.tsx`, `DatasetBody.tsx`, `CacheAge.tsx` and
`ExploreBody.tsx`**. The figure is a *copy* of the editor's chrome, so a renamed button leaves a
guide confidently describing a control that no longer says that, and nothing breaks.

The arrangement is `pnpm probe:node-anatomy`, in a browser at four widths: the document never wider
than the viewport, the canvas sharing the node grid's own content edges, every box landing on its
part, no two rendered labels overlapping, every hover panel inside the stage, the wire ending on both
sockets, and — below the breakpoint — every note visible with the figure stood down. jsdom performs no layout, so every one of those is zero against
zero there.

### The static index at the foot of the page

Everything above is drawn *after load*, and what the tiles carry is a **label** — a node's
paragraph enters the DOM only when somebody clicks its tile. So the page's actual substance was in
the shipped file nowhere, which is invisible to every crawler that does not run scripts.
`src/nodeguide/appendix.ts` renders it as static markup, spliced into `nodes.html` at build time in
place of a `<!--@node-appendix-->` marker, through the same SSR server `nodeGuideData` already runs
the registry dump on. It is deliberately **visible** content rather than something hidden for a
crawler, and `SECTIONS`/`CAT_LABEL` moved to `src/nodeguide/sections.ts` so the grid and the index
cannot disagree about which section a node is in. Cost: `dist/nodes.html` 5.4 kB → 87.8 kB raw,
2.1 kB → 22.2 kB gzipped, with `nodes-*.js` unchanged — which is the number to re-check after any
edit here, since importing `appendix.ts` from `main.ts` would land the whole registry in the page.
(128.0 kB / 28.5 kB now, with a demo link per entry and the anatomy figure above it.)
See [seo.md](seo.md).

### Smaller decisions, each of which was wrong first

- **`virtual.d.ts` types the module `unknown` and `main.ts` asserts.** A top-level `import type`
  makes that file a _module_, at which point `declare module` is read as an augmentation of a
  module that does not exist; an `import type` inside the block, and an inline
  `import('./data').GuideData`, leave the export `any` or trip `consistent-type-imports`. Nothing
  is lost, because `nodeGuide.test.ts` calls `guideData()` directly and checks the shape there.
- **Filtering dims in place and never removes a tile.** The grid is a map of the whole registry,
  so a search that reflowed it would throw away the one thing worth looking at — where in a
  pipeline the answer sits.
- **Workflow names are not in the search haystack, and that was measured.** One bundled example
  was called `Build an adjacency matrix from two searches`, so including them had a search for
  `matrix` light every node in that graph — the dataset, both Find Neurons, the heatmap — beside
  the five that genuinely carry one. A graph lends its title to every node in it. The examples
  have since been replaced by the wizard's workflows, which are *shorter* names on *more* nodes
  (`How they connect to each other` covers every node of every combination in that arm), so the
  finding holds with more force than when it was measured.
- **An enum's default prints its option's _label_.** The app's picker says `downstream (outputs)`
  where the stored value is `outputs`, and a guide naming the other one describes a control that
  is not on screen. Where `options` is a _function_ of the resolved input types (Filter's operator
  list is dtype-aware) there is no answer without a graph, so it says `depends on the input`
  rather than printing whichever option happens to be first.
- **`internal` params are dropped and `advanced` ones are kept.** A nonce or a pager is machinery
  a widget writes — the same exclusion the card's `… N more` counter makes. An advanced param is a
  real setting that happens to live in the inspector, and a guide is exactly where somebody finds
  out it exists. The preview card reproduces that split, so ROI Viewer and Neuroglancer correctly draw
  with no param band at all and a `… 8 more` line.
- **Help text is a disclosure, not a second line.** Printing every `help` inline reads well on
  Filter and turns the Network Viewer's pane into a wall of 33 settings. The dotted underline is
  what stops a row with help looking identical to one without.
- **The page does _not_ pin `data-theme="dark"`, unlike the field guide.** A reference kept open
  beside the editor is the wrong half of the pair to be stubborn about, so it follows
  `prefers-colour-scheme` exactly as the app does.
- **The preview's sockets are clipped, and that is faithful.** An expanded card on the real canvas
  clips its handles into half-discs against `.coda-node`'s `overflow: hidden`; only a _folded_ one
  shows them whole. The legend beside the pane draws whole pips, which is where the shapes are
  learned.

Four entry points, all through `import.meta.env.BASE_URL`: the toolbar's `? ▾` beside Field Guide,
the start page's credits row, the **node browser's footer** — the one surface where somebody is
already choosing a node and may not know what it does — and the README plus a link from the field
guide's outro. `startPage.test.tsx` and `nodeBrowser.test.tsx` cover the three in-app ones; a
third vite entry has no route for anything else to catch going missing.

The page itself has no test, on the tutorial's standing and for the same reason. What _was_ driven,
by playwright against the dev server: both themes at 1440px and a 420px phone stage, no console
errors, no sideways body scroll, the preview card correct for a 33-setting node and for a text
note, the help disclosure opening, and a search dimming 44 of 49 tiles without moving one.

### The inspector shows a table as text, not as a table

`.inspector__viewer` is **320 × 300** — the smallest surface a viewer is drawn on, smaller than a
card. It drew whatever the node's `pageSize` said, which on an annotation table is 100 rows across
60 columns: six thousand cells laid out per change of selection, of which about forty are visible,
behind a sideways scrollbar.

`ValuePreview.summary` replaces that with `TableSummary` — **one line per column, carrying its
name, its type and the first row's value**. The same information turned ninety degrees, and the
whole schema fits where three columns did. It is a *schema readout with an example* rather than a
sample of the data: what somebody selecting a node mid-pipeline wants to know is which columns
arrived and what a value looks like, and reading the table itself is the Table node's job and the
overlay's.

Deliberately **no `<table>`**: no intrinsic-width pass over every cell, no sticky header per
column, no horizontal scroll container — ordinary block layout in a narrow column, which is what a
narrow column is for.

Two intermediate versions are worth recording, because each was a smaller idea than the one that
worked. First a **row cap sized to the box** (25 rows, from 300px at ~19px a row). Then **one
row** — better, because the box was never the constraint, the panel's *job* was. Both were still a
table: the one-row version was reported back as *"the table still reads 1–1 of 58,340"*, which is
the point — a table shrunk is a table, and the panel was never the place for one.

Only the fallback table branch honours `summary`. A node with a viewer of its own — a scatter, a
heatmap, a profile — keeps it, since those already draw something sized to their box.

### The freeze was React's dev instrumentation, not the table

**React 19's dev build serialises changed props into Chrome's performance timeline, and does it
with `JSON.stringify` on primitive arrays with no length cap.** `logComponentRender` fires on every
render whose props differ from the previous one, deep-diffs old against new
(`addObjectDiffToProperties`), and for each changed key calls `addValueToProperties` **twice** —
once for the removed value and once for the added one. A Coda `TableValue` is an object of one
array per column, so handing one to a component costs a full JSON serialisation of the whole
table, twice, whenever its identity changes.

Measured on a real annotation base — 58,340 rows over 60 columns — that is **five seconds of CPU
and 1.5 GB of transient allocation** per selection, reclaimed over the following fifteen seconds.
It reads as the tab freezing. `addValueToProperties` (72.5%) and `logComponentRender` (21.8%) were
94% of a heap profile of it.

Three things about it are worth keeping, because each one sent the search somewhere else first:

- **It fires only where props *changed* on a component that stayed mounted.** Alternating between
  two nodes holding big tables triggers it; alternating between a Text note and a table node does
  not, because the result section unmounts and there is no previous props object to diff against.
  That asymmetry looks like a fact about tables and is a fact about React's reconciler.
- **Shrinking what was *drawn* could never have helped**, which is why capping the inspector to 25
  rows, then to one row, then replacing the table with `TableSummary` all changed nothing: the
  cost is in *passing* the table as a prop, and `<TableSummary table={table} />` passes exactly the
  same object. Three fixes aimed at rendering, and rendering was never it.
- **jsdom has no `console.timeStamp`**, so `supportsUserTiming` is false and none of this
  machinery runs under vitest. Four rounds of harness — settled heap, peak heap, realistic
  distinct strings, whole-app render — measured 4 ms and a flat heap while a browser was spending
  five seconds and a gigabyte. A headless measurement that cannot reach the code path is not a
  negative result.

`reactTracksOff()` in `vite.config.ts` switches it off by making that gate false, injected
`head-prepend` so it runs before `react-dom` initialises. **Dev server only** — the production
build of `react-dom` contains none of this machinery, so the deployed app never had the problem.
What it costs is React's own track in a performance recording; `localStorage['coda.reactTracks']
= '1'` and a reload gets it back.

The deeper reading is that **megabyte-scale values as React props are a hazard in this app**, not
because React re-renders on them but because its dev tooling reads them. Nothing here does that
today beyond the viewers, which need the data they draw; a component that wants only a *fact*
about a table should take the fact.

## The MCP page

A **fifth** entry — `mcp.html` at the root, `src/mcppage/{main.ts,mcppage.css}` — and the one
document about a way into Coda that starts somewhere else entirely: an MCP client builds the
workflow and hands back a link. `docs/mcp.md` is the seam's engineering record; this page is what
a user is told, and the two are written for different readers.

**Why a page rather than a paragraph.** Four surfaces advertise the server — the README, the
assistant drawer, the Connections dialog's AI tab and the overview's AI section — and each of them
is one sentence long, because none of them is a place to put a hostname, a per-client setup
procedure and an argument about what is stored. One destination means **the endpoint is written
down twice in this repository**: on this page and in `README.md`. A moved endpoint is then two
edits and not six, and `mcpPage.test.ts` pins that every URL *on the page* is the same one — the
failure to expect is a half-edited host, where the prose and the config snippet disagree and both
look right in isolation.

**`src/mcppage/`, not `src/mcp/`.** That directory is the headless contract the server imports,
inside the lint boundary (invariant 1); a page entry importing `theme.css` from it would fail the
boundary rule, and on the way there would put a stylesheet into `vite.mcp.config.ts`'s bundle.
The awkward directory name is the cheapest possible marker that these are two different things.

**The stylesheet is `overview.css`'s idiom copied, not imported.** Per-page CSS is the standing
precedent here — `tutorial.css` and `overview.css` already carry their own `.hero`, `.rise`,
`.cta` and `.colophon` — and importing one page's sheet into another drags 1,500 lines of node
cards, analysis chains and dashboard figures into a document that draws none of them. What is
shared is `theme.css`, as everywhere, plus the four measured `--code-*` values, which are copied
with the contrast note that justifies them.

**Almost nothing on it is checkable from here.** The tool names, their descriptions and the short
link's shape are the server's, in another repository, and asserting them against a snapshot would
pin this page to whatever that repository looked like on the day. So the tripwires are the two
things the page says about *itself*: one endpoint wherever it names one, and its own entry script.
What the page claims was checked against the live server by hand when it was written — an
`initialize` and a `tools/list` over curl, and a 404 from `/coda-mcp/w/<id>` confirming where short
links live.

**It stops at two sections, and the cut is the design.** A tool-by-tool list and a section on what
the server stores were both written and both removed: a reader here is deciding whether to paste a
URL into their client, and neither question is one they have yet. The server's own README carries
both for anybody who does. What survives from them is one clause in the hero — *authors and checks,
never runs* — and the sentence under "You get a link" saying the workflow opens where the
credentials already are, because those two are the ones somebody would otherwise have to assume.

`vite/seo.ts` gets the page with `sources: ['mcp.html', 'src/mcppage/']` and **deliberately not**
`src/mcp/`: a change to the contract moves what the server can do, not what this document says
about it, and a `lastmod` off it would report the page as edited on every deploy that touched an
export.

## The changelog

A **sixth** entry — `changelog.html` at the root, `src/changelog/` — plus the What's New card in
the editor, which reads the same table. User-facing: what changed, in words somebody who uses
Coda would use. The commit history is linked from its footer for everything else. It starts at the public launch on
1 September 2026 (the `0.2.0-beta.0` bump, right after analytics and the `coda.science` canonicals
went in); what came before was a prototype nobody outside was using, so it has no entries.

**The table is the page, and it is written by hand.** `entries.ts` is typed data, rendered to
static HTML at build time by `render.ts` for the dataset guide's reason (a crawler gets the whole
document). The commits feed a draft; which changes a reader needs to hear about, and in what
words, is editorial. The grouping follows from that: an entry is an *update* — a batch somebody
would describe in one sentence — dated the day it was written up, and each change under it
carries the day it actually landed. A mock-up grouped by week first, and the question that
killed it was "what determines the grouping?": nothing did. The site deploys on every push, so
there is no release boundary to borrow either.

**`vite/renderedPages.ts` is the dataset guide's plugin, generalised.** Its header had predicted
a third build-time page would be the moment to merge; this was the second of that shape, and a
table of slots cost less than a copy. The node guide's plugin stays apart, its shared module
graph being the part worth keeping separate.

**The timeline is to scale, and the marker walks by section, not by item.** Every mark is placed
by `--t`, its distance from the newest end as a fraction of the span, so the stylesheet lays the
same numbers down the side of the page or across the top on a phone (oldest left). Entries are
dots, changes are ticks on the day they landed, and a busy day stacks its ticks sideways. The
marker interpolates from an entry's date to the next older one as that section crosses a reading
line: the items *inside* an update are ordered by importance, so a marker following them would
jump back and forth. Labels that collide are hidden, the current entry's first; the span is at
least a fortnight, so one entry is not a dot on a bar of nothing.

**A captured image carries its display size, because `srcset="… 2x"` alone does not.** Captures
are taken at twice the density. With only a `2x` candidate a browser on an ordinary screen treats
the plain `src` as the 1x candidate and draws the file at full size — seen in a browser, a panel
at double its size. `render.ts` reads the WebP/PNG header and writes half the pixel size as
`width`/`height`, which also holds the box before the image loads so the page does not grow under
the marker. `changelog.test.ts` checks every such image gets them.

**Images come from `pnpm changelog:shots`.** Each `ChangelogImage.capture` names a demo workflow
and what to do to it (params, expand a node, call a store action, crop); the script drives the dev
server through the store module the app itself uses, so an action named in an entry is the action
the app runs. It is `.mjs` run through `vite-node` so it can import the entries table rather than
keep a second list. Demos run on the synthetic dataset, except one curated on a published dataset
(below), whose capture names the `signIn` it needs — read from the machine the script runs on, never
printed, the profile holding it deleted on exit, the shot skipped without it. Two traps, both declared once in `changelog/images.ts`: a picture *of* the What's New card
would appear as its own entry's thumbnail inside the card it depicts, and it pictures the other
entries' thumbnails — so `depictsCard` keeps it off the card and makes the script take it last.
The card draws a **thumbnail** the script writes beside each capture (`thumbFile`), not the capture
itself: two viewer shots were ~200 kB and ~25 MB of decoded bitmap for two 72×48 tiles. A demo
link carries no params, so a picture that needs one says in its body how to set it.

**Every example is a `demo://` link, and some demos are written by hand.** Audited, the demo search
was right where the node *is* the wizard's end — a Sankey, a Heatmap — and wrong for a node that
transforms something, because it asks what type-checks rather than what the node is for: Select
Neurons selected the very list its skeletons came from, Split Neurons had no rule so everything
went to Rest, Points in Volumes tested synapses against the neurons' own meshes, and four more
were bolted onto unrelated chains. The first fix was changelog-only — hand-written graphs packed
into the link — and it fixed one surface of four, the node guide, the in-app `?` and any typed
link still opening the bad ones. So the hand-written workflows live in `wizard/curated.ts`,
`demoGraph` asks it first, and an entry names the node type: `demo: 'neuron.selectNeurons'`.
See the node guide section above for what that changed there.

**The same move happened a second time, for a node the synthetic dataset cannot show.** Laminar
Profile needs a cortical frame, which only a published dataset has, so its changelog example began
as a packed MICrONS graph in the entry, then as a declaration built into one at render time — and
both reached one surface of four again, while the node guide and `?` opened the search's MICrONS
chain on "latest" with an empty search, which refuses its first Run. It is a curated example now,
on minnie65 pinned to 1822 with three chosen cells: `ExampleSpec.published` says what it needs in
place of the synthetic note, `curated.test.ts` runs only the synthetic examples and checks every
example's params against its nodes' declarations, and the entry names the type.

**Points in Volumes needed the synthetic data fixed first, and the cause was two bugs, not the
obvious one.** Only ~5% of any type's synthetic synapses tested inside any synthetic region. The
arbours did wander past their shells (the steer toward a region's centre was 0.12 against 0.7 of
persistence and 0.55 of jitter — `ARBOR_PULL`, now 0.4), but raising that alone made it *worse*,
1% for T4a: the shells were **wound inward**, so the containment test — which reads "inside" off
the facing of the first surface a ray meets — found the centre of every region outside it. The
generator is wound outward now, and the test itself reads each mesh's winding from its signed
volume (`signedVolume`, `core/values.ts`), since a real region exported inside-out would answer
every point backwards with nothing to say so. And the
synapse routes grew each skeleton from its regions in a different order from the skeleton route,
so synapses sat on a mirror-image arbor the 3D view never drew. With all three fixed, 94–100% of
every type's synapses land in a region; `morphology.test.ts` pins the winding and the placement.

**Who is told what's new (`ui/whatsNew.ts`).** Three answers. A **first visit** announces nothing
and silently records today as seen — the whole history is not news to somebody who never saw the
old behaviour — and fetches no entries at all. A **returning** reader with a *highlighted* update newer than the last one
seen gets the card once, in the feedback nudge's corner, which stands down while it is up.
Anything newer that is not highlighted puts a dot on `?` and waits. Two things that were not
obvious:

- **"Returning" cannot be read off the changelog's own key**, which did not exist before the
  changelog did — everyone who used Coda before it shipped has no record and is not new. It is
  read off the flags earlier visits leave (guides seen, start page dismissed, feedback nudge),
  **once, at module load**: the guides dialog records itself in an effect a moment later, and
  asking after that makes every first visit look like a return. The first visit is *written* in
  the same step. It was written when the entries chunk arrived at first, which left a gap: a
  visit closed in that second kept the guides flag and no date, and the next visit announced the
  entire history.
- **The seen date is one key both surfaces write** (`changelog/seen.ts`, no imports, so the
  static page can afford it). Opening the page clears the editor's dot through the `storage`
  event, and the date **never moves backwards**, so a stale tab closing an old card cannot
  un-see a newer entry.

A visit that arrives by share or demo link shows no card and records nothing, so a returning
reader who followed a link still hears about the update next time. The entries load as their own
chunk after a pause; the editor's first paint carries none of the prose.

**Checked by `changelog.test.ts`:** entries newest first with unique dates, every change dated on
or before its entry, `summary` plain text (the card renders no markup), every named image on
disk with alt text, every demo link naming a registered node *with its plan surviving the parse*
(`parseShareFragment` and `demoGraph` both drop a bad plan without a word, so a typo would open
*some* workflow), and every capture naming nodes, params and store actions that exist. The
timeline's geometry is browser-only, as for the other pages.

## The navigation every page carries

Every documentation page ends with the same block above its footer: **Previous** and **Next**
through the guides, then a row linking every page with the current one marked. A masthead's one
link onward (`→`) is the next page too, or the editor from the last. Both are rendered at build
time (`src/sitenav/render.ts`, through `vite/renderedPages.ts`) from one table,
`src/sitenav/pages.ts`, by two markers naming the page: `<!--@site-nav:<stem>-->` and
`<!--@site-nav-next:<stem>-->`. The styles are `src/sitenav/sitenav.css`, imported by each page's
script and drawn in `theme.css` tokens only.

**Written into each page by hand, the links had drifted** (November 2026): the node guide had no
way on at the bottom, three mastheads' `→` pointed at the *previous* page, and the dataset and
Biophysics guides were reachable only from the app. The same table is `vite/seo.ts`' reading order,
so the Next button and `llms.txt` cannot disagree. The changelog is in the row but is not a step.
`sitenav.test.ts` holds the table to the build's inputs and to every `PackDefinition.guide`, and
each page to carrying its marker above the footer.

## Pack guides

A pack can have a guide of its own: an overview of its field and a worked workflow, for a reader
the node guide only lists the parts to. The first is `biophysics.html`. **Generic over packs**: the
page's two slot markers name the pack (`<!--@pack-guide-head:<pack>-->` in the masthead,
`<!--@pack-guide:<pack>-->` in `main`), `vite/renderedPages.ts` fills any such marker by pattern, and
`src/packguide/render.ts` finds `src/packs/<pack>/guide/guide.md` by glob. So the next pack's guide is
its Markdown, its HTML page carrying those markers, `PackDefinition.guide` (page and title), its
figures in `public/guides/<pack>/` with their shots in `src/packguide/shots.ts`, and the page in
`vite.config.ts`' inputs, `vite/seo.ts`, `knip.jsonc` and `src/sitenav/pages.ts` — all checked by
`src/packguide/render.test.ts` and `src/sitenav/sitenav.test.ts`, and no edit to the renderer.

**Markdown, not a table of TypeScript prose**, because a guide is a long read written in one voice,
and the help's parser (`core/markdown.ts`, extended) already reads it — so the renderer is a dozen
lines of AST to HTML, at build time like the dataset guide. What the guide's Markdown adds:
`> [!DETAIL] Title`, a box for the specialist (a fourth callout tone, so the help overlay draws it
too), framed and always open, so a newcomer can see where to skip; `[text](#pack:type)` to the node
guide; `[text](#!demo://type)` as an Open button into the app; `![caption](file.webp)` from
`public/guides/<pack>/`.

**Diagrams are drawn, screenshots captured.** A figure whose file is an `.svg` is inlined at build
time, so it draws in the page's colours (`currentColor`, the theme's tokens) in either theme, where
an `<img>` could not; a screenshot is a link to itself, which the page's script opens full-screen.
The Biophysics diagrams are written by `pnpm guide:diagrams` (`scripts/guide-diagrams.ts`), their
curves computed — the spike by the solver, the fading by the cable equation — rather than sketched.

**Three ways in**: the `?` menu's Documentation lists the guide of every pack that is *offered*
(`useOfferedGuides`, so a switched-off plugin's guide is not advertised), a pack node's help header
links its pack's guide (`guidedPackOf`), and the Plugins row links it. That row is a `<label>`; a
link inside one does not flip its switch (HTML's activation rule for interactive content), and the
click is stopped as well. One URL helper, `ui/packGuides.ts`.

**Figures come from `pnpm guide:shots`** (`scripts/guide-shots.mjs`, needs `pnpm dev --port 5183`),
the changelog script's construction, from `src/packguide/shots.ts` — one table per pack, held to
the figures its guide shows. A canvas shot is cropped to the cards, the Workflows panel and canvas
tools hidden. An example on a published dataset names its `signIn` (the neuPrint token from
`NEUPRINT_APPLICATION_CREDENTIALS`, reads only). Two findings from taking the Biophysics ones: the
searched `biophys:simulate` demo opened on an empty Find Neurons — no neurons by design — so it is
curated now (`wizard/curated.ts`: hemibrain DA1 PN `754534424`, named by Input IDs because its
painted AIS and axon are anchored to its skeleton, with channel densities swept in a browser until
the axon fired and came back to rest), which fixed the node guide's, the help's and
the changelog's link along with the guide's; and Playback captured at 0 ms is a dark neuron, so a
shot can set a slider (`range`, by its accessible name). A step-by-step guide pictures its workflow
as each step has built it: a shot `keep`s only the named cards of the finished example, so one
curated workflow serves every step; `open` pictures a dialog (`switchOn` first, for a plugin's row),
and a crop scrolls its element into view, a dialog's row being below its fold.

