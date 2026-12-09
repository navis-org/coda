# Eye Check — plan

A card for fast verdicts on a list of neuroglancer scenes, asked for by SEAM
(`~/Github/SEAM/docs/handoffs/coda-eye-check.md`, 2026-12-08). An agent writes an item file, packs
it into a link, the user opens the link and judges every item from the keyboard, and the verdicts
go back as a CSV or inside the Share Workflow link.

Decisions (user, 2026-12-08):

- **Two cards, one wire.** Eye Check emits a **Dataset** that plugs into the existing Neuroglancer
  card's Dataset socket. No new input on `out.neuroglancer`. Fallback if this fights the viewer: a
  `Scene` input. Try the Dataset route first.
- **Only free letters.** No key neuroglancer or Spelunker binds is taken from them. Each button
  shows its key, e.g. `Belongs to blue (Q)`.
- **Pack: `seam`.** Node type `seam:eyeCheck`.
- **No backup of its own.** Verdicts follow Coda's usual rules for links and autosave. The guide
  says what happens in each case.

## How it fits together

```
[Eye Check] --Dataset--> [Neuroglancer]
     |
     +--Verdicts (table)
```

The link opens straight into the dashboard: two cells, the list on the left (1 column) and the
viewer on the right (2 columns). `DashboardLayout.open: true` in the graph does this.

### The Dataset carries the scene

As built (phase 2): `DatasetValue.viewerScene` (a state, a camera, and what the camera is for),
one shared source for every carried scene (`data/neuroglancer/carriedScene.ts`), and
`out.neuroglancer` showing that scene instead of a published one. How the card treats it —
selections as content, no `datasetId`, the camera as neuroglancer's own scales, the camera held
until its scene arrives — is [viewers-neuroglancer.md](viewers-neuroglancer.md), "A scene carried
on the dataset".

- **Moving between items is in place, with `prefetch: false` in every scene** (Phase 0 results:
  in place with prefetch on was the slow arm). Every item's scene has the same layer list, so
  `inPlaceChanges` finds a whole in-place change every time; in place also applies with the
  pointer inside the frame, which a navigation must wait out.
- **Back to the start camera** is a counter in `cameraFor` (phase 2), not a module signal.

## The item file, version 1

The handoff's shape is kept. The format, field by field, is in the agent guide,
[eye-check.md](eye-check.md); the design behind its rules:

- **Every layer an item names must be in `base`**, so the layer list never changes between items.
  There is one exception for convenience: a `points` layer missing from `base` is added as a local
  annotation layer. A missing segmentation layer is refused in a sentence naming the item and the
  layer, since the card cannot guess its source.
- **A layer in `base` that an item does not name** is shown empty for that item. That needs
  `ignoreNullVisibleSet: false` on every segmentation layer, which the card writes: neuroglancer's
  default draws *every* segment in the cross-sections when a layer's selection is empty (phase 0
  screenshot). It is a real case: 44 of the Aedes items have a layer the other 18 lack.
- **`hidden`** layers get their segments only while hidden layers are shown. That is a segments
  change, so it also applies in place.
- **Ids are strings** in the file, the params and every export, checked with `isSegmentId`. A
  number where an id belongs is refused, never converted (invariant 8).
- **`key` on a choice** is optional. Left out, choices take the free letters in order. A key not in
  the free pool is refused.
- **`"scene": {…}`** (a full state per item) is the slow path. Its camera is lifted out like any
  other. Where its layer list matches the previous item's it still goes in place; otherwise it
  navigates.
- **`version`** other than 1 is refused in a sentence, so an agent's stale format fails loudly.
- **Blind checks:** the card shows only what the file gives, and there are no score fields.

## The card

`seam:eyeCheck`, `cheap`, `category: 'utility'`, body `ui/seam/EyeCheckBody.tsx`. Built like
Review Orphans: the cursor and the verdicts are params the body writes, and `evaluate` only reshapes
them into outputs (no fetch, invariant 2/6).

**Params** (all `advanced` + `internal`, all data, not presentational):

