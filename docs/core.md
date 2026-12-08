# Core mechanics

The scheduler-adjacent rules: caching, auto-run, and reference edges.

## Three caches, and the two controls that clear them

`Invalidate Results` and `Clear Cache`, in the node's context menu and side by side in the
inspector. They are different layers and the difference is not cosmetic:

| | what it holds | keyed by | lives | cleared by |
| --- | --- | --- | --- | --- |
| the scheduler's result cache | what `evaluate` returned | provenance — `hash(type, params, upstream)` | the session | Invalidate Results |
| the table cache (`loadCachedTable` → IndexedDB) | what a *server* returned | what was fetched | a month | Clear Cache, or the dataset card's ⟳ |
| the geometry cache (`geometryCache.ts`) | one neuron's skeleton or mesh | source, dataset, id, and whatever else decides the geometry | the session | Clear Cache |

One node keeps a cache of its own above the seam, and says so: **Connection Compartments** holds its
last fetch per edge-list value (a `WeakMap`, so it goes with the table), only the rows on listed
pairs, so moving `Layout` or `Max snap distance` does not re-fetch a cross product; beside the
fetch it keeps the classification per skeletons value and snap distance, so a `Layout` edit does
not re-classify either. It honours `ctx.refresh`, replays the source's warnings on a hit and
reports its age, the contract every `dataCache` node keeps. It is not below the seam because a
synapse cloud is not reused across nodes the way geometry is, and a cross product held per source
for the session would cost real memory for no second reader. See
[compartments-plan.md](compartments-plan.md).

So does **Neuroglancer**, smaller: the neuron rows for ids double-clicked into its scene that the
input did not describe (`lookupNeurons`, a 1024-entry `LruMap` through `memoPromise`, keyed **per
id** with dataset and annotation key, and asking only for ids nobody has looked up — keyed by the
set, every double-click re-asked for every earlier one, and an upstream filter moving an added id
sent a request per keystroke). A `cheap` node re-runs on every restyle, and the scheduler's
result cache cannot answer a run whose params moved, so without it every restyle re-asked. Not
`loadCachedTable`: a month in IndexedDB is for bulk tables, and this is a handful of ids. It does
not honour `ctx.refresh` — the node declares no `dataCache` — so an answer stays for the session.

And **Find Merge Candidates**, one end at a time (`packs/seam/endMemory.ts`): an end is 6 to 11 s and a
run is tens to hundreds of them, so an entry per *node* loses all of them to anything that moves
the key — a cancel, or an Extend, which moves it by design
([seam-extend-plan.md](seam-extend-plan.md)). Keyed on everything an end's answer depends on,
the other tips of its neuron included; a refused end is not kept; `ctx.refresh` forgets the
run's ends before measuring any, so a Clear Cache stopped half way leaves nothing old behind. It
reports the age of the oldest end behind its answer. A first draft reported none, since a
materialization is a fixed moment — but without an age the card's lifetime menu does nothing,
and `cached 12m ago` is the only lasting sign that a run of a fifth of a second came from memory.
It is the first user of `ByteLru` (`core/lruMap.ts`), the byte-budgeted, read-promoting cache
that three older modules each still write out by hand.

**`ctx.maxAgeMs` came with it**: the lifetime somebody chose on the card, handed to `evaluate`.
The lifetime's backstop (below) runs a node a second time, with `refresh`, when it reports data
older than its lifetime — a table read for most `dataCache` nodes, and for this one every end
again, the ones the first pass had just measured included. A node with a cache of its own reads
the lifetime and leaves out what is too old the first time, so it never reports an age the
backstop would act on. And the backstop asks whether the copy was too old **when the node
started**, not when it finished: a node is not run twice for having taken long.

**The third exists because the first two cannot help each other.** A morphology node's key folds
in its upstream *provenance*, so it re-runs whenever anything about its Neurons input changes —
and re-running means re-downloading. Probed on a 12-neuron scene: widening a type pattern from
`LC4` to `LC4|LC6` asked the source for 21 ids of which 12 had just been fetched, and an upstream
Filter edit that kept every row asked for the same 12 again, byte-identical list and all.

**The graph is not wrong, so the fix is not in the graph.** Re-running is what a changed input
means, and keying a node on the *content* of its input rather than its provenance is exactly what
invariant 4 forbids — it would mean hashing every row of every table on every edit, which is the
cost that rule exists to avoid. What is wasteful is not the re-run; it is the re-download inside
it. So the memo sits below the `DataSource` seam, where the unit is a neuron rather than a node:
the node still re-runs, still asks for the whole list, and the source answers the part it holds.
Nothing about the graph changes — no port, no param, no scheduler rule, nothing in a saved file.

**Holding it is nearly free, and that is a property rather than a hope.** The cache holds the
*same typed arrays* the values hold, so while a scene is live its geometry is referenced by the
result cache anyway and the marginal memory is only for geometry no longer referenced anywhere.
That is safe because the transform nodes copy rather than write through (`transformOps.ts` builds
a `new Float32Array`) — an invariant this depends on, and one `geometryCache.test.ts` pins.

**The key is the caller's to compose, and for meshes it is not just the id.** `chooseLod` picks
one detail level for the whole batch against the triangle budget, so the same body is legitimately
two different meshes and the level goes in the key — which also means growing a set past a budget
boundary re-reads everything, honestly. CAVE's decimation grid is the same story. A skeleton has
no such parameter, so skeletons hit whenever the sets overlap. **Manifests are cached separately**
and are level-*independent*, which is what makes the level decision itself cost nothing.

**Not persistent, deliberately.** Skeletons and meshes are tens to hundreds of megabytes of typed
array, and a structured clone of that on every run has a cost of its own; the pain being fixed is
within-session iteration. `cache.ts` remains the persistent layer, for tables.

**Not a freshness policy either.** A neuPrint body id and a CAVE root id name immutable geometry —
an edit mints a new root id — so there is nothing to go stale. A CATMAID skeleton is live tracing
data and is held on the same terms by decision, which is why `neuron.skeletons` and `neuron.meshes`
declare `dataCache`: Clear Cache is the way back, and `GeometryRequest.onFetched` puts
`cached 12m ago ⟳` in the card's foot so nothing ages silently.

**Only the result cache used to be reachable, and the menu claimed otherwise.** The item read
`Invalidate cache` with a tooltip saying "forcing a re-fetch" — and on a FlyTable node the card
cleared, the node re-ran, and the answer came back in milliseconds with the same 79 MB of rows,
because the table cache is keyed by the ref and kept for a month. A control that looks like it
worked.

**`ctx.refresh` is what crosses the gap.** `Scheduler.clearNodeCache` invalidates the result *and*
arms a flag; `evaluate` reads it and passes it down to whatever fetches. Session state, never the
document — it must not be saved, must not travel to whoever you send the file to, and must not
take part in the provenance key.

Two things about *when* it is spent. It goes at **execution**, not at the top of a run: an
expensive node is deferred by the cheap pass, which fires on every keystroke, so a flag cleared
there would be gone before the node ever had its chance — Clear Cache would work or not depending
on whether anybody typed in between. And `pruneCache` drops it with its node, since ids are reused
across loads and a stranded request would be spent by whatever took the id.