| param | kind | what |
|---|---|---|
| `items` | string | The item file as JSON text. The normal case: the whole check travels in the link. |
| `itemsUrl` | string | Where `items` was loaded from, if anywhere (`https://`, `gh://`, `gs://`). |
| `item` | string | The cursor: the current item's id. |
| `showHidden` | bool | Whether `hidden` layers are drawn. |
| `recentre` | int | How many times **Back to start** was pressed; part of `cameraFor`, so each press sends the item's camera again. |
| `verdicts` | string | **The stable shape, below.** |

**Items from a URL or a file.** A shared graph fetches nothing without a press (persistence.md,
"What a shared graph runs is nothing"). So a URL is loaded by a button naming the host, and a
dropped file is read the same way. Both write the text into `items`, after which the check is
the same as an inline one. The agent's normal route is inline.

**Outputs:** `Dataset` (to the Neuroglancer card) and `Verdicts`, a table with one row per item in
file order: `item` (str), `verdict` (str, empty if none), `note`, `at`, `seconds`. The CSV is this
table written out, from the same function.

**Verdict storage, the contract SEAM reads back:** node type `seam:eyeCheck`, param `verdicts`, a
JSON string, printed and pinned in [eye-check.md](eye-check.md) ("Reading the verdicts back";
`eyeCheckGuide.test.ts` checks the card writes exactly what it prints). Two facts the guide leaves
out: the time not yet attached to a verdict lives only in the card, and a record of another
`version` is read as empty, never misread.

**The list:** a row per item (id, caption, verdict, a mark for a note), progress `23 / 62`, a
"first without a verdict" button, the current row highlighted and kept in view by setting the
list's own `scrollTop` (`scrollIntoView` also scrolled the canvas card, taking the question and the
answers out of view; `useRowWindow` assumes rows of one height, and a caption makes them differ).
Choice buttons under the question, each with its key. A note field. Download CSV and Copy CSV.
A key legend.

**Undo (`U`)** takes back the last verdict given while the card is on screen and moves the cursor
to that item; Ctrl+Z steps through verdicts and notes too. Cursor moves are `unrecorded` (Phase 3
results).

## Keys

Measured against the vendored bundle (`ui/default_input_event_bindings.js` and
`vendor/neuroglancer-keybinds.json`):

- neuroglancer binds bare `A B H L N O S V X`, `E R Z` in the views, digits (toggle layer), arrows,
  `, .`, `[ ]`, Space, `\`, Escape, and Shift with every letter.
- Spelunker adds `C F M`.
- Coda binds bare `D F H I M P` in its own document. `J` and `K` are Coda's only with a review card
  or a CAVE card open.

That leaves **`G J K Q T U W Y`** free in both, and `D I P` free in the frame only.

Non-letter keys, read the same way: neuroglancer leaves `Enter - = ; '` unbound globally (Enter
and `-` are bound only inside its annotation-number tool). Coda binds Enter only with Ctrl/⌘ and
none of the others bare (it does bind Space, Tab, `/`, Backspace, `§`, Esc). So **`Enter - = ; '`
are free in both too.** Checked from the binding tables, which are data in both programs; the
presses themselves are checked by the phase 3 probe.

Map:

| key | action |
|---|---|
| `Q W T Y G` | the choices, in order (five at most by default) |
| `J` / `K` | next / previous item |
| `U` | undo the last verdict |
| `Enter` | open the note; `Enter` saves, `Esc` leaves |

Show/hide `hidden` layers, back to the start camera and copy CSV are **buttons only** (user,
2026-12-08): no free letter is left for them, and non-letter keys were declined. Keys are by
position (`code`), as the review keys are, so on a German layout `KeyY` is the key printed `Z`. The buttons name the US key (`codeKeys`, the shortcuts dialog's spelling); naming the
key the reader's layout prints (`navigator.keyboard.getLayoutMap`, Chrome) is **not built**.

The card claims its codes through `FrameKeysMessage.eyeCheck`; who gets a press is `ui/cardKeys.ts`
([ui-shell.md](ui-shell.md), "A third listener: card keys"). The codes are in `frameMessage.ts`
beside `REVIEW_KEY_CODES`, the rows in `shortcuts.ts`.

## What happens to verdicts, and the guide

Coda's usual rules for a document; the cases are in [eye-check.md](eye-check.md) ("What happens to
the reader's verdicts"). The guide is `docs/eye-check.md`, not `recipes.md`: a "recipe" is already
a Coda feature (a clipboard fragment with slots). Its printed JSON, a link made by its own Python
and its verdict record are pinned by `src/packs/seam/eyeCheckGuide.test.ts`. A reply in SEAM's
`docs/handoffs/` is a write to another repo, so it is asked for first.

## Phases

After each phase: 2× /simplify and 2× /code-review high, without pausing (standing instruction).

0. **Measure before building.** Done 2026-12-08; see "Phase 0 results".
1. **Format, headless** (`src/packs/seam/eyeCheck.ts` and test). Done 2026-12-08, with the camera
   split (`NgCamera`, `sceneCamera`, `withoutCamera`) and `isNumberList`/`isPositive` in
   `scene.ts`, and `EYE_CHECK_CHOICE_CODES` in `frameMessage.ts`. Parse and validate v1, refusals
   in sentences, the legacy `scene` path, the per-item scene builder (same layer list every item),
   the verdict codec, the CSV writer, the fingerprint.
2. **The Dataset carrier.** Done 2026-12-08: `DatasetValue.viewerScene`, the shared
   `carriedScene.ts` source, `buildScene`'s `keepSceneSelections`, `frameFraming`, the scales on
   `FrameSetViewMessage`; how the card treats a carried scene is viewers-neuroglancer.md ("A scene
   carried on the dataset"). Not there: **the card's own Layout, Layers and Sections still apply**,
   as to a published scene, so the workflow sets the Neuroglancer card's `layout`; **the Link opens
   at the scene's own framing**, not the item's; under `Layers: neurons only` a carried scene keeps
   every segmentation and local-points layer. Results under "Phase 2 results".
3. **The node and the body.** Done 2026-12-08. `seam:eyeCheck` (`eyeCheckNode.ts`; `inferOutputs`
   registers the carried source; `Dataset` is `carriedSceneDataset(fingerprint, name, scene,
   camera, cameraFor, zoomFor)`, `cameraFor` = item id + "back to start" counter, now required;
   `zoomFor` added after first use, see "First use"),
   `EyeCheckBody.tsx`, the keys, CSV download and copy, URL load on a press, file drop and paste,
   the glyph. Results under "Phase 3 results".
4. **The guide and help.** Done 2026-12-08: `docs/eye-check.md` (pinned by
   `eyeCheckGuide.test.ts`, which caught the guide's first example naming one layer in both
   `segments` and `hidden`, and a field order the card does not write), the help page
   `src/packs/seam/help/eyeCheck.md`, `seeAlso` groups, viewers-neuroglancer.md ("A scene carried
   on the dataset"), and two CLAUDE.md rules (card keys through `ui/cardKeys.ts`; `setParams` is
   always an undo step). Link sizes re-measured with the guide's own Python and the workflow as it
   ships; the guide has the figures.
5. **Done when** (the handoff's own test). Done 2026-12-08, `pnpm probe:eye-check`; results under
   "Phase 5 results".

## Phase 0 results (2026-12-08)

Scratch probes, not committed: Coda's own `neuroglancer.html` opened at top level on a dev server
(it takes the card's messages from itself, as `probe-ng-chunks` does), the converted Aedes check,
a CAVE token from `~/.cloudvolume/secrets`. Reads only. Chrome 158, Apple GPU. A move is finished
when every layer's visible chunks are in, a mesh layer has asked for a chunk per segment it shows,
and the counters have changed at least once since the move. Two traps on the way, both of which
read as findings: graphene's 2D graph layer (`SliceViewPanelChunkedGraphLayer`) never reports its
chunks complete although every request finishes (518 of 518 `leaves_many`), so "all chunks in" never
comes; and right after a move the counters still describe the previous item, which was complete,
so a move "finished" in 1 ms. Interleaving the two arms in one browser also misled (each arm pays
for the other's cache and queue), so the arms below are separate fresh browsers on the same 16 items
(e02–e17), then back to e02–e04.

| arm | first visit (median) | going back (median) |
|---|---|---|
| in place | 2.5 s | 3.4 s |
| navigation (`#!`, layers rebuilt) | 1.2 s | 0.22 s |
| in place, `prefetch: false` | **1.3 s** | **0.22 s** |
| navigation, `prefetch: false` | 1.4 s | 0.22 s |
| in place, memory limits ×4 | 2.9 s | 0.21 s |
| in place, no sections in 3D | 3.1 s | 2.6 s |

- **In place keeps every layer object, and each item shows exactly its own segments**, all 62
  items' layers and points included.
- **Prefetch is the cost of moving in place.** The slice view prefetches by a velocity estimate
  (`getPrefetchChunkOffsets(this.velocityEstimator, …)`), and a jump between items is read as
  fast motion: in place fetched 700–1,500 EM requests a move, at every level from 32 to 1024 nm,
  against about 150 at 32–64 nm for a navigation, which starts with fresh layers. The extra EM then
  pushed the meshes out of the default memory budget, which is why going back refetched the same
  manifests (×4 memory fixes that half alone). `prefetch: false` fixes both.
- **Prefetch off only around the jump** (the frame turns `enablePrefetch` off, moves, and back on
  once settled) was measured in phase 2: equal within noise, not built.
- **This may be the review cards' "EM does not fill in" too** (`probe-ng-chunks`): they move the
  camera by the same `coda:ng-set-view`. Not tested here.
- **Outdated roots draw.** 89 of the check's 176 roots are not the latest (chunkedgraph
  `is_latest_roots`), and every item drew its meshes.
- **Not yet seen:** the orange orphan in the 2D panel in two screenshots, though the target draws.
  The orphans are small (0.05 µm³), so it may be off the section; check by eye in phase 2.
- **Size.** The converted check is 23 kB of JSON (`base` 0.9 kB, 354 characters an item), and the
  whole workflow packs into a **4,552-character `#!c1.` link**: 1,087 for one item, then about 57 an
  item, so roughly 150 items in 10 kB. The old form was 141 kB of Spelunker links. The old items'
  extra fields (`size_um3`, `via`) were dropped: they stay with the agent (blind checks).

Scratch files (`/private/tmp/claude-501/s/182035036225/scratchpad/eye/`): `convert.py` (Aedes →
v1), `aedes-v1.json`, `probe-eye-netlog.mjs` (the arms: `--arms inplace|navigation|alternate`,
`--prefetch off`, `--memory big`, `--slices off`, `--netlog`), and the run logs.

## Phase 2 results (2026-12-08)

Scratch probe `probe-eye-carried.mjs` (same folder as phase 0's), the real code path at frame
level: the frame page imports `eyeCheck.ts` and `scene.ts` from the dev server, builds every
item's scene with `parseEyeCheck` → `itemScene` → `buildScene({ keepSceneSelections: true })`, opens item 1
through `sceneUrl`, and moves with `inPlaceChanges` → `coda:ng-set-segments` plus
`coda:ng-set-view` with the item's scales; 2 s of looking after each settle. The converted Aedes
check, 16 items, then back to three. Chrome 158.

| arm | first visit (median) | going back (median) |
|---|---|---|
| `prefetch: false` in the scene (as built) | 1.44 s | 0.21 s |
| prefetch on, off only for each jump | 1.29 s | 0.23 s |

- Every move a whole in-place change; every layer object kept; each item exactly its own segments;
  the camera at the item's position **and** scales.
- **The two prefetch arms are equal within noise.** Version 1 keeps `prefetch: false` in the scene.
  If readers miss prefetch while scrolling through an item, the alternative is measured and costs
  nothing: the frame turns `chunkQueueManager.enablePrefetch` off for a set-view and back on once
  the item has settled — which would also be the general fix for the review cards (unmeasured).
- **The orange orphan draws in 2D** (screenshots of e03, e06). Phase 0's missing orphan was not
  the viewer's.
- **New, cosmetic:** graphene's own status line stacks "Hid N segment(s)." for each layer whose
  root left the visible set (N is the root's supervoxel count), for 2 s after each move
  (`datasource/graphene/frontend.js`, `visibleSegmentsChanged`). Not Eye Check's: any in-place
  update on a graphene layer shows it, the review cards' included. Follow-up, if it bothers a reader:
  the frame could close the messages it caused.

## Phase 3 results (2026-12-08)

In-app probe `probe-eye-card.mjs` (scratch, as phase 0's): Eye Check → Neuroglancer built through
the store, the converted Aedes check, keys pressed **in the frame**. Q and W judge and move on,
J/K move, U takes back; every move ~0.7 s to the item's segments and camera, every layer object
kept (in place). Also driven on a dashboard (`probe-eye-dash.mjs`; a file-form dashboard must go
through `deserializeGraph`). The Link opens in **Spelunker** (`CarriedSceneSource.peekDataset`'s
`viewerSite`): the neuroglancer demo refuses `graphene://middleauth+`.

What the reviews changed, worth knowing before touching it:

- **One key registry, `ui/cardKeys.ts`**, for the review cards, Eye Check and the hand pick (`J`).
  Built first as a copy of `reviewKeys.ts`, it let the kind that mounted first take every shared
  letter (an Eye Check `U` marked a merge row Ignore; a `J` over a segment both picked and moved
  on). A press goes to the one card that reads it, else to `pickingNode`'s; a card reads per its
  own `keyOf` (an Eye Check only the letters its file's answers took). One card may hold two kinds
  (a review card's keys *and* its pick), so "newest surface" is per kind. A pinned, expanded or
  selected node that is not such a card stands for the one card wired straight into it — the reader
  works in the Neuroglancer card. The guards (tour, menu, a dialog other than the card's own
  `.viewer-surface` overlay) now cover the pick too.
- **A move is `setParam`, never `setParams`**: only `setParam` honours `unrecorded`, so a move by
  `setParams` was an undo step each. A verdict (with its move) is one `setParams`, one step.
- **Enter leaves a focused control alone** (`entersControl`, in Coda and in the frame alike); the
  note field owns Esc (`data-owns-escape`) and is bound to its item; `U`'s list is per node, kept
  while any surface is mounted, and takes back the verdict only — never a note written since.
- **The camera waits for its scene** (`linkShows`, memoised per carried scene): every segment the
  item lists and its local annotations, in the node's link. Containment for segments, since the
  card adds wired neurons — so an item listing a subset of the last one's segments and no points of
  its own can still get its camera a run early. A held navigation is released when the URL comes
  back to the scene shown, or the camera waited for a scene change that was not coming.

Left, by design or for later:

- The frame claims all five choice letters while any Eye Check is open, used or not (the
  `eyeCheck` flag); a two-answer check still takes `G` from neuroglancer. Sending the used codes
  instead is the fix if it bites.
- Larger reworks the reviews named, not built: the camera sent with its scene update (would retire
  `linkShows`); "back to start" as a module signal rather than a param re-running two nodes; the
  frame's claim as a list of codes; hashing long string params in `core/hash.ts` (the item file is
  hashed whole on every graph change, ~2.6 ms per MB measured).
- Buttons name the US key; `getLayoutMap` is not built.

## Phase 5 results (2026-12-08)

The handoff's "Done when", as one probe: `pnpm probe:eye-check --url <dev server>`
(`scripts/probe-eye-check.mjs`, with `scripts/probe-eye-check.py` running the Python
`docs/eye-check.md` prints, read out of the document at run time). Reads only; needs a CAVE token.

- SEAM's Aedes dense eye items (`~/Github/SEAM/data/aedes/dense/eye/items.json`), converted to v1
  (`probe-eye-check.py convert`, test-data preparation, not part of the guide), made into one
  **4,595-character link** (at `http://localhost:5179/`, one character longer than
  `https://coda.science/`; the guide's figure then, 4,594) by the guide's
  `coda_link(eye_check_workflow(...))`.
- Opened in a fresh Chrome profile: **the dashboard by itself**, Eye Check beside the viewer.
- **All 62 items answered with keys pressed in the frame** (Q W T Y in turn), nothing clicked;
  after each, the next item's segments and camera in the frame, **every layer object kept** (61
  moves in place). Per move, to the item's segments and camera: **median 737 ms, slowest 792 ms** (749 and 775 on a second run); with its points and the card's cursor checked too, 733 and 749.
- **Download CSV** gave `dense-eye-1_dense-eye-1-verdicts.csv`; **Share workflow → In the link**
  gave a link of about 5,600 characters (the check plus its verdicts; the recorded times vary it from run to run).
- **The guide's Python read the same 62 verdicts back from both**, equal to what was pressed.
  Chrome 158, Apple GPU.

Follow-up: once SEAM's helper writes item file v1, drop `probe-eye-check.py convert` (which
writes the Aedes check's own question and answers) and point `--items` at SEAM's v1 file.

## First use (user, 2026-12-08)

- **The layer bar is on in the workflow** (`showLayerBar: true` on the Neuroglancer card, the
  guide's JSON and Python, and SEAM's reply), so the reader can switch a layer off to see past it.
  `eyeCheckGuide.test.ts` holds it.
- **A progress strip** under the card's head: a cell per item, grey until answered, then the
  answer's colour (`seriesColor` by the choice's place in the file, the chart palette's own); each
  answer button carries that colour as a swatch; the current item outlined; a click goes there.
  Modelled on the strip of an earlier one-page check. **Answers are capped at 8** (was 9; user,
  2026-12-08): `MAX_CHOICES` is the palette's `MAX_SERIES`, since a ninth answer would be the
  achromatic residual, grey like an unanswered cell. Guide and SEAM's reply updated.
- **`Reset zoom`** (inspector, off by default). Off, a move sends the item's position and keeps the
  reader's zoom: `CarriedScene.zoomFor` names what the zoom is for, and the viewer
  (`focusZoomFor`) sends the scales only when that changes or to a document without them. Eye Check
  sets it per press of Back to start when off, per item when on. The probe now sets its own zoom
  after the first item and checks it survives all 61 moves (median 740 ms per move).
  From the second review pass: the tags carry the check's fingerprint, so a second check in the
  same viewer opens at its own zoom; ticking the box moves nothing until the next item (the tag is
  adopted in place); a merge patch (a per-item `scene` changing only layers) keeps the zoom, a full
  navigation sends it again. Also fixed there: switching the layer bar while the frame owed a
  report numbered the patch past it, so the report was ignored and the camera stalled; the patch
  now repeats the awaited number.
- **Added segments go on a move** (user, 2026-12-08): a segment the reader double-clicked in stayed
  on every later item, since the frame keeps a pick the card has not seen (`keepUnseenChanges`) and
  a carried scene never records one. `CarriedScene.selectionFor` names what the segments are for,
  per item by default; on a new one the viewer sends the item's segments with `replace: true`.
  `Keep added segments` (inspector, off) tags per check instead. The probe adds a segment on the
  second item, and the next move must settle on that item's segments exactly: with the fix off it
  never does (measured). Not on the first item, where the frame reads what it was told from
  neuroglancer's own fragment, which already lists the pick, so it went even without the fix.
- **An answer naming a colour is that colour** (user, 2026-12-09): with "Which coloured object does
  the orange piece belong to?" and answers Blue, Green, Purple, …, colouring by place made Green
  orange and Purple teal. A choice may now name its colour (`colour`, one of the palette's eight by
  name); else a label naming exactly one takes it; the rest take colours nothing in the question or
  the answers names (`chooseColours`). `eyeCheck.test.ts` holds each name to its slot's hue.

## Not in scope

Sending verdicts to a server (if ever, a per-card opt-in, off by default); editing the segmentation;
several questions per item (the verdict record is per item, so a second question would be a second
key beside `verdict`); several readers; building the workflow through coda-mcp.