**`NodeDefinition.dataCache` is one declaration meaning two things**: the button appears, and
`evaluate` honours `ctx.refresh`. It says nothing about *which* cache — the annotation nodes mean
the IndexedDB table store, the morphology nodes mean the session geometry cache — only that there
is one behind this node and the button reaches it. Paired deliberately — a node offering the
button and ignoring the flag is exactly the control-that-does-nothing this replaced, and a button
on a Filter would promise a re-fetch with no fetch behind it.

**The card says how old the data is, and the label is the control.** `cached 3d ago ⟳` in the
foot of any node that reported a fetch, clearing that node's data cache and running it. A passive
badge would leave the obvious next act — a fresher copy — two gestures away in a menu, and what
somebody wants on reading "3d" is not to be told again.

**Shown whenever there is an age, not only when it is large.** `cached 0s ago` is exactly as
informative as it sounds, and it is what makes the number believable the day it reads `28d` — the
rule that keeps geometry units printed when they are the expected ones, and the matched half of
`unmatchedLabels` on screen. There is no threshold and no confirm.

**The age is reported, not derived, and that is forced.** A cache hit and a fresh read are
indistinguishable from the rows, so `ctx.reportFetched(at)` carries it: `cacheGetEntry` hands
`savedAt` to `loadCachedTable`, which calls `spec.onFetched` — the `onProgress` idiom, because
every caller wants the table and only one wants the age, so widening the return type would edit
six call sites to serve one. The oldest report of a run wins, so a node making several fetches
says how stale its worst is.

**It lives in the scheduler's `CacheEntry`, not in `NodeRunInfo`**, and that is the whole of why
it works. A second Run over an unchanged graph re-executes nothing, so a run-time report would be
gone while the stale table it described stayed on screen — the failure CLAUDE.md already records
as "there is no channel from `evaluate` to a badge that survives a result being restored from
cache". This is that channel, and it took a second consumer to justify it: an age is the one thing
that genuinely cannot be derived from the result, since it is not in the rows.

`formatAge` is deliberately **not** `formatDuration`. That one measures how long a run took and is
written for the millisecond end (`<1ms`, `142ms`, `2.4s`); this answers a different question and
rounds rather than refining — nobody deciding whether to re-read a base is served by `2.7d`. It
**floors**, so nothing is ever reported as older than it is: `23h` stays `23h` until it really is
a day.

### The dataset card asks the cache instead, because it fetched none of it

`cached 3d ago ⟳` on a dataset node, and everything above about *where the number comes from* is
inverted. A dataset node's `evaluate` resolves metadata: a listing, a version, a label. It never
touches the thing that goes stale. **The neuron index is downloaded a card away** — by Explore, by
Dataset Summary, by Neuron Profile — under `neuron-index:{source}:{dataset}` and kept for a month,
and `ctx.reportFetched` cannot carry an age across that gap because no fetch happened here.

**Why a month is the wrong number for some datasets and there is nothing to fix.** It is right for
a released connectome: neuPrint publishes a new dataset *version* rather than editing one in place,
so the expiry is about eventually noticing a re-release. It is wrong for one still being proofread,
where a re-release lands in minutes to days — and the only symptom is a count that quietly does not
change. Shortening the expiry would make every static dataset re-download 26 MB for nothing. So the
answer is not a better default; it is saying which copy you are looking at.

So this variant **looks**, and looking costs something reporting does not:

- **The age is a peek, not a read.** IndexedDB has no partial read — `store.get` deserialises the
  whole structured clone — so a card asking only *when* would pay 26 MB per card per session for
  one number. `cache.ts` keeps a second object store holding nothing but `{savedAt, fingerprint}`,
  written beside the value; `cachePeek` reads that. Entries written before that store existed have
  no record in it, so the peek falls back to one full read and **leaves a sidecar behind** — paid
  once per key, and nothing has to be re-downloaded to get there.
- **It must notice a download it did not start.** `onCacheChange` announces every write and delete,
  and the card re-peeks. Without it the age would be right on mount and wrong from the first Run,
  which is worse than absent — a number that is *sometimes* maintained is one nobody can use.
- **It must not fetch to find out.** Mounting `useNeuronIndex` starts a download, and a canvas
  holds several dataset cards; that is why `useNeuronIndexState` exists, subscribing to the shared
  entry without asking for one.

**The ⟳ drops everything keyed to the dataset**, which is what `datasetCacheKey` is for: one
convention — `kind:sourceId:datasetId[:variant]` — so the inverse question has a single answer.
Clearing only the index would leave ROI outlines traced from the old release and a summary counting
the old neurons, behind a card claiming it had cleared the cache. `kind` may not contain a colon,
and that is load-bearing rather than tidy: a neuPrint dataset id is itself `hemibrain:v1.2.1`, so
the scope is matched as a whole segment and never by prefix — otherwise `hemibrain:v1.2` drops
`v1.2.1`'s 26 MB. Then it re-downloads, through the same shared `reloadNeuronIndex` any Explore
card on that dataset is watching, and says `loading neurons` in the foot while it runs.

**Not the geometry cache**, and that is not an oversight — it is in memory for the session and
holds geometry named by an immutable id, per the section above.

**`no cache` is text, not a button.** Everything else here is an affordance because somebody
reading an age wants a fresher copy; nobody reading `no cache` on a card they have just dropped
onto the canvas wants a 26 MB download, and a ⟳ under the pointer is how they would get one by
accident. It is still *shown*, for the same reason `cached 0s ago` is.

**It replaced the annotation nodes' `refresh` nonce.** A nonce works, and invariant 4 is why they
exist at all; what it costs is that re-fetching becomes an **edit** — in the provenance key, in the
saved file, and carried to whoever you send the graph to — and that every node wanting the ability
grows its own param. `dataset.*` and `core.tableFromUrl` still carry theirs; they are the obvious
next candidates, and `refreshParam` stays for them.

### A node's cache lifetime, and why a lapse moves the key

Right-click `cached 3d ago ⟳` (or **Cache Lifetime** in the node menu, or the inspector's select)
and choose how long *this* node may answer from what it downloaded: Default · Don't cache · 1 hour
· 1 day · 1 week · 30 days. The presets are `CACHE_LIFETIMES` in `core/cachePolicy.ts`, one table
read by all three surfaces. Only on nodes declaring `dataCache`. The dataset card's age is about a
cache shared by every card on that dataset and read by Explore, Find Neurons and the summaries
rather than by the dataset node, so a lifetime stored there would reach none of them. Its
right-click still opens a menu (`SharedCacheMenu`), saying so and offering **Fetch Again Now**:
two labels that look alike and answer the same gesture differently, with nothing to say why, is
what a user reported.

**It governs the data cache only.** Don't cache means every *execution* reads the server; it does
not make an unchanged graph re-run, because the result cache still answers for its key. That is the
scope chosen, and it is why `lapsesAt` answers `undefined` for a lifetime of 0 — a result lapsing the
instant it landed would be the other scope by the back door.

**On the node, never in its params** — `GraphNode.cache`, written only when chosen, like `hints`.
A param is in the provenance key, so a lifetime there would re-run the node when it changed, which
is the one thing it is not about. It travels with the file and is an undo step; it is not a nonce.

**A lapse has to move the key, and nothing in the document moves it.** The obvious version — let
the expired node re-run with `refresh` — re-fetches under an *unchanged* key, so every node below
it stays fresh by key on top of the data the lapse existed to replace. So a lapse bumps
`Scheduler.lapses`, folded into the hash the way `loopIndex` is: the node and its descendants turn
stale (`blocked`, downstream, exactly as an edit leaves them) **with their outputs still on
screen**, and the node's next execution is in `forceRefresh`. Three rules keep it from going wrong:

- **Once per entry** (`lapsed`, a `WeakSet` so a replaced entry is not kept alive). Otherwise a
  stale entry left in place lapses again on every `refreshStates` and moves the key each time.
- **Never under a live evaluation**, which moving the key would retire — the run that is about to
  replace the lapsed data.
- **Taken at the top of a Run as well as on a derive**, because a Run is where fresh data is
  actually asked for; the timer is a nicety.

**The timer changes a badge and fetches nothing.** Without it, an hour-old result on an unedited
graph stays `ok` and the Run button stays disabled. `setLapseAlarm` keeps one timeout for the soonest
due entry and calls `SchedulerHost.onLapseDue`, which the store answers with `refreshStates` and
nothing more — auto-run belongs to an edit. `setTimeout`'s delay is a signed 32-bit number, so the
thirty-day preset would fire *at once*; it is capped and fires early instead, harmlessly. The
label's own `expired` is worked out from its minute tick, so the two agree without either waiting.

**The backstop is in the scheduler, not in each node.** A lapse is taken against a *held*
result, so it cannot see an edit re-running the node onto a store copy older than its lifetime (the
table store keeps a month whatever the node asked). Every `dataCache` node already reports its age,
so `finish` asks: if the reported data is too old and this was not a refresh, evaluate once more
with `refresh`. That costs a second `evaluate` in that one case — for an annotation base, one
IndexedDB read thrown away — and needs no node to know the feature exists. Threading a `maxAgeMs`
through `loadCachedTable` and `cachedGeometry` would save the read and touch every `DataSource`.

## A run record is a param the run writes and the key leaves out

`ParamBase.runRecord` (built 2026-11-17 for `seam:findMergeCandidates`' `Searched at`;
[seam-live-plan.md](seam-live-plan.md)). Some answers depend on something the node can only decide
while it runs, and must decide the same way next time — after a reload, and when the reader comes
back to a neuron from another. Find Merge Candidates searches each neuron at the moment it first met it,
and only learns which neurons there are once its inputs have arrived. So the node writes what it
decided into one of its own params, through `ctx.record(paramId, value)`, and reads it back next run.

**The pieces.** `EvalContext.record` refuses a param not declared `runRecord` and does nothing for
an aborted evaluation; otherwise it hands the value to `SchedulerHost.onRecord`. The store commits
it with `{ history: false, autoRun: false }`, from every surface that runs a node — the dashboard
included, where no card is mounted, which is why the store writes it and not the card. A run outside
the store (the MCP server, `rerunInput`'s private scheduler) writes nothing, so `evaluate` must answer
a record that lacks what it is about to add.

**Out of the key, and that bends invariant 4's wording.** A record is declared `presentational`,
`unrecorded` and `internal`, and `registerNode` refuses one that is not. In the key, a write made
mid-run would re-key the node and everything below it and run them all again for a record of what
they had just done. Yet `evaluate` reads it, which is what invariant 4 says a presentational param
must not be read for. It holds by construction instead: the same key means the same upstream, so
the same things to record, and an entry, once written, is what the run that wrote it used.
Unrecorded because undo must not take back what a run did; internal because a record edited by
hand is a different answer under the same key.

**Read back by the evaluation that wrote it.** `ctx.params` is a getter over the evaluation's own
copy, which `record` replaces. The lifetime backstop above runs `evaluate` a second time on a spread
of the context, and before this the second pass read the record as it was before the first —
deciding again what the first had just decided (a new moment for every new neuron, and its ends
searched twice).

**The card's ⟳ empties it, Clear Cache does not.** The ⟳ is the store's `refreshNode`:
`emptyRecords` (`core/runRecord.ts`), then `Scheduler.renewNode` — a lapse asked for, so the key
moves — then a run. The key has to move because the record is not in it: a run already in flight,
deciding on the old record, would otherwise be **adopted** by the next walk and its answer kept.
A card with no record to empty gets Clear Cache and a run, as before. Clear Cache leaves the record
alone, because it says "forget downloaded data", and a review card's saved verdicts may name the
answer the record reproduces.

**A record may be honoured for one session only.** The SEAM searches' `Search at` = Present
(2026-12-07, [seam-live-default-plan.md](seam-live-default-plan.md)) uses an entry only where this
page load searched at it (`honouredMoments` in `rootMoment.ts`, a module set); an entry from an
earlier load is replaced by the present. The key is unaffected: the scheduler's result cache lives
for the session too, so within it the same key still means the same record.

## A partial result, while the node is still running

`ctx.publish(outputs)` puts a half-finished value on a node's output port without the node having
returned. `neuron.skeletons` and `neuron.meshes` use it, so a 3D scene fills in as bodies land
instead of appearing all at once at the end. Measured on 60 hand-traced FAFB skeletons through
CATMAID: the scene went 7 → 10 → 19 → 22 → 29 → 38 → 45 → 55 → 60 over the 2.5 s the fetch took,
where before it was 4.5 s of nothing and then everything.

**Nothing downstream re-runs.** That is what makes it cheap enough to do four times a second, and
it works because the 3D viewer draws from its **inputs** rather than from its own output —
`ValuePreview`'s `out.viewer3d` branch reads `inputValues`. The value on the upstream port *is*
the scene, so growing it is the whole mechanism. No re-entrant scheduler pass, no second
evaluation, nothing new in a saved file.

Three things had to be true, and each was a separate bug waiting:

**A preview is not a cache entry.** It lives in `Scheduler.previews`, read *before* the cache by
`output`/`outputs` and dropped by the rule below. A partial stored under the node's provenance key would be the answer *for that key*
(invariant 4), so a run cancelled at body 250 of 300 would leave a scene that looks complete and
that no later run would even be scheduled to fix. The geometry is still in `geometryCache`, so
dropping it costs a redraw rather than a re-download.

**A partial stays until something newer replaces it, or nothing is coming to** (user,
2026-11-18). Newer is a publish, or a run of the node ending on its own — success or error, and
whoever published the partial. Nothing coming is Cancel, `invalidateAll` (a dataset switch, a
document closed), or a node no longer `stale` — fresh from the cache again (dropped at the
walk's cache hit, not when the walk ends), switched off, refused, or `blocked` (`dropUnawaited`,
asked on every edit and at the end of every walk, which sets states an edit never sees).
`blocked` is not told apart: it is also a node whose upstream is only waiting for the same run,
so an edit *above* a node that is publishing still drops its partial, as it always did — the
Extend case is an edit to the node itself. **A run that was stopped
drops nothing on its way out**, so a retired run's partial is kept for the run replacing it —
except a loop's pass, since the run replacing it starts again at the first element (and a pass
unwinding late can still drop its successor's partial, as before). Dropping one partial drops
every derived answer (`dropDerived`), so where another stands, its chain is derived again — a
moment of the cache below it, with two nodes publishing at once.

The rule it replaced dropped the partial with the run that made it, however that run ended — and
an edit retiring a run in flight then handed every reader the cache, the last run that
*finished*, until the new run's first publish. On a node edited faster than it finishes that is
several edits old: pressing Extend on Proofread Merges while the last search was still running
blanked the list and the Neuroglancer card beside it, and both came back a moment later.
Measured in Chrome on a second Extend pressed 3.5 s into the first one's search: the card's tips
went 12 → 10 → 12, with a 375 ms gap; 12 throughout after. It had a second gap of the same kind:
a stopped run unwinds when its work next looks at its signal, which can be after its successor
has published, and its drop then took the successor's partial with it.

What it costs: with auto-run off, or on an expensive node auto-run defers, an edit to a node
that was publishing leaves its partial on screen beside the `stale` badge until the next Run,
where the last finished result stood before. Meanwhile `hasPartial` stays true, so a card
reading it (Proofread Merges' foot) says the queue is still filling; the partial is held beside
the old cache entry; and it is a live publisher to `derivePreviews`, so every edit — a card
dragged, each frame — derives the cheap nodes below it again and re-renders their readers, which
before happened only while something streamed. A derive that remembered what it last derived
from would cut that; not built.

`scheduler.test.ts`' "a partial when its run is retired" pins the cases; each was checked by
breaking it, except three that need a graph of their own: a loop's pass dropping on stop, a
second partial's chain derived again, and `blocked` counting as nothing coming.

**`onPreview` is its own host hook, not `onStateChange`.** A state change moves a badge, and a
card subscribes to it through its *own* node's state; a preview changes what is on somebody
else's card. `void s.runVersion` inside a selector subscribes to nothing on its own — zustand
compares what the selector *returns* — so the 3D View card, whose own output and state are both
unchanged while its upstream fills in, would never re-render. `previewVersion` is selected
directly, as the primitive invariant 7 requires — and returned as a constant for anything that
draws no arriving data, so the repaint cost tracks the scene rather than the size of the graph.

There are two ways in, because a viewer is not the only thing that draws a partial. A node of
`category: 'visualisation'` subscribes because that is what a viewer is for; any other card does
so by its **body** declaring `drawsInputs` (`ui/nodes/nodeBodies.ts`). `seam:proofreadMerges` is the case
that needed the second: its queue is `seam:findMergeCandidates`' published partial, an end landing
every few seconds, and the body reads `inputValues` exactly as the 3D viewer does — but the card
is a `utility` one, so it had selected nothing that a publish moves and sat on an empty list
until the run ended. The flag is off by default for the measured reason above: a publish is four
times a second and re-rendering a card costs two `nodeInputs` walks, so on a sixty-node graph an
ungated version was tens of thousands of array scans a second to repaint the two cards that could
have changed. `ui/nodes/streamingBody.test.tsx` pins it, by holding a producer open at a gate and
asserting the card lists the published end while that node is still `running`.

**The viewer branch sits above `ValuePreview`'s `!value` guard**, on `out.rois`' terms. This
node's own output is the selection table, empty until it evaluates — one whole scheduler step
after the geometry arrived. Below the guard the card could only ever draw a finished run. It is
gated on an input actually being present, so a graph that has never run still says "No result
yet" instead of standing up a WebGL context to draw an empty box.

Rate-limiting lives in one place, `PUBLISH_INTERVAL_MS` in `geometryCache.ts`, because the cost
is not local: every publish repaints every viewer card, and a skeleton channel rebuilds its one
merged vertex buffer each time. Leading edge only and no timer — the complete answer is the
trailing edge. It is per fetch rather than global, which is only safe because the scheduler runs
nodes one at a time; two morphology nodes in a graph do not publish concurrently.

### A partial that has to cross a node boundary

The paragraph above rests on one premise: the viewer draws its **inputs**, so the value on the
upstream wire *is* the picture. Proofread Merges is the case where that stops being true. Its
card draws the arriving queue, but the viewer a reader judges a merge in is a **Neuroglancer node
downstream of it**, wired from `Current` and `Layers` — outputs only Review's own `evaluate`
produces. So the queue filled end by end while the picture beside it stayed on the previous run,
and clicking a row did nothing at all until the whole search settled. On a neuron of several
hundred ends that is the opposite of reviewing while the inference is in flight.

`derivePreviews` runs the `cheap` nodes below a partial against it and keeps their answers as
previews of their own. Four things make that safe to state as simply as the precedence rule
above:

- **Nothing derived is cached.** An answer computed from half an input is the answer for no
  provenance key at all (invariant 4). Cached it would be a complete-looking result that no later
  run would even be scheduled to replace — the same failure a published partial in the cache
  would be, one node further along. It goes in `previews`, which `output` already prefers.
- **`cheap` is the whole gate, and it is one that already exists.** `cheap` means the node
  re-runs on every edit (invariant 6), so a node that must not run four times a second has
  already said so by being `expensive`. No new flag, which is also why a chain survives somebody
  dropping a `Filter Table` into the middle of it — the drift a hand-kept list of participating
  node types would have had.
- **A node already `ok` is left alone**, and the walk stops there: its cached result answers its
  current key, so it is final, and a partial below it would be a lesser answer rather than a
  newer one.
- **A derived run reports nothing** — no `progress` (which would put a `running` badge on a node
  that is not running), no `warn` (kept, and copied onto the node's eventual cache entry), no
  `reportFetched` (dating data this run did not fetch), no `publish`. Each of those channels says
  "this node ran", and it did not: something was recomputed on its behalf from an input that is
  still arriving.

Two triggers, because there are two ways a derived answer goes out of date: `ctx.publish`, and
`refreshStates` — which is every graph mutation, **including the ones made while a run is in
flight**. That second one is the click: a reader picking a row in a card sets a param on a node
whose upstream is still fetching, and the old behaviour parked that edit's cheap pass above the
running node until it finished. The asks coalesce, since a publish is up to four a second and a
derive walks the graph's keys.

The whole derived chain is dropped when the partial under it goes — on success the real walk is
already on its way to those nodes with the real inputs, and on a cancel there is nothing left for
them to be a preview *of*.

**Dropping it has to stop the derive, not just forget it**, and that is the one thing here that
failed silently and could not be recovered from. A derive is parked on an `evaluate` while the
walk carries on, so between the await and the write the partial it was computed from can be gone
— a node settles the moment its last publish is out. Left to land, that write put a value
computed from one row of input into `previews`, where `outputs()` prefers it to the cache: it
shadowed the node's real result for the rest of the session, and with no publisher left there was
never another derive to sweep it away. So `dropDerived` aborts the in-flight derive first, the
walk checks the signal before each node as well as after each `evaluate`, and `cancel()` drops
the chain too — a node that ignores its own signal never unwinds, so its `finally` cannot be
relied on to do it.

Two smaller rules come from the same reading. The sweep for orphaned entries runs **when there
are no publishers left**, rather than returning early — that state is reached whenever the last
partial settles between one ask and the next, and a bare `return` there was what made the stale
write permanent. And the drop in a node's `finally` is gated on that node having held a partial,
since the `finally` runs for every node.

`scheduler.test.ts`' "a partial below a node boundary" pins all of it, the late write included —
that one needs a publisher that publishes **once**, since a second publish queues a second derive
whose own sweep tidies up after the first. `ui/nodes/streamingBody.test.tsx` drives the whole
thing through the editor, Review card included.

**Re-assembling a partial has to be cheap, or the feature pays for itself twice.** Every publish
rebuilds the whole value from every body that has arrived, so anything derived per body was being
recomputed a dozen times over a fetch — `cableLength` (one `Math.hypot` per skeleton node),
`boundsOf` (a pass over every vertex) and the skeleton segment count. All three are now memoised
on the geometry's identity through a `WeakMap`, which is sound for the same reason
`geometryCache` can hand back the array it holds rather than a copy: transforms build a new
`Float32Array` instead of writing through their input.

## Auto-run

A checkbox beside Run. On (the default), every change re-runs the **whole** graph, expensive
nodes included; off, the existing hybrid model applies. Persisted in `localStorage`
(`coda.autorun.v1`), so an expensive workflow can be left on manual.

**On is the default, and absence in storage is what carries it.** `loadAutoRun` reads the key
through `readFlag` with absence meaning on, which tests for `!== 'false'` rather than the
`=== 'true'` a default-off flag uses, because the key is only ever written by the checkbox: a profile that has
never touched it has nothing stored, and that nothing has to read as on while a deliberate opt-out
reads as off. The two are the same absent value under the `=== 'true'` spelling.

**What that default costs is invariant 6's.** Expensive nodes hit a shared production Neo4j, and
the hybrid evaluation model exists precisely so a reactive editor does not fire a query per
keystroke. On by default means the debounce below is what stands between an edit and that server —
one full pass per `AUTO_FULL_RUN_DELAY_MS`, not one per keystroke — and the checkbox is the
opt-out for a graph where even that is too much.

**One timer, not two.** With auto-run on, `afterGraphChange` schedules _only_ the full pass, at
`AUTO_FULL_RUN_DELAY_MS` (700ms, against 180ms for the cheap pass). Scheduling the cheap pass as
well would supersede the full run twice per edit for nothing. The cost is that cheap edits also
wait 700ms while auto-run is on.

**`runFull` carries a token, and that is load-bearing.** `scheduler.run` supersedes an in-flight
run by aborting its walk, so the superseded call's `finally` lands _after_ the newer one has set
`busy: true`. Clearing `busy` there leaves the UI idle-looking — no Cancel button, an enabled Run
— with a run still going. Only the newest token writes `busy` or `lastRun`. This also fixes the
same latent race in a fast double-click on Run, which predates auto-run. **A cheap pass that
arrives while something is running goes through `runFull` too** (`mode: 'auto'`), because it
finishes the Run's unfinished work (below) and therefore its `busy` and its `lastRun` — without
the second, a Download the Run had not yet reached would finish and never write its file.

Switching it on runs immediately rather than waiting for the next edit: a stale graph that stays
stale until you touch something reads as the setting not working.

Testing note: the Filter node is `cheap`, so editing it proves nothing about auto-run — the
ordinary pass re-runs it either way. Only an expensive node's param distinguishes the modes.
And a Find Neurons whose filters match nothing — or which has none, since that now returns no
neurons — makes Connectivity error ("No neuronIds…") and blocks everything downstream, so a test
that waits for zero stale nodes will hang on it.

## A new run supersedes the walk, not the work

Every run used to own one `AbortController` and hand its signal to every `evaluate`, so anything
that started a run stopped whatever was mid-flight. In practice that was an NBLAST ten minutes in,
cancelled by a label typed on the Table under it (auto-run off: the edit schedules a cheap pass,
which superseded the Run) or by any edit on an unrelated branch. Dragging a card did not abort
anything — positions are not in any key and a move passes `autoRun: false` — but `refreshStates`
rewrote the running node's badge to `stale` because its cache entry was not fresh, which looked
exactly like a stopped run and invited pressing Run again.

**An evaluation belongs to its provenance key, not to the run that started it.** That is invariant
4 read the other way round: the key is the whole of what the work answers, so the work is worth
having for exactly as long as the graph still asks for that key. Each top-level evaluation is an
`Evaluation` with its own controller, registered by node, writing its own cache entry whoever is
waiting for it. Three rules:

- **A newer walk reaching the node adopts it** — awaits the same promise — rather than starting it
  again. The adoption sits ahead of the cost deferral, so a cheap pass waits on an expensive node
  already in flight instead of stopping above it.
- **An edit that moves the key retires it, at the edit.** `retireMoved` runs in `refreshStates`
  (every edit's hook) and at the top of every run, and also retires an evaluation whose node was
  deleted, muted or became invalid. The walk that held it records `skipped` and carries on with
  every other branch; its descendants are blocked as for any node not yet reached. A retired
  evaluation stays registered until it unwinds and is **never adopted**, since an undo straight
  after brings the same key back to work that is going to answer nothing.
- **Cancel stops everything**: the walk and every evaluation.

**A full run's request outlives its walk** (`requestedFull`, a per-node set on the Scheduler in
`forceRefresh`'s pattern): a full run adds its scope, every walk takes the set into its scope and
runs its expensive members even when that walk is `auto`, and a node leaves the set when a walk
settles it, when it is retired, when it is deleted, or on Cancel. Without it, a cheap pass adopting the NBLAST would
stop at the expensive node below it and the rest of the Run would go back to `stale`. The intent
was first handed from one run to the next as a `Carry` diffed out of the old pass at every
supersede; that took four `RunPass` fields kept in sync at every place a walk records a node, and
was replaced by the set. A retired node leaves the set because the edit that retired it is what the
newer run is for, and restarting a long evaluation on an accidental keystroke with auto-run off is
the cost this was written to remove. A consequence worth knowing: every evaluation in flight is in
the scope of whichever walk is current, so a walk never finishes while work it would adopt is still
running, and `busy` stays a fact about walks.

The superseded walk still has to **unwind immediately**, so the newer run can start and adopt:
`adopt` waits through `untilAborted`, the shared-request helper, against the walk's own signal.
A retired evaluation is told from a cancelled one by its **abort reason** (`RETIRED`), not by a
flag beside the abort.

**An evaluation must not hold the pass that started it**, since it outlives that walk and the pass
is the walk's whole graph, inference and key map. Three places, each of which held it once:
`Evaluation` carries a three-field `Walk` record (`steps`, `generation`, `controller`) rather than
the `RunPass`; no `makeEvalContext` closure names the pass, V8 giving every closure in one scope the
same context; and `evaluate` is **two halves**, a synchronous one that reads the pass and an async
`finish` that is never handed it. The last was first written as "read everything before the await",
which frees nothing — a suspended async frame keeps its parameters whether or not they are read
again (measured under Node 26 with a `WeakRef`: retained when read before the await, freed when
split).

**Loops are deliberately left out.** A `For Each` re-keys its region on every pass, so a region
node's evaluation takes the run's signal as before, and a newer run still stops a loop. Making a
running loop survive an edit outside its region is the obvious next step and was put off, not
refused.

## Variadic ports — a port set sized by a param

Most nodes declare a fixed list of ports. A few cannot: `Match Cell Types` maps cell types
across N connectomes, and **chaining two-input mappers is not the same computation** — with
FlyWire left and right, `AOTU008a` and `AOTU008b` stay distinct; add the hemibrain and they must
collapse into `AOTU008`. A node that let you chain would offer a plausible wrong answer with
nothing on screen to say so. See [comparative.md](comparative.md).

So `NodeDefinition.inputs` and `.outputs` are lists of **slots**, and a slot is either a
`PortDef` or a `PortGroupDef` — a run of ports repeated as many times as one of the node's
params says. `core/ports.ts` is the one expansion; nothing iterates `def.inputs` directly.

**The count is a param, not a function of the wires.** A port set derived from which sockets
happen to be connected is not saved anywhere, cannot be undone, and never reaches the provenance
key. As an ordinary `int` param it is all three for free, it renders as a number field with no
new widget, and invariant 4 keeps a run keyed by it. **The param also carries the range** — a
group has no `min`/`max` of its own, so the spinner the user turns and the expansion cannot read
two independently written pairs of numbers.

**`params` is required on the first resolver, and the type-level reading has its own name.** An
optional argument is how the first two rows of the table below quietly become one call: a caller
holding a node omits `node.params`, type-checks, runs, and is wrong only above the default arity
— which is to say, wrong exactly where the feature exists. That is not hypothetical; `help/figures.ts`
types its params as `Record<string, string>`, which is assignable to `ParamValues`, so it would
have drawn default-arity sockets while looking arity-aware.

**Ports are variadic; params are not.** A node wanting a setting per repeat declares them to
`max` and hides the surplus with `visibleIf` — hidden params are excluded from the provenance
key, so a picker sitting past the current count cannot stale a run. Making params variadic too
would have meant a second, parallel expansion in `normalizeParams`, the inspector and every
column resolver, for no case that needs it.

**Declarative, not a `(params) => PortDef[]` callback**, and that is the load-bearing choice.
Two questions are asked about ports with no node and therefore no params in hand:
`typesWithReferenceInputs` scans the whole registry to decide whether a graph can contain a
reference edge at all, and `isReferencePort` answers about a port id mid link-drag. A callback is
opaque to both. A spec can be expanded at `max` instead, which covers every id that could ever
exist — hence three named resolvers rather than one with an optional argument:

| | for | resolves counts from |
| --- | --- | --- |
| `inputPorts(def, params)` | inference, scheduler, card, inspector, exporters | the node's own params |
| `defaultInputPorts(def)` | palette, node browser, thumbnail, node guide, help figures | the param's declared default — a *fresh* node's shape |
| `allInputPorts(def)` | `isReferencePort`, `typesWithReferenceInputs`, the emitter port audit | `max` — every id the type could ever have |

A definition with no groups gets its **own array back**, allocating nothing: `inferGraph` walks
every node twice per keystroke and `wouldCreateCycle` runs once per pointer move of a link drag.
A definition is frozen once `registerNode` returns, so "has this any groups?", "what is every
port at max?" and each group's range are memoised in a `WeakMap` keyed by the definition — no
invalidation needed, the same reasoning as `typesWithReferenceInputs` one layer up.

**Two places an arity that shrinks leaves an edge pointing at nothing**, and neither reports
itself. Every walk looks edges up *by* port key, so an edge on an id nobody asks about is never
read — it sits in the document, survives a save/load round trip, and reappears as a live wire
carrying its old source the moment the count goes back up.

- Writing params at all: the prune hangs off **`updateNode`**, the generic node patch, not off
  `setNodeParam` — which is one caller of it. The assistant writes params straight through
  `updateNode`, so hanging it on the specialised setter would have left an assistant plan that
  lowers a count with edges on ports that are no longer drawn. Same graph transform as the patch,
  so the two undo as one step; `pruneGroups` is the precedent — a mutation owns the derived
  structure it invalidates.
- Loading a file: `deserializeGraph` now resolves **both** handles of every edge against the
  node's actual ports and drops what does not exist, with a warning naming the node. This
  caught two long-standing fixtures wiring handles that were never real (`sourceHandle: 'table'`
  on a node publishing `out`, `'out'` on one publishing `neurons`) — edges that had been inert
  since they were written. The `?? 'out'` / `?? 'in'` fallbacks for files old enough to omit a
  handle now heal to the node's *sole* port instead, which is what those defaults were reaching
  for and were wrong about for any node whose one port is named otherwise.

**`ctx.inputPorts()` / `ctx.outputPorts()`** on both the infer and eval contexts, so a variadic
node's body never rebuilds ids by concatenating a template and an index. That would be a second
spelling of the expansion rule, once per node, each free to disagree about whether the index is
0-based. `ResolvedPort.group` carries `{ repeat, index }`, so a body reads its per-repeat params
off the port rather than the other way round.

**Registration refuses** a `repeat` naming no param, a non-`int` one, one declaring no
`min`/`max`, a default outside that range, a `min` below 1, a group repeating no ports, and any
two ports that collide **at max**. It also refuses a repeat param that is `presentational` or
carries a `visibleIf`: `normalizeParams` drops both from the provenance key — correctly, for
colour scales and switched-off branches — and a *count* excluded from that key means changing a
node's arity does not re-key it, so the scheduler serves a cached result missing the outputs the
new ports were added for. The port set is the one thing a param can change that the cache cannot
otherwise see — checked there rather
than at the default, because a collision that only appears at arity five is still a collision
and would otherwise ship. All five fail silently at runtime otherwise; the `loop`/`loopPlan`
pairing beside it is refused for the same reason.

**`autoWireDataset` fills at most one port per group.** Pointing every Dataset input of a
comparison node at the graph's single dataset node wires it to compare a connectome with itself
— a graph that runs, produces an answer, and means nothing.

## Reference edges — a port that names a node

`PortDef.reference` marks an **input that names a node rather than consuming its output**. It
creates no ordering dependency: excluded from `topoSort` and from `wouldCreateCycle`, never waited
on by the scheduler.

It exists for one wiring, and that wiring is a node's own documented use: `Dataset → CAVE table →
Dataset`, a datastack's annotation table handed back to that datastack as its labels. Two edges
between one pair in opposite directions, which at *node* granularity `topoSort` reads as a cycle —
both cards went dark with no result and nothing naming the cause. At *port* granularity there is
no cycle at all, and that is the whole insight: `CAVE table`'s output needs the annotation table,
not the dataset ref; the Dataset's output needs the annotations schema, not `CAVE table`'s ref. A
node cannot half-run, so the sort cannot see it.

**What makes it sound is a property of the upstream node, not a promise from the downstream one.**
A dataset node's identity is a function of its params alone —
`T.dataset(family.sourceId, resolveDatasetId(family, params.version), annotationSchemaFrom(…))`,
where only the third argument comes from an input. So a reference reads something knowable without
running, or even inferring, anything downstream. **Check that before marking a new port
`reference`**; it is the condition the whole mechanism rests on.

Five places implement it, and each was mutation-checked because every failure here is silent:

- **A registry-level short-circuit first.** Exactly one node type declares a reference input, so
  `typesWithReferenceInputs()` lets every walk ask "could this graph hold one at all?" without
  touching an edge — and on every graph without one, `dataflowEdges` returns `graph.edges` itself
  and allocates nothing. Measured 1.4 µs → 0.13 µs; `topoSort` runs twice per keystroke and
  `wouldCreateCycle` once per pointer move of a link drag. The memo is **cleared by
  `registerNode`** rather than assumed fixed, because a type registered afterwards would otherwise
  be invisible and the round trip would read as a cycle again — pinned by a test that warms the
  memo *before* registering.
- **`dataflowEdges` in `graph.ts`, and nowhere else.** One filter, inside the one index from which
  `topoSort` derives *both* the indegree count and its decrement — the arrangement that function's
  own note demands, after the bug where the two came from different places and a target joined
  twice never reached zero. Filtering anywhere else would bring that back wearing a reference's
  clothes.
- **`wouldCreateCycle` takes the target handle**, because the wire *being drawn* can itself be a
  reference and then can never close a loop. Without it the editor refuses exactly the wiring this
  exists to allow.
- **`checkConnection` no longer walks its own edges.** It had a second reachability implementation
  over `graph.edges` — one statement of a question `wouldCreateCycle` already answered — and the
  two had to be found together: one knew about references and the other refused every wire.
- **Inference resolves a reference type in isolation**: the source node's `inferOutputs` with *no
  inputs at all*. It cannot recurse, so the walk terminates, and for a dataset it yields exactly
  the identity without the annotations schema — the honest answer as well as the terminating one,
  since a node cannot read the annotations it is itself about to supply. Through `outputTypesFor`,
  which the main walk also uses, so "a reference is the same node inferred with no inputs" is
  literally true rather than a second implementation that resembles it: the two had already parted
  company on the merge rule (`if (type)` against `?? declared`) and on whether a throw becomes an
  issue.
- **The scheduler neither waits nor keys on the upstream.** `evaluate` is handed the value
  `datasetIdentity(type)` builds, and the provenance takes the type's hash (`referenceOf`) in place of the
  upstream node's key — which it *must*, since that node is outside the order and its key may not
  exist yet. It is also the better key: changing the dataset's version re-keys the reader,
  changing its annotations does not, and the reader never sees them. Both are single functions for
  `upstreamKey`'s stated reason — the key is read by the two consumers that must not disagree, and
  it was written out twice at first. `datasetIdentity` lives beside `DatasetValue` in `values.ts`
  rather than in the scheduler, because it is the type→value projection and it is **partial**: no
  annotations, and `label` is the dataset id rather than the human name an ordinary wire carries.
- **A reference that resolves to nothing is refused by the scheduler, not by the node** — and the
  reason is that `datasetIdentity` collapses two states into one `undefined`. Nothing wired, and a
  wire whose dataset node cannot yet say *which* dataset it is, arrive at `evaluate` identically,
  so every reference reader refused in the only words it has: `Wire a CAVE Dataset, so the ids can
  be looked up somewhere` on a card with a Dataset wired to it, beside `Name a datastack and a
  table, or wire a Dataset` on the next one. Reported against the FlyWire starter, twice, with the
  wiring blamed both times.

  **What made it undiagnosable is the ordering references exist for.** Both of those nodes are
  *upstream* of the dataset node in an annotation chain, so the run stops at them and the dataset
  node — which had the answer, and stated it: `flywire_fafb_public: CAVE returned 503`, from
  `DataSource.whyDatasetMissing` through its own `validate` — never ran at all. Everything from the
  `Join` down came out `blocked`. The cause was external and total: `prod.flywire-daf.com`'s
  materialize service answered 503 for *every* datastack it serves, so no materialization listing
  arrived, so `resolveDatasetId` had nothing to resolve and the dataset type carried no
  `datasetId`. BANC's listing, on a different deployment, was fine throughout — which is why one
  CAVE chain worked and the other did not.

  So `gatherInputs` composes the refusal (`Scheduler.unresolvedReference`) and hands it back on
  `GatheredInputs.refusal`. Four decisions in it. The **reason is the referenced node's inference
  issues**, because that is where the diagnosis already lives — first issue that is not
  `aboutColumns`, a column picker on the dataset node having nothing to do with whether it resolved
  an id. **No reason means the listing has not arrived** — which a full run first waits for (below),
  so what reaches it is a listing that failed quietly or outlasted the wait — and no dataset node
  reports that (`validate`'s two-state rule), so the sentence says *Run again once it has* rather
  than implying breakage. Its **position** in `executeNode` is
  three decisions: after `blocked`, since a node still waiting on an ordinary input cannot run for a
  reason of its own and a second error on top is noise; after the **auto-pass deferral**, since this
  replaces a refusal the node threw from `evaluate` and both readers it exists for are `expensive` —
  fired ahead of the deferral it reddens two cards on every keystroke of a cold session; and before
  `evaluate`, which is the whole point. And it is the scheduler's to write because this is the only
  layer that can see both halves: the edge, and the type that did not resolve.

  **A full run waits for a referenced dataset to name itself before it infers.** Every fresh
  session's first Run of a CAVE chain on "Latest" — the wizard's minnie65, FlyWire and BANC
  workflows all — was refused here and the second worked, because a run takes its inference once,
  at its start, while the listing was still on its way. `NodeDefinition.settle` is the fetch a node
  names itself from (the family dataset node and the picker their listing, Custom CAVE its
  materializations), and `Scheduler.settle` awaits it for every node an in-scope reader references
  **and inference found unnamed** — the refusal's own predicate, so no hook repeats its node's
  resolution rule to decide whether to wait (three did, once, and each could drift from its
  `inferOutputs` in either direction: a run waiting for nothing, or the refusal back). A run
  re-infers only if it waited. Full runs only (an auto pass defers those `expensive` readers first), abortable and capped
  (`SETTLE_CEILING_MS`). Only the identity: the schemas and columns inference reads next were
  measured not to move a first run's keys, so they stay with `reportSourceLearned` — a data-layer
  registry of in-flight peeks, awaited in rounds, is the general form if one ever does.

  One thing this made visible downstream: the sentence now travels onto two more cards, and CAVE's
  `explain` was slicing 300 characters of an nginx error *document* into it — `CAVE returned 503:
  <html>` and four lines of markup, which reads as Coda being broken rather than as a service being
  down. An HTML body's readable part is its `<title>`, and only its title: a general tag stripper
  turns a page carrying a stylesheet into a paragraph of CSS.

**Deliberately narrow: a Dataset socket that takes the identity only, not a general information
edge.** Synthesising a value from a type is defensible exactly because a dataset's identity *is*
its type; a general mechanism would have to answer that question for every kind of node.

### A second kind: a source that answers from its params (2026-11-16)

`NodeDefinition.asReference(params)` is what a second kind asking looks like, and it does not
widen the first. The source says what a reader is handed; the condition is the one above — a
function of the source's params alone — and it is now the source that states it.

It exists for Proofread Merges, which sits *below* the search it steers
([seam-extend-plan.md](seam-extend-plan.md)): which pieces to extend is in its params, and the
Find Merge Candidates above it has to read that without waiting for a node that cannot run first.

- **The key is the hash of the answer, never of the source's params.** Review's cursor and
  verdicts are data params that move on every click; keyed on them, the search would start over
  for each row somebody looked at. The reader re-runs when the answer moves and at no other edit.
- **One function, `referenceOf`, gives the value and the key** to `gatherInputs` and
  `desiredKeys`, for both kinds — the old `referenceKey` is folded into it. Answers are kept per
  params record (a `WeakMap`), so the hook and its hash are paid once per edit of the source,
  not per graph mutation.
- **The hook is told which output the wire leaves from**, and answers for that one. The type on
  the wire is that output's, so a value that ignored it could arrive under another output's type.
- **A reference port wired from a node of neither kind is refused in its own words** — not with
  the dataset's "version list has not loaded, run again", which is a remedy for something else.
- **A dataset on the wire is read as a dataset, hook or no hook.** `wireKind` — the inferred
  type, else the source output's own declaration — is the one reading of "what kind of wire is
  this", for `referenceOf` and for the refusal. A node may answer from its params on one output
  and carry a dataset on another; read through the hook, that dataset port would be handed
  nothing and, "nothing" being an answer, never refused or waited for.
- **A muted source says nothing, and is keyed on that**, so a switched-off card neither steers
  its reader nor re-runs it when edited.

**Known, and left:** "run this node" on the reader also runs the source and what feeds it,
because `resolveScope` scopes with `ancestors`, which follows reference wires. True of a dataset
reference since they were added; with a source *below* its reader it now reaches further. For
Review ⇢ Find Merge Candidates it is harmless — what feeds Review is Find Merge Candidates — but it is not a
property to lean on.
- **Nothing to say is an answer.** `undefined` reaches the reader as an unwired port would;
  `unresolvedReference` and `settle` are about a dataset that has not named itself and skip a
  source of this kind.
- **A hook that throws is read as `undefined`.** It is asked where the keys are derived, on every
  graph mutation, and a throw there would lose every key in the graph.

`reference.test.ts` pins each, and each was checked by breaking it.

The canvas draws it **dotted** — a wire already wears the colour of the data flowing through it,
so a hue would read as a type, where what this has to say is that nothing flows.

**Writing the graph out wants the opposite order, and both exporters take it.** `topoSort` leaves
references out because the reader waits on nothing; a *cell* that names the referenced node needs
that node's own line to exist already. `exportOrder` in `src/export/order.ts` hoists them and both
walks call it — one function rather than two lines copied into each, and in the layer whose
vocabulary the rationale is written in. The copy doctrine protects the *assembly* walk (chunks,
variable naming, unwired-versus-blocked); an ordering rule with no language in it is the same
class as `canExport.ts`'s refusal policy, which both surfaces already share.
Without it —
without it the reader is classified `blocked by "Dataset"` and emits a TODO that is false and
cascades to everything downstream. The condition that makes the hoist valid is the same one that
makes references sound: **a referenced node's cell must be writable from its params alone**. A
dataset's is — a `Client(…)` naming a datastack and a version — which is why it can be lifted
above the annotations wired into it, and it is the thing to check when writing an emitter for a
node anything references.

Unreachable today, and deliberately built anyway: every CAVE node sits in `NO_EMITTER` and a CAVE
dataset refuses export outright, so the only reference port in the tree is on a node with no
emitter. The day a caveclient emitter is written it would fire, and it fires as a *plausible*
TODO rather than as an error. `reference.test.ts` covers the ordering; the end-to-end case has
nothing to exercise it with until that emitter exists.

## A node re-running the chain above one of its inputs

`ctx.rerunInput(portId, neurons, { report?, settings? })`: run everything above an input again with
another neuron on the wire, and hand back what then arrives on the port. Present only on a node
declaring `rerunsInputs`, which `registerNode` refuses on anything but an `expensive` one.
`settings` (`RerunSettings`) lays params over every copied node of a type — what the caller knows
of the neuron that the chain was not built for — and refuses a param the type does not declare.
A caller's constant, so the port's upstream key still names the run. Find Merge Candidates' one use:
the nucleus lookup only for a piece large enough to hold a nucleus ([seam-extend-plan.md](seam-extend-plan.md),
"Phase 0 — results").

It is for extending a neuron piece by piece ([seam-extend-plan.md](seam-extend-plan.md)): the
chain above Find Merge Candidates' `Tips` — Meshes, a clean-up, Find Open Ends, a Sort — is, read this
way, a function of one neuron, and an accepted piece is another argument to it.

**A private `Scheduler` over a copy of the graph, not a loop and not a pass on the reader's own.**
A node holds one cache entry and one state, so a pass on the document's scheduler would leave
the cards holding another neuron's tables; a `For Each` re-runs every pass when its collection
grows and publishes no partials. `Scheduler.run` already takes its graph per call, so nothing
inside the class changed. Phase 0 of the plan ran the real chain this way 42 times in a session.

**The copy holds only what the run needs**: the node that fed the port, and everything feeding
*it* by an ordinary wire. A run sorts, infers and keys the whole graph it is handed, and a
partial published inside it derives every cheap node below; uncut, each re-run paid for the whole
document and re-derived its viewers. A node the chain only *names*, by a reference wire, is kept
on its own with nothing wired into it. **That is also what keeps the caller out of its own
re-run**: `ancestors`, which the scheduler scopes a run with, follows reference wires, so a chain
node naming something below the caller pulled the caller into the copy — and it re-ran its input
again inside the re-run, without end (found in review, before anything used it).

**Where the neuron comes in** is `core/variantRun.ts`, pure and tested apart: going up from the
port, the nearest wires carrying a neuron table. The walk does not follow a reference wire, nor a
wire carrying a dataset — what is above a dataset is where its labels come from, often a neuron
table too. It refuses, in a sentence: nothing wired; no neuron wire; neuron wires from two
sources; the old source still feeding the chain by another output (the answer would be half
about each neuron — though feeding a dataset's labels as well does not count); a loop anywhere
in what the run needs, a dataset's label chain included.

**A failure is blamed on the chain's own nodes** (`VariantGraph.chain`). A node the chain only
names sits in the copy with nothing wired into it and may fail there for that reason alone;
earlier in the graph, it would otherwise be the one the sentence names.

**The swapped-in node has no wires**, on purpose. `Input IDs` wired from a dataset drops ids the
dataset does not list, and a piece of segmentation is usually not in any neuron table — so the
chain is handed the id alone, and a node below that reads other neuron columns finds none.

Three things to keep:

- **The closure is made in a module-level function** (`rerunnerFor`), for `makeEvalContext`'s
  reason: made inline it would keep a superseded walk's whole pass alive. It still holds the
  graph and its inference, which is why the flag confines it to nodes that ask.
- **Cancel reaches it through the caller's signal**, and the private scheduler is emptied in a
  `finally` — it has a lapse timer of its own.
- **What comes back is not in the caller's key.** The chain's params are, through the port's
  upstream key; the neuron asked for must come from something that is too.

**"The nearest neuron wire" leaves out a transform that sits on it — known, and left** (user,
2026-11-16). With `Input IDs → Update Root IDs → Meshes` the cut lands below Update Root IDs, so
a re-run piece skips it, and nothing says so. Left because a piece does not need what such a
node does: it is asked about under its own root at the dataset's materialization, the moment the
search found it at. If a transform that a piece *does* need ever sits there, the two ways out are
the furthest wire of a neurons-only run (a filter on the seed's own columns then fails loudly on a
piece) or a declaration of which node to replace.

**Known, and left:**

- **Clear Cache does not reach a re-run.** `ctx.refresh` is a flag on one node, spent when it
  runs; the private scheduler starts with none, so a re-run answers from the geometry cache. A
  caller that honours its own `refresh` can say so when it asks — nothing does yet.
- **Every call pays for the parts of the chain that are the same for every neuron** (the dataset
  node, measured at 0.1 s of a 1.5 s chain). One private scheduler kept for the evaluation would
  answer those from its cache, at the price of holding the last neuron's meshes until it ends.

Not shown anywhere: the cards do not move while a re-run is going, so the caller's own progress
note is the only sign of it (`report`), and the memory meter cannot see what the private
scheduler holds until it is dropped.
