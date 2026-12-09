# De-orphaning — a fragment extended until it reaches its neuron

Status: **phases 1–5 built (2026-11-30)**: the walk (`chains.ts`), the node `seam:findParents` (`findParents.ts`, `parentTables.ts`) and the card `seam:reviewOrphans` (`reviewOrphans.ts`, `orphanReview.ts`, `ui/seam/OrphanBody.tsx`). Not yet run against a live datastack. Ready-made workflow: `coda.science/seam-orphans`. Chains SEAM precomputes are read by Load Parent Neurons ([seam-orphan-sets-plan.md](seam-orphan-sets-plan.md)). Builds on [seam-extend-plan.md](seam-extend-plan.md)
and [seam-auto-extend-plan.md](seam-auto-extend-plan.md), whose Extend and Auto-extend are the
step this repeats, and [seam-merge-plan.md](seam-merge-plan.md), whose Submit sends the result.

The ask (user, 2026-11-29):

1. The reader gives the IDs of a set of small to medium "orphan" fragments.
2. Coda extends each one until the chain of pieces reaches its parent neuron, the first large
   body it meets.
3. The reader reviews each chain, orphan → … → parent, and accepts or rejects it.
4. The accepted chains are submitted as merges.

## What exists already, and why it is not enough

Most of this can be done by hand today. Put an orphan's ID into Input IDs above Find Merge
Candidates, then press Auto-extend on it in Proofread Merges. Auto-extend grows the tree outwards
from the orphan, and Submit merges what was accepted. Four things get in the way:

| Gap | Today |
| --- | --- |
| **The goal is the stop condition.** | `autoTakes` refuses a candidate of `LARGE_PIECE_CHUNKS` (41) or more and marks the row `!`. In a neuron's tree that is a guard against false merges. Here, reaching a large body is what we are trying to do. |
| **It grows a tree, not a path.** | Auto-extend takes every candidate at every end that clears the cutoff, up to `AUTO_DEPTH` (10) layers. To de-orphan we want the *best route* to *one* parent, and want to stop as soon as we reach it. Everything else is search cost and noise in the review. |
| **Review is per tip.** | The card asks "is this candidate right at this tip?". Here the question is "is this chain right?", one row per orphan. |
| **Submit is per neuron, and the parent gets edited.** | Submit plans one `reviewedRoot` at a time. With 100 orphans that is 100 Submits. Worse, when two orphans reach the same parent, the first merge gives the parent a new root. The second orphan's plan then finds its last piece (the parent) `outdated` and refuses it (`mergePlan.ts`, step 3). |

So the plan below keeps the search core and the write chain, and adds three things: the stop
condition, a path search, and a review grain per orphan.

## Terms

- **Orphan**: a root ID the reader lists. It is the seed of its own search.
- **Link**: one accepted step, a pair (piece, candidate) with the contact the search measured.
- **Chain**: orphan → piece₁ → … → parent, with the links between them.
- **Parent**: the first piece on a chain that counts as a neuron, under the rule in decision D1.
  A chain ends there. The parent is never searched itself.
- **Chain score**: how good the whole chain is. Proposed: the **product** of the links' `conf`,
  which is roughly the chance that every link is right if the links are independent. The weakest
  link (the **minimum**) is shown beside it, because one bad link is what makes a chain wrong.

## Design

### Search: best-first, per orphan

For each orphan, keep a list of open partial chains ordered by chain score, starting with the
orphan alone:

1. Take the best partial chain. Find the open ends of its last piece with the node's own
   **ends recipe** (below). Then search those ends with the whole chain read as one object
   (`aliasOf`), so earlier pieces never come back as candidates.
2. For each candidate at those ends (organelles and non-objects refused, as in `autoTakes`):
   - if it counts as a parent (D1), record a **finished chain**;
   - otherwise, add a new partial chain that ends in that candidate, scored by multiplying in
     the candidate's `conf`.
3. Stop when K chains have finished, the best open chain scores below the floor, the chain
   reaches its maximum length, or the per-orphan budget of pieces searched runs out.

Rules that carry over unchanged:

- One rule on both sides (the search and the card), as `autoTakenAt` is today, so the card's
  tree and the search's tree cannot disagree.
- Each piece is searched at its neuron's moment (`Searched at`, run record).
- The run book publishes rows in a plain order, whatever order the work happened in.
- A piece already on the chain is never taken again, so a chain can never loop.
- Per orphan, **each piece is searched once and each parent gets one chain**, by its best route
  (best-first takes that route first). So the budget counts distinct pieces, and the chains to
  page through end at different parents rather than repeating one route with a different middle
  piece (code review, 2026-11-30).

What is new is ranking candidates **across** ends and pieces by chain score, instead of taking
everything above the cutoff. Each orphan is independent of the others, so orphans are searched
side by side, like ends are now (four at once).

#### The input, and the ends recipe (D5)

The node's input is a plain **`Neurons`** port, so the orphans can come from anything that
publishes neurons: Input IDs, a CAVE query, Find Neurons, a filtered table.

That rules out how Find Merge Candidates gets a piece's ends. It takes `Tips` and calls
`ctx.rerunInput` over the chain above them (Meshes → Clean Meshes → Find Open Ends) with the piece
in place of the neuron. A `Neurons` input has no ends chain above it to re-run. So **the node finds
ends itself**, for the orphans and for every piece after them, with one fixed recipe that calls
the same code the cards run:

1. fetch the piece's mesh through the Dataset (the Meshes node's fetch);
2. clean it: decimate, then drop internal membranes (`neuron.cleanMeshes`' operation, twice, as
   in the Aedes workflow);
3. find and score its tips (`runOpenEnds`, `openEndRun.ts`), with the nucleus table read only
   for a piece large enough to hold a nucleus (`askedForNucleus`).

The recipe's settings are params on the node, defaulting to the Aedes workflow's values
(`seam/workflows.ts`): decimation ratio, drop internals, prune, nucleus table, and the tip
model's `Allow model download`. This drops `rerunInput`'s refusals (no neuron wire, two neuron
sources, a loop), since nothing upstream is re-run. What is lost is being able to put an arbitrary
Sort or Sample between the ends and the search; a per-piece "top N ends" param covers the common
case.

#### A fragment with no usable ends

A one- or two-chunk orphan may skeletonise to almost nothing. Proposed: an orphan that fits in one
search box (6 µm) is searched as **one end at its centre**, which needs no skeleton. With no
benchmark (D6), check on the first real runs how often the recipe finds no tips on an orphan.

An orphan that already counts as a parent under D1 is not searched. It is listed in `Chains` with
the reason `already a parent`, and the node warns how many there were.

### What the search publishes

The `Tips` and `Candidates` tables the search publishes today (an orphan is just a seed), plus a
third output, **`Chains`**: one row per finished chain, with
`orphan, rank, parent, parent_l2, length, score, weakest, pieces` (the path as text), and the
reason a search stopped without finding a parent (`no candidates`, `budget`, `too long`,
`below floor`, `already a parent`). Every finished chain, not only the best, so the card can page through the
alternatives the way it pages through candidates now.

### Review: one row per orphan

Each row shows the orphan, the best chain's length, `score` and weakest link, and the parent's ID
and size. Clicking a row shows the scene in the wired Neuroglancer card:

- the orphan in one colour, the pieces between in a second, the parent in a third (see-through,
  since it is large);
- each link's contact point as an annotation;
- the camera on the orphan; the row's links are a strip of small chips, and clicking one moves
  the camera to that contact.

`‹ ›` on the row pages through that orphan's alternative chains.

Verdicts are about the **whole chain** (D4): there is no partial accept and no per-link verdict.

- **Accept** merges every link, orphan to parent;
- **Reject**;
- Unsure and Ignore keep their meanings.

A chain that is right except for one link is rejected. The orphan stays in the list for another
run, and the next run's alternatives may route around the bad link.

Keys follow the review card's (Q accept, W reject, G move on). A chain whose parent is also the
parent of other accepted chains is tagged with how many, because a wrong large body attracts many
orphans.

### Submit: grouped by parent, through the existing chain

**Turn each accepted chain around**, so the parent is the root and the orphan is its farthest
piece: P ← piece_k ← … ← orphan. Then **group the chains by parent**. One parent with all its
orphans is then exactly the tree today's Submit already handles:

- merges go from the outer pieces inwards (`waitsFor`);
- merges onto the root go one at a time, and the plan follows the root as it changes
  (`MergedSoFar`, `rootNow`);
- unticking a piece unticks everything beyond it.

So the second orphan on a parent is not refused for the first one's merge. A contact is the same
contact whichever side is called the neuron, so the anchors carry over. What changes:

- `PlanRequest` gets a reversed tree. `acceptedTree` today builds it from the queue's tips by
  `piecesOf`, rooted at the seed.
- The dialog shows **every parent in one overlay**, one group per parent, and sends one batch.
  The batch already runs parallel branches (`MERGES_IN_FLIGHT`). Independent parents are
  independent branches.

**No new write chain.** The card that opens Submit must be listed as an opener of the merge chain
in `CHAINS` (`src/test/importGraph.test.ts`). The batch (`mergeBatch.ts`) and the session
(`mergeSession.ts`) stay the only path to `cave/edits.ts`. As code that writes, it gets /simplify
then /code-review. Tests never write, and a live run is `fanc_sandbox` only, asked of the user
each time.

**Parents get edited by other people.** A popular parent is a neuron somebody may be proofreading
right now. The pre-merge check already stops a batch on the first such edit. The overlay should
say which parent moved, and Re-check should plan against its new root. A parent that was *split*
is followed the way the review card follows a split neuron today, by the supervoxel at the
contact (`cand_sv`).

## Risks (unmeasured, since there is no benchmark — D6)

1. **The models were trained the other way round.** SEAM's ranker and assessor saw a large neuron
   as the seed and small pieces as candidates. Here the seed is small and the candidate we want
   most is large. The ranker's size features and the assessor's patch (seed channel against
   candidate channel) may both be out of range, so `conf` may mean little on these steps. This is
   the main unknown.
2. **The cutoff is uncalibrated here**, as it is for lower ranks (`Auto-extend any rank`).
3. **Large is not the same as right.** The `!` note says a large piece at the end of a chain is
   often a false merge. Under D1 "first large body", a big glia or a merged blob nearby wins.

### Phase 0: a benchmark from edit history (reads only) — not run (D6)

Find orphans that were really de-orphaned. These are chunkedgraph merges on Aedes
(`wclee_aedes_brain`) where a small root was joined into a large one, through one or more small
roots on the way, read from the operation log. Take the root IDs as they were *before* the merge
as orphans, and the large root as the answer. Then run today's Find Merge Candidates with
orphans as seeds (Auto-extend, large pieces allowed) at the moment before the edit, and measure:

- how often the right parent is reached, and in how many steps;
- the rank of each correct link, and its `conf`;
- whether the product or the minimum separates right chains from wrong ones;
- time per orphan.

This reads only, and decides whether the chain score and the stop rule above are worth building,
or whether the search needs its own model first.

## Phases

0. ~~Benchmark~~: dropped (D6).
1. **Pure core**, `src/packs/seam/chains.ts`: the best-first walk over a "candidates of this
   piece" function (no fetching); the parent rule; the chain score; reversing chains and grouping
   them by parent. Tests over fixtures, including two orphans sharing a parent and a chain that
   would loop.
2. **The search node**: the `Neurons` input and the ends recipe (mesh → clean → `runOpenEnds`,
   called, not copied); the walk on top of the search's run book; the `Chains` output; partial
   results published as they arrive; the single-centre fallback for tiny orphans.
3. **The review card**: one row per orphan, the scene, verdicts, keys. A verdict is about a chain
   (orphan + path), and is kept across re-runs while no root on the chain has been edited.
4. **Submit**: the reversed tree in `PlanRequest`, grouped by parent. `parentTrees` hands over
   joins by piece (`Join`: `onto` and every contact), not placed pieces: `acceptedTree` places
   them with `piecesOf`, as for every tree Submit merges. To settle there: a turned-around link's
   tip is on the *piece* while the merge is onto `onto`, but `AcceptedRow.neuronId` means both
   "the root the tip is on" and "the root merged onto", so it needs splitting (or `onto` passed
   beside it). Also, an overlay with many
   parents, `CHAINS` updated; /simplify + /code-review; one sandbox run with the user.
5. **Help pages and a ready-made workflow** (a `shortcutWorkflow`, like `seam-aedes`).

## Benchmark: proofread orphans replayed (2026-11-30)

`scripts/probe-seam-deorphan.mjs`, reads only: 62 Aedes antennal-lobe orphans a team proofread
by hand (42 recorded "merged to an existing neuron", 20 "couldn't extend further"), 5–25 µm³,
stratified by volume. Each was searched at the last moment its root stood (`momentWithin`), so
before the proofreaders' edit, with the defaults (`Parent from (chunks)` 200, 3 chains, 6 links,
20 searches). **Right** = the chain's parent and the orphan are in one root today (a vote over
chunks; 181 of 183 votes ≥ 0.9). Answerable = the orphan's root today is ≥ 200 chunks: 41 of 42
"merged", 15 of 20 "couldn't extend" (people joined those later — one was easy to trace by hand).

| | best chain right | any of 3 right |
|---|---|---|
| merged (41) | 24 (59%) | 27 (66%) |
| couldn't extend (15) | 3 (20%) | 3 (20%) |

- **The chain score separates right from wrong**: median 0.77 for right chains, 0.11 for wrong.
  Best chain at score ≥ 0.5: 26 orphans, 22 right (85%); ≥ 0.8: 13, all right. Below 0.4 it is
  mostly wrong.
- **Parent size does not**: right and wrong parents both have a median of ~1,300 chunks, and
  only one wrong chain ended under 200. Raising `Parent from (chunks)` would not help.
- **Short chains are right more often**: one link 21/31, two 5/15, three or more 1/9.
- **No chain ended at a nucleus** — antennal-lobe neurons' cell bodies are elsewhere; every
  parent was by size.
- One large body (3,216 chunks when searched) took two orphans' best chains, both wrong — the
  case `N accepted into it` is there for.
- Time: median 107 s an orphan (21–217), one at a time, in Chrome on the development machine's GPU. One
  orphan failed on a CAVE 502 (`is_latest_roots`), not retried.
- 1 of 42 "merged" orphans is in a root of 70 chunks today, so it was not scored.

## Speed: where an orphan's time goes (2026-12-01)

Find Parent Neurons now prints Find Merge Candidates' timing report (`runClock.ts`, four stages of
its own: meshes, cleaning, the open-end model, nuclei). Measured with `probe-seam-deorphan.mjs
--together` on six orphans in one run, after a warm-up, in Chrome:

| Version | s an orphan | nucleus lookup, share of the work |
|---|---|---|
| one lookup per piece, a live query per root's own moment, waited for | 113 | 15% |
| a lookup per end, alongside the search | 87 | 35% (queued behind each other) |
| batched, one query at the orphan's moment | 76 | 16% |
| **the whole table read once per moment** (user, 2026-12-01) | **70** | under 5% |
| **two orphans walking at once through the one queue** (user, 2026-12-01) | **55** | under 5% |
| three at once | 52 | under 5% |
| **two walks, the pool measure on a second Python worker** (user, 2026-12-01) | **46** (against 52 on one, same hour) | under 5% |
| **three walks, two pool workers** (2026-12-02) | **40** (two: 46, four: 40, same hour) | under 5% |

- **Finding a piece's ends was never the cost**: meshes, cleaning and the open-end model were each
  under 5%, so reading the next orphan's ends ahead would buy at most ~13 s.
- **A live query's cost is its overhead, not its rows**, so the lookup reads the whole nucleus
  table at the orphan's moment, the next orphan's ahead (`nucleusTableAt`, checked against a
  `count=true` query), and answers every candidate locally; one root-by-root query a piece is the
  fallback (`nucleiHeldAt`).
- **The queue was starved, not slow.** One best-first walk knows its next piece only once the
  last is scored — ~3.5 ends at a time — so the Python workers sat at 50% (main) and 27%
  (assessor) of the run, measured by each lane's busy time. Several walks feed the same per-step
  queue Find Merge Candidates keeps full (`WALKS_AT_ONCE`, 2): each reads roots at its own
  orphan's moment on a view of one volume, sharing the chunk cache, models and clock. Two give
  55 s an orphan; three 52 s with the page at 4.1 GB, near what a tab holds, so two it is. The
  chains are the same (checked on the six, and one alone against two at once, to six places).
- **Two walks found two places that assumed one caller**, both in finding a piece's ends: two runs
  at once on the open-end model's WebGPU session never return (the run hung for good), and the
  window step's tiling cache holds one mesh and is asked by key after the first page ("no tiling
  cached"). One mesh's tips are now scored at a time, whoever asks (`openEnds.ts`' `tipScoring`) —
  which two Find Open Ends cards running together needed as well.
- **Not done**: `remembered` (`nuclei.ts`) still queues callers one query each, which is what the
  35% row measured; Find Open Ends reads through it. Find Parent Neurons no longer does — it asks
  once a piece, from the whole table — so it was left alone.
- **The pool measure was the bottleneck, and it is now on two workers** (`engine.ts`' `'pool'` lane,
  `docs/python-pyodide.md`). With two walks the main Python worker was busy 75% of the run, nearly
  all of it the measure (~0.67 s an end, with nothing else running: distance transform 31%, local
  moments 22%, enclosure 19%, centroids 12%). The measure holds nothing between calls, so it
  overflows onto a second worker once the main one holds two calls. An alternated A/B on the six
  (two, one, two, one, every run all 284 ends): 47.3 and 44.3 s against 50.4 and 52.5, **11%
  faster**, for ~0.4 GB more at the peak (4.6-4.9 GB against 4.0-4.6). The one-worker figure is
  below the table's 55 because the server was faster that evening; the table compares within one
  hour. Earlier the same afternoon the chunkedgraph answered 260-570 `roots_binary` requests a
  run with 502/503 (nginx) and runs lost 12-16 pieces, so any A/B is trusted only where every run
  searched every end.
- **With the measure on two workers, three walks pay and four do not** (2026-12-02, alternated
  2-3-4-2-3-4, every run all 284 ends, the chains identical in all six): two walks 49.2 and 43.3 s
  an orphan, three 40.2 and 39.0, four 40.1 and 40.2. Peaks: 4.6-5.0 GB, 4.7-5.4, 5.6-6.1. So
  `WALKS_AT_ONCE` is 3 (the user's memory ceiling, ~6 GB, allowed four). That four buys nothing
  says something is now saturated with three — which, a timeline at three would say — so an
  oldest-first queue at each stage could improve the order work finishes in, not the throughput.
- **Tried and reverted: a second patch box** (2026-12-02). With three walks, ends waited a median
  0.57 s (178 s in all) for the cutter's one box, and the cutter and the GPU were each ~60% busy,
  so the cutter was let hold two (`useAssessorBox`, two turns). An alternated A/B at three walks
  found nothing: two boxes 40.5 and 38.4 s an orphan, one box 38.3 and 38.4 (four walks with two
  boxes, once: 36.5). The wait was a symptom, not lost capacity: scoring already overlaps cutting
  and the GPU within an end (`assessor.inFlight`), so ends freed from the box queue at the GPU
  and the cutter instead.
- **Nothing saturates at three walks; the six orphans' longest chain does** (2026-12-02, a capture
  with the page's long tasks, event-loop lag and each Chrome process's CPU once a second). The
  main thread: long tasks over 18% of the run, lag median 0 ms (p90 46). The CPU: Chrome at a
  median 2.3 of 14 cores. The run: 240 s, while orphan 548280196 alone took 191 s — 20 pieces,
  93 ends, searched one after another — and the three 20-piece orphans hold most of the 658 s of
  orphan time. So six orphans measure their critical path, not throughput: a fourth walk only
  starts a long orphan sooner, and slows each a little. **Whether more walks pay on a real batch
  needs a larger set**, where the walks stay full; on this one, three are within ~50 s of the
  floor.
- **On 24 orphans, three walks are still the best** (2026-12-02, four from each volume bin of the
  sheet's merged orphans, 5-25 µm³, alternated 3-4-5-3; the chains identical in all four runs,
  1,200-1,202 ends, at most 2 failed requests a run). Three walks 43.8 and 43.4 s an orphan (17.5
  min for the 24), four 45.9, five 44.9; peaks 4.5-5.1 GB, 4.3, 4.4 (a second four-walk run
  reached 6.2 GB before a page reload from an edit elsewhere ended it). With the walks full, more of
  them only add waiting: the stages' work an orphan rose from 242-249 s to 317 (four) and 344
  (five), most of it in handing the patch box to Python (median 0.7 s an end, 1.2, 2.0). So the
  search is at capacity with three, and an oldest-first queue at each stage would change the
  order orphans finish in, not how many an hour. Faster now means less work an end: the search
  box (18%), the pool measure (18%), the hand-off to Python (14%).
- **Not done, measured:** the measure could crop its distance work to the query's bounding box
  grown by `POOL_MAX_DIST_UM` — bit-identical pool columns on six real boxes, the summary 432 →
  310 ms in CPython — but the code is SEAM's vendored `cutout.py`, so it is an ask of SEAM, not a
  change here. Restricting moments and enclosure to the pool's objects saves little (they hold
  ~55% of a box's voxels).
- What remains is the search Find Merge Candidates shares: measuring the pool, the search box, the
  assessor, already ~75% overlapped, with the chunk cache answering 88% of reads.

## Speed: most of a walk came after its answer (2026-12-02)

At ~0.88 s an end the search is as fast per end as Find Merge Candidates; the cost was ~50 ends
an orphan, and most were searched after the answer was in hand. Read off the saved runs (the
six-orphan timeline and the 62-orphan benchmark), nothing re-run:

- On the six timed orphans, **70% of the wall time (462 of 657 s) came after the best chain was
  complete**. A finished chain is taken only once nothing above it is left to search, so proving
  chains 2 and 3 at scores like 0.015 and 0.008 meant searching every partial chain above them.
- **28 of 62 orphans ran to the 20-piece budget**, taking 61% of all the time.
- **Right chains by rank: 27, 2, 1.** No right chain scored below 0.082; 42 of 183 chains scored
  below 0.05, none right.
- **26 of the 56 answerable orphans had a best chain of 0.5 or more** (22 right, the benchmark's
  own cut), taking 41% of the time at 12 searches each on average, though 20 of those best chains
  have one link. None of the 26 had a right alternative.

Built (user, 2026-12-02); timed below:

1. **`Stop at score`** (`ChainLimits.stopScore`, 0.5): a best chain at or above it ends the walk.
   The alternatives are the finished chains already queued (`ChainWalk.result`). A graph saved
   before it has no value for it and takes 0.5.
2. **`Least chain score` is 0.05**, from 0.001. A saved graph keeps the value it was saved with.
3. **Best chain first for every orphan** (`ChainWalk.next(1)`, `findParents.ts`' two turns): a
   walk is paused at its best chain, listed with `searched` empty, and resumed once no orphan is
   left to start (one list of turns, so no walker idles between the two). Same chains, same total work; the reviewer starts sooner.

**Timed on the 24 orphans (2026-12-02, one run, three walks, Chrome, no failed requests):**

| | before (same day) | now |
|---|---|---|
| s an orphan | 43.8 and 43.4 | **26.1** |
| ends searched | 1,200 | 719 |
| pieces searched | not recorded | 180 (7.5 an orphan) |
| chunk cache hit rate | 88% | 84% |
| peak memory | 4.5-5.1 GB | 5.1 GB |

- **No right chain was lost**: 16 of the 24 had a right chain before and the same 16 have one
  now (right as the 62-orphan benchmark scored each path). The best chain is the same for all 22
  orphans that still have one; the other two had only chains at 0.038 and 0.029, both wrong, and
  now read `budget` and `below floor`.
- 11 orphans stopped after one search, at a best chain of 0.5 or more. Eight still searched 16
  to 20 pieces: their best chains score 0.03 to 0.39, so neither rule ends them early.
- **Best chain first helps less than hoped.** Half the orphans had a chain listed after 234 s of
  628 (37%), all 22 after ~490 s (78%). The low-scoring orphans spend most of their budget in
  the first turn, proving a weak best chain, and hold a walker while they do. A cap on the
  first turn's pieces, the rest left to the second, would move the confident orphans forward.
- The cache's hit rate fell four points, less than feared; resuming in windows is not needed on
  this set.

One run, so the 26.1 s carries the server's mood that hour; the ends (719 against 1,200) do not.

Fixed on the way (code review): after a Clear Cache, `aging.maxAgeMs` was an age limit computed
at the run's start and held against the clock later in the run, so a run forgot ends it had
stored itself less far into the cleared run than it had now got. It is read at each question now.

To measure: the 24-orphan run again, for seconds an orphan and for whether any right chain is
lost. **"Same total work" in 3 is not checked**: an orphan's second turn opens a new view of the
volume, so its supervoxel-to-root lookups start from an empty memo, and by then the chunk cache
may have dropped its neighbourhood (every other orphan's first turn ran in between). The run
should record the chunk cache's hit rate (88% before) beside the seconds; if it falls, resume
paused walks in windows of 20-30 orphans rather than after all of them. The same goes for the
nucleus tables: four moments are kept (`wholeTables`), so a run with more distinct moments reads
each orphan's table once per turn. And **how soon the best chains are out is not timed either**:
the 30% above is when the best chain was complete, while a turn ends when it is taken (every
partial chain above it searched), and an orphan with no chain spends its whole budget in the
first turn.

Finished ends are remembered by chain path, not by the limits, so after one full run a
re-run at another floor or stop score answers from memory in seconds.

Not built: reading the next queued pieces' ends ahead (finding ends is 16% of walk time and does
not depend on the chain); `Assess top` 10-20 (the assessor stages are 44% of the stage work, but
a cap inflates the softmax, so the thresholds above would need re-measuring); a budget counted in
ends rather than pieces (one 40-end piece on a wrong chain cost 65 s).

## Review card and progress (2026-12-05)

Asked for by the user after the first real runs:

- **`Chains` lists every orphan at once**, all waiting, before a model is read. It used to
  arrive with the first finished orphan. Only the first time a list is searched in a session
  (`listedBefore`, marked by a run that ended with an answer): on a re-run, which a reject
  starts, it would take every chain off the card until the memory had answered. A re-run's
  first turn-end publish still lists the orphans not yet reached as waiting, as it always did.
- **Queued or being searched**: `Chains` carries `piece`, `ends_done` and `ends_total` for an
  orphan a walk is on (`saySearching`, at most one publish a second, a held-back one made when
  the second ends), and the card draws them as text and a bar while the node feeding `Chains` is
  running — a retired run leaves its partial, and its progress, standing. A 40-end piece took 65 s with nothing moving before.
- **An estimate under the score** (`bestChainEstimate`, `chains.ts`): a four-step staircase from
  the benchmark's 61 best chains, on best chains only, a label and never sorted or filtered on.
  The steps and their counts are in the code. The benchmark's results file is gone, so the
  counts are from the listing made on 2026-12-02; a refit needs the benchmark run again.
- **`Min score`, `Verdict`, `Sort by`** on the card (`arrangeRows`), data params because the
  cursor's fallback row is the first listed. They sit in a `filter` param group marked
  `affectsData`, which is what puts them behind a dashboard cell's ⚙ and on the expanded card's
  panel, where Proofread Merges' (presentational) ones are; the body draws them on the canvas
  card alone. Submit and the counts read every orphan. The fold and the fields are shared with
  Proofread Merges' card (`CardFilters.tsx`).
- **The row the cursor is on grows for its merge buttons** (`data-links`): at the list's fixed
  row height they pushed the id and facts out over the row's top. The list is not windowed, so
  one taller row costs nothing. **Not yet looked at in a browser** (jsdom lays nothing out).
- **A merge button is outlined by its link's weakness**: the red ramp over `1 − conf`
  (`sequentialColor`, by the theme), strongest for the weakest link.
- **Left as it is, to decide**: with a param group the expanded card and the pinned dock show a
  `Style` button and a 268px panel with one `Filter` tab, where Proofread Merges has a strip of
  fields across the top (`panelTabs` gives any grouped node the tabbed panel). A dashboard
  cell, the surface with the ⚙, is the same on both. Making a node whose only group is one
  `affectsData` group fall back to the strip would be a change to the shared panel policy.
- **The cursor's orphan stays listed whatever the filters say** (`arrangeRows`' `pinned`): a
  verdict under a `Verdict` pass, or a re-run whose first partial has not reached its chain yet
  under `Min score`, would otherwise put the cursor, and the Neuroglancer card, on another orphan.
- **A right-click copies** the orphan's id, or every id of the chain shown.
- **`Layers` holds the current orphan's contacts only**: with every orphan's drawn, the points
  of the others read as the current one's. The viewer takes the change in place.

## Phase 5 as built (2026-11-30)

- **`coda.science/seam-orphans`** (user, 2026-11-30): a shortcut with a workflow of its own
  (`aedesOrphans`, `seam/workflows.ts`), switching SEAM and CAVE on. Input IDs → Find Parent
  Neurons (Aedes' nucleus table, model download allowed) → Review Orphans, with the dotted
  `Rejected` wire back, and a Neuroglancer card on `Current` and `Layers`, sharing a dashboard tab
  with the review card — the review end is `seam-aedes`' own (`viewerCard`, `reviewLayout`).
- **Input IDs opens empty** (user): there is no known set of Aedes orphans to show, and the
  orphans are the reader's. `shortcutWorkflows.test.ts` already excuses the `ids` card's error.
- The help pages were written with phases 2–4; both now name the link.

## Submit for every parent at once (2026-12-05)

One parent a Submit was the bottleneck once the search got faster (user, 2026-12-05). Now one
press plans every parent with merges left and lists every accepted chain in one overlay.

- **A row per chain, merged whole** (user): one tick per row, ready rows ticked. A chain with any
  piece the check refuses is listed with that piece and why, unticked, and sends nothing — the
  piece named is the one nearest the parent with a reason of its own, since `parent-refused` is
  the effect (`orphanMergeRows`, `orphanSubmit.ts`). `already-merged` and `joined` leave a chain
  whole; a chain with nothing left to send is not listed. Ticked rows become merges through
  `tickedWith`, so a piece `piecesOf` placed onto another chain's piece takes that piece along
  (`tickedMerges`).
- **The viewer shows the picked chain alone** (user): its parent see-through, its pieces, its
  merge lines, the camera framed on its merges and contacts. Picking a row is a new scene and a
  new camera; a tick changes no scene. ↑/↓ walk the list (`OrphanConfirm.tsx`).
- **One check for all parents** (`planNeurons`, `mergePlan.ts`): `planMerges` per parent,
  `NEURONS_IN_FLIGHT` (2) at a time, the chunkedgraph, permission and anchor volume asked once.
  The first parent whose check cannot be made ends the check, named: such a failure is about the
  datastack or the reader. One progress count across them.
- **One batch, one pool** (user; `prepareBatch`, `mergeBatch.ts`): every parent's ticked merges
  run out of the one `MERGES_IN_FLIGHT`, each parent keeping its own group and root. A chain's
  merges share roots, so a lone parent keeps few out — three chains of three keep six where one
  keeps two (`mergeBatch.test.ts`, "several neurons"). `prepareBatch` refuses two plans for one
  neuron, two datastacks, and a piece that is another neuron of the batch (`parentTrees` already
  holds those back). **The first failure still stops the whole batch**, whichever parent it was
  about — the 2026-11-15 rule, unchanged.
- **The session holds plans, not a plan**: `SubmitRequest.reviewedRoots`, `plans`, `neuronRoots`
  by reviewed root; `stateOf` may return `chains`, which picks the orphan overlay. Proofread
  Merges passes one root and draws `MergeConfirm` as before. What the two overlays share is in
  `confirmParts.tsx`.
- **What the reviews changed** (2× simplify, 2× code review, 2026-12-05):
  - **A parent whose check fails holds back its own chains only** (`planNeurons`' `failed`,
    listed `parent not checked` with why); Submit fails whole only where no parent can be checked.
    The anchors of every parent share one `ANCHORS_IN_FLIGHT` (`sharedServices`), so six parents
    are checked at once (`NEURONS_IN_FLIGHT`), and the progress total starts from every parent's
    accepted pieces, so it only settles, never grows.
  - **A chain is ticked with the chains it needs**: on a shared tree `piecesOf` can place one
    chain's piece onto another's (`needs`, `tickRow`, `keptTicks`); a chain needing a refused one
    is refused for it, and so is one whose `joined` piece goes in with a refused piece (followed
    through `RejectedMerge.onto`). `IN_ANYWAY` (beside `PlanRefusal`) says which refusals leave a
    piece going in; the plan's "would take in pieces no longer accepted" case is now its own
    refusal, `takes-unaccepted`, not `joined`.
  - **A chain that would join its parent to another neuron under review is refused**
    (`joins-neuron`): the piece is `joinsNeuron`, or under another parent's root now. Without it,
    `prepareBatch` would refuse the whole Submit at Merge. `prepareBatch` itself also refuses two
    parents under one root now, a piece under a parent's root, a merge waiting on another
    parent's piece, and one piece root holding two parents' pieces.
  - **The record is appended whole during a batch and shortened once as it ends**, keeping every
    neuron the batch merged into (`shortenRecord`): shortened per append, a batch into more than
    `RECORD_KEPT_NEURONS` parents cut down its own first parents' rows while still sending.
  - The two overlays share `confirmParts.tsx`; the overlay is chosen by `SubmitRequest.overlay`,
    never by whether chains came back. `prepareMerges` (one plan) is a test helper now.
- **Not looked at in a browser yet**, and no live write made: the batch was only run against the
  fake segmentation in the tests.

## Help improve (2026-12-05)

Review Orphans sends to SEAM's verdict log as Proofread Merges does, on the press: an accepted
chain's links, the candidates ranked above them, and a rejected one-link chain. Decisions and wiring in
[seam-verdict-log-plan.md](seam-verdict-log-plan.md), "Review Orphans' records".

## Phase 4 as built (2026-11-30)

*Superseded in part by the section above: Submit no longer goes one parent at a time.*

- **One parent at a time** (user, 2026-11-30): Submit opens Proofread Merges' own session for
  the first parent with merges left; the button then names the next. Once a parent's overlay
  has been shown, it goes to the back of the line (per card, for the session; a check cancelled
  before the overlay moves nothing), so a parent that cannot be finished never holds up the rest. The plan, anchors, batch, record and overlay are
  unchanged, on the one write chain; the card and the shared button (`SubmitControls.tsx`) are
  openers in `CHAINS`, and the gate is one function (`pressSubmit`).
- **The chains turned around are a Proofread queue** (`orphanSubmit.ts`): per piece `P` merged
  onto `O`, a tip on `O` (seeded with the parent) whose candidate is `P`, Accept on
  `verdictKey(O, P)`. The tip is not really on `O`, but nothing on Submit's path reads where a
  tip is; the contact's two supervoxels are swapped to match, and `endUid` is the real end on
  `P` that found the contact, so a `Merges` row traces back to `Links`. **So `AcceptedRow.neuronId` did
  not need splitting.**
- **`SubmitRequest.stateOf`** (required): the one change to the session. It reads the card's
  queue and verdicts live, at every plan, in one reading — for both cards.
- The card declares `merges` (unrecorded) and publishes `Merges`; one record for every parent,
  each entry naming its own, readable even with the chains unwired. A chain whose pieces are all
  merged *into its parent* (`mergedAs === 'merged'`) reads `✓ merged`, one with some
  (`merged` or `joined`: the batch sends from the tips in) `part merged`. Either way its accept is
  fixed, and no other chain of its orphan can be accepted; with the Dataset away, the record is
  read for the datastack its last entry names, so the locks hold. `Chains` and `Links` are
  optional inputs, so `Merges` publishes with them unwired. Undo can still take it off (`verdicts` is an
  undo step); Submit would then plan nothing for it, since its pieces are merged.
- **Not built**: following a parent somebody else edited (Submit refuses `neuron-outdated`); the
  overlay still says `tip` and `rank` for a turned-around row. A contact found on an earlier
  piece of the chain (the search read the chain as one object) can be refused
  `candidate-absent` rather than merged — never merged in the wrong place.

## Phase 3 as built (2026-11-30)

- **Verdicts are Accept, Reject and Unsure** on the whole chain (D4), keyed by the chain's path
  (`pathKey`). Ignore and Ends, Proofread Merges' other two, have no meaning for a chain. **One
  accepted chain per orphan**: accepting another clears the first.
- **`Rejected` is read by reference** by Find Parent Neurons' new `Review` input
  (`producedBy: seam:reviewOrphans`), answered from the params alone (`asReference`) and holding
  the rejects only, so an accept or an unsure re-runs nothing upstream. Each orphan's walk gets
  its rejected paths (`ChainWalk`'s `rejected`).
- **`Current`** reuses Proofread Merges' schema and the Neuroglancer card's parts: the orphan
  `candidate` (orange), the pieces `accepted` (green), the parent `neuron` (blue), the camera on
  link `step`'s best contact (`controlSchema`, `data/neuroglancer/control.ts`). **`Layers`** is
  every link of every listed chain (`scene.ts`' `chainContactLayer`), coloured by rank and
  never by verdict — the whole set, so neither a click nor a verdict rebuilds the scene.
  (Since 2026-12-05 the current orphan's alone: "Review card and progress".)
- **Accepted chains are checked before Submit** (`acceptedSummary`, over `parentTrees`): a row
  says `joins two parents` where Submit would refuse it, and how many accepted chains reach its
  parent.
- A `Dataset` input is declared now, unread, for phase 4's Submit.
- **Rejects are handed over, not written straight in** (`sent`, unrecorded): the card copies
  the rejects into `sent` — which `Rejected` publishes — only while Find Parent Neurons is not
  running, then runs it. A reject mid-search would otherwise move its key and restart the walk;
  and an undo of a reject is handed on the same way. A reference that answers nothing is keyed
  as no wire (`scheduler.ts`), so wiring `Rejected` with nothing rejected re-runs nothing.
- A rejected chain the search passes over is no longer listed; its row offers **↺ N rejected**
  to take the rejects back.
- **The card** borrows Proofread Merges' list styles, keys (`useReviewKeys`: Q, W, Y, G) and hover;
  no embedded viewer (it asks for a Neuroglancer card on `Current`), no filters (added
  2026-12-05), no windowing.
- **Not yet**: the verdicts do not follow an edited root (a different root makes a different
  path, so the verdict simply stops applying); Submit is phase 4.

## Phase 2 as built (2026-11-30)

What changed from the design above, and why:

- **Orphans one after another, a piece's ends four at once**, not orphans side by side. The search
  volume reads at one moment at a time (`forgetRoots`), and each orphan has its own (`Searched
  at`). The walk still has one search in flight per orphan.
- **Called, not copied.** Find Open Ends' per-mesh work is `meshOpenEnds` / `openOpenEndModel` /
  `tipRuleFrom` (`openEnds.ts`), and Find Merge Candidates' end searcher is `endSearcher`
  (`endSearch.ts`), moved out of `searchAndScore` unchanged. Both nodes now call them.
- **The recipe**: mesh (`fetchMeshesFor`) → Clean Meshes' decimation (8 rays, `Decimate to` 0.2) →
  Clean Meshes' `Drop internal membrane` → `meshOpenEnds`, prune 2 µm, no soma mask (no orphan or
  piece below the parent size has a soma to mask). A piece's ends are kept for the session
  (`endsMemo`), and a searched end goes into Find Merge Candidates' memory of finished ends, keyed
  the same way.
- **Outputs are `Chains`, `Links` and `Candidates`**, not the `Tips` table: the review card reads
  chains, and `Links` carries every contact Submit will need (`end_uid`, contact, `cand_sv`,
  `tip_sv`). `Candidates` is every searched end's list, as Find Merge Candidates publishes it.
  Both tables name a chain by its path (`pathKey`, `/`-joined), the spelling the walk's rejected
  set uses; `chainsFromTables` reads them back into chains for the card and `parentTrees`.
- **Published per orphan**, as each one finishes (throttled to `PUBLISH_INTERVAL_MS`): `Chains`
  and `Links` change only then, and a publish per piece would re-stack every orphan's
  `Candidates` each time.
- **Clear Cache is a moment** (`clearedAt`, per datastack): nothing the node kept from before it
  is read again, whether or not the clearing run reached it, since the walk cannot forget pieces
  up front the way Find Merge Candidates does. A piece whose mesh arrived short is not kept.
- An orphan whose own search failed is listed `could not be searched`, never "no candidates".
- **Shared, not copied** (first review round): the search params, model choice, `momentsOf` and
  `runIdentity` (`searchShared.ts`), `heldFor`/`pieceKeys` (`endMemory.ts`), the assessor opener
  and the searcher's `ends`/`recall` (`endSearch.ts`), `readNuclei` and `tipRuleOf`
  (`openEnds.ts`), and Clean Meshes' one pass and typed defaults (`cleanMeshesPass`,
  `MESH_CLEAN_DEFAULTS`). Find Merge Candidates calls the same ones.
- **An assessor is required** (no "None"): a link is scored by its `conf`.
- **Nucleus lookup for candidates** of at least `Nucleus lookup from (chunks)` (default 10, a guess)
  and below the parent size, through `somataLive`.

## Decisions (user, 2026-11-29)

| # | Question | Decision |
| --- | --- | --- |
| D1 | What counts as the parent? | **A piece with a nucleus in the dataset's nucleus table, or at least N level-2 chunks.** N is a param, well above 41, since a "medium" orphan can be over 41. Its default is to be chosen by eye on the first real runs, since there is no benchmark (D6). |
| D2 | Search strategy | **Best-first by chain product.** Up to 3 finished chains kept per orphan for paging, at most 6 links, a budget of 20 pieces searched per orphan. |
| D3 | New nodes, or a mode of the existing two? | **Two new nodes: Find Parent Neurons (`seam:findParents`) and Review Orphans (`seam:reviewOrphans`).** They share the search core, `pieces.ts`, the merge plan and the write chain, but not the tip-based card. |
| D6 | Benchmark from edit history first? | **No.** Build, and judge the chains by eye while reviewing. Phase 0 is dropped, so the risks above stay open: the chain score, the floor and N are first guesses, made params so they can be changed without a release. |

| D4 | Accept granularity | **Whole chain only** (user, 2026-11-30: "we want to be efficient"). No "cut here", no per-link verdicts. |
| D5 | Where the orphan list comes from | **Any `Neurons` input** (user, 2026-11-30). So the node finds every piece's ends itself, with one recipe whose settings are params, rather than re-running an ends chain above it (see "The input, and the ends recipe"). An orphan that is already a parent is listed, not searched, and warned about. |

## A reject no longer blanks rows (2026-12-05)

A reject re-runs Find Parent Neurons, which walked every orphan again and published each as
waiting until its walk was done: rows blanked across the card, and the rejected orphan's row had
no chain (and, sorted by score, dropped to the bottom) until its next best was found. Now a
re-run of a list starts every orphan from the last finished run's answer (`listedBefore` holds
it, `startOf`), marked as still to be redone, so each row changes only when its own walk answers.
The rejected chain stays in view, its score struck out, reading "rejected — looking for the next
best", until the new answer arrives. Clear Cache still lists afresh.

## A rejected chain stays on its row (2026-12-05)

The user asked for a rejected chain to stay in the row's list, with `›` pulsing while chains new
since the reject wait to be looked at, until one is accepted or all are seen. Decided with the user:

- **The search keeps it, not the card.** `ChainWalk` still passes a rejected chain over (it never
  counts against `maxChains` and is never queued) but keeps what it finds again apart
  (`OrphanChains.rejected`). `Chains` lists those among the orphan's chains by score, with no
  `rank` and `rejected` true, and `Links` carries their links. So a rejected chain comes back after
  a re-run or a reload, as long as the walk finds it again; one it never reaches is gone, and the
  row's "↺ N rejected" still offers to take the reject back. A walk paused at its best chain keeps
  the last answer's rejected chains it has not found again yet (`keepRejected`), so one reached
  only in the second turn does not leave the row between the turns.
- **Looked at is per session** (`LOOKED` in `OrphanBody.tsx`, a store by card): the chain in view
  is marked. After a reload every such row pulses again.
- **The keys come back.** `freshChains` (an orphan with a reject, no accept, and a chain with no
  verdict not looked at) also makes a row `nextToJudge`'s, and the keys land on its first such
  chain. A non-current row's `›` goes there too.

The struck-out score now marks any rejected chain shown (`data-verdict='reject'`), not only one
being replaced.

After review: `startOf` sorts the last answer's chains by the rejects as they now stand, so a
chain just rejected is published as one (no `rank`) from a re-run's first moment, and one taken
back as a chain again. A row whose listed chains are all rejected says "no other chain" once the
search is done. A rejected chain below a walk that stops early (`Stop at score`, budget) is not
reached, so it leaves the row; the help says so rather than carrying it past a finished walk.
`Min score` and `Sort by score` read the orphan's best chain not rejected (user, 2026-12-05), so
after a reject a row may move under score sort; the cursor's row stays listed (`pinned`).

## Following an edit made from the card (planned 2026-12-06, built 2026-12-07)

**The problem.** The user split the parent of a listed chain with `K`. The split gallery wrote it
and announced the retired root (`announceEdit`, `data/cave/rootEdits.ts`), but only Proofread
Merges listens for that. Review Orphans kept the old parent: `Current` still named it, so the
Neuroglancer card showed the old root next to the gallery's two new ones. A re-run of Find Parent
Neurons does not help either, since each orphan is searched at its own moment (`Searched at`),
when the old root still existed. Only ⟳ moves that moment, and it searches the orphan afresh.

Decided with the user (2026-12-06):

- **A broken chain is kept, tagged, and skipped by Submit.** A chain is broken when a split puts
  the two contacts of one of its pieces (towards the orphan and towards the parent) on different
  parts, or a contact on no object. The row keeps it and its verdict, tagged with the piece that
  broke it. Submit refuses the chain as it already refuses one with a piece it cannot merge.
- **Each chain follows its own part of a split parent.** When different orphans' chains meet
  different parts of a split parent, each chain takes the part it meets. One parent can become
  two, each with its own Submit plan.
- **Announced edits only.** Only edits announced in this tab are followed: the split gallery's,
  certain, and the Neuroglancer card's multicut, suggested. There is no currency check of the
  chains. An edit made elsewhere is caught by Submit's own check (`mergePlan.ts`), which refuses an
  outdated root as it does now.

### Why the existing follow entries are not used

Proofread Merges records a follow in the merge record: `FollowEntry` moves the neuron to one root,
and `PieceFollow` moves a piece. Review Orphans' Submit plans per parent, so the parent would be
the "neuron" there, and a `FollowEntry` gives it exactly one root. "Each chain its own part" needs
the parent's new root to depend on the chain. A chain meets its parent at one contact, so the
contact's supervoxel decides it.

### What is read and kept

A split cuts the links between supervoxels and never changes a supervoxel. Every link of a chain
(`X → Y`) has contacts (`LinkContact`), each with a supervoxel on each side: `tipSv` on `X`,
`candSv` on `Y`. So each piece has **anchors**: the `candSv` of the link into it (the orphan has
none) and the `tipSv` of the link out of it (the parent has none).

- **On an announcement**, the card finds every listed chain (rejected chains included) whose ids,
  as last followed, include a retired root. It reads the roots of those chains' anchors in one
  `supervoxelRoots` call at the server's now (reads only). If none moved, nothing is written. That
  is the check for a suggested edit, so certain and suggested edits take one path.
- **Kept in a new param, `followed`**: the retired roots, and each anchor supervoxel's root at its
  last reading. It is `internal` and `unrecorded`, like `merges`: an undo must not rewind what the
  server says. It is not in the merge record, because a reading is not a merge and `mergedSoFar`
  should not have to read past it.
- **The last reading wins.** An Undo in the split gallery announces the two new roots as retired.
  The anchors are read again and point at the old root, so the chain goes back without a loop
  through the follows.

### One derivation: a chain as it stands now

`chainNow(chain, followed)` is pure, in a new headless module (`packs/seam/orphanFollow.ts`). A
piece whose id was never retired stays as it is. For a retired one:

- Take the first contact on the link into it whose `candSv` shares a root now with the `tipSv` of
  some contact on the link out of it. That root is the piece's id now. The orphan uses its outgoing
  anchors alone, and the parent its incoming ones, so each chain takes its own part of a split
  parent.
- A link keeps only the contacts whose two supervoxels are on its two ends' roots now. If a link
  has no contact left, the chain is **broken** at that piece.
- If a contact has no supervoxels (a table written before they were published), the piece cannot
  be followed: broken, with that reason.

Read by:

- `currentTable`: `Current` names the roots now, so the Neuroglancer card drops the old root.
  The contact layer (`chainContactLayer`) keeps the chain as found: contact positions do not move,
  and its descriptions name the ids the search found.
- `orphanSubmit`: it builds its trees from the chains as they stand now, so a chain into a split
  parent's other part lands in that part's tree. A broken chain is refused, with its piece and
  reason on the overlay row.
- `submitStanding`, through the same chains.
- The row: a `followed an edit` tag, titled with old → new ids, or `broken by an edit`.

**Kept on the ids as found:**

- verdicts (`pathKey`)
- the rejects handed to the search
- the published `Chains`/`Links`/`Verdicts`
- Help improve's records

These all describe the search at the orphan's moment, so a verdict carries over to the followed
chain with no rewriting. ⟳ in Find Parent Neurons searches at a new moment and finds new ids. The
readings then match nothing, and do no harm.

### Known limit

A chain Submit has already merged, followed by a split of its parent: the record files those merges
under the old parent id, so the row's `✓ merged` may drop. A Submit would find the piece already in
the parent's root now, and its plan refuses that merge as the same segment. Nothing is sent twice.
This is left as it is unless it turns up in use.

The split-off part stays in the Neuroglancer card's selection, where the gallery put it
(`showInCard`). Whether to take it out after a follow is to be decided once it has been seen.

### Phases

1. **Headless.** `orphanFollow.ts`:
   - anchors of a chain
   - `readFollow` (services injected, as `followEdit.ts`)
   - the param's text form
   - `chainNow`

   Tests:
   - a middle piece followed
   - a piece broken by its two contacts parting
   - a split parent taken per chain
   - an Undo back
   - a contact on no object
   - no supervoxels
   - a second edit of a followed root
2. **Card.**
   - the `followed` param on `seam:reviewOrphans`; `evaluate` builds `Current` from `chainNow`
     (the contact layer keeps the chain as found)
   - in `OrphanBody`: listen with `onEdit`, read, write the param
   - the two row tags

   Card tests: `announceEdit` → the param is written, `Current` names the new root, and a broken
   chain is tagged.
3. **Submit.** `orphanSubmit` and `submitStanding` take the chains as they stand now; a broken
   chain is refused. Tests: two orphans into a split parent make two trees; a broken chain's row is
   refused.
4. **Help and this doc.**
   - `reviewOrphans.md`: what is followed, what breaks a chain, that an edit made elsewhere is
     not followed
   - this section turned into "as built"

Submit is on the write path, so the change gets one /simplify and one /code-review medium, and a
second review if something big turns up. Everything the card adds reads only: a `supervoxelRoots`
lookup.

### As built (2026-12-07)

The pieces are as planned: `packs/seam/orphanFollow.ts` (`chainNow`, `affectedBy`,
`unreadAnchors`, `followReading`, the `FOLLOWED_PARAM` "Edits followed" on `seam:reviewOrphans`),
the listener in `OrphanBody.tsx`, and `orphanSubmit` reading `chainNow`. The one read,
`readRoots`, sits in `followEdit.ts` beside Proofread Merges' follow and shares its lookup.
`recordRoots` is in `mergeRecord.ts`. These were found while building:

- **The card never follows its own merges.** Submit's merges retire roots too, and a Neuroglancer
  card showing them announces those as edits. A follow on top would move a parent away from what
  the merge record says it is (`mergedSoFar`). So any root the record touched or made
  (`recordRoots`) is dropped from an announcement, and a chain Submit has merged any of (`locked`)
  is not followed.
- **Chains published after an edit are followed too.** A resumed walk, or a re-run after a reject,
  still searches at the orphan's moment, so it publishes the retired ids again. Their anchors are
  read once each per session (`asked`), with no announcement. Until they are read, `chainNow`
  leaves the chain as found, and Submit's check refuses the outdated root.
- **The verdict's key travels with the chain.** `ChainNow.found` holds the path the chain was
  found on, and `foundKey` reads it. The Submit overlay's rows, `conflicting`, `merged` and `locked`
  are all keyed by it, so the card's rows still match Submit after a follow.
- **A broken chain goes into no parent tree** and is listed on the overlay, refused with reason
  `broken`. If every accepted chain is broken, the Submit button says so.
- **A notice** says how many chains an announced edit changed and how many it broke. Nothing is
  said, and nothing written, when the readings move no chain: a suggested edit that did not happen.

After review (2026-12-07):

- **A suggested edit retires only what its readings show gone** (`followReading`). A layer
  swapped by hand reads back onto the same roots and retires nothing. Only a certain edit (the
  split gallery's) breaks a chain whose tables carry no supervoxels.
- **An Undo repairs a broken chain.** `affectedBy` finds a chain by its anchors' last readings,
  not by `chainNow`'s path, which keeps the found ids where the chain is broken.
- **Two neighbours merged into one root are one piece**, the link between them made. Otherwise
  Submit would plan a merge of a root onto itself.
- **`recordRoots` holds only merges that retired roots** (`merged`, `unknown`). A refused or
  already-merged entry leaves its roots live, and a later split of them is followed.
- The catch-up read keeps the listener's rules (not under a Submit, no merged chain), and starts
  afresh for another Dataset.

After the second review (2026-12-07):

- **Follows run one at a time, in order** (`queue` in `OrphanBody.tsx`). Each works out what to
  read from the param as the last one left it, so an Undo pressed while the split's read is out
  finds what the split did.
- **An edit announced under a Submit, or while signed out, is held**, and followed once that
  ends. A read that comes back under a Submit writes nothing and is held again.
- **A root met again cuts the chain back** to where it was first met, so an orphan merged straight
  into its parent leaves no loop. A chain with no link left goes into no Submit tree.
- `Current`'s camera stays on the found chain's link, the one the card highlights, since a follow
  can make two links one.
- A failed read of new chains' anchors is asked again after a minute (`RETRY_UNREAD_MS`).
- A row whose parent was followed shows no size: the size the search read was the body before the
  split.

Left as they are: a chain Submit has merged part of is still moved by `chainNow` when a piece it
shares with an open chain is split, since `locked` is read off chains `chainNow` has already
placed. And a chain broken as `unanchored` is not repaired by an Undo, as there are no anchors to
read; its message points to ⟳.


## A re-run publishes at once (2026-12-07)

The user saw the Neuroglancer card stick on an orphan for seconds: clicking another row, Q/W or E
moved the card's cursor and nothing else. A reject (W) re-runs Find Parent Neurons, which moves
its key, and a re-run said nothing until its first orphan finished a turn (`somethingSaid`),
after the models, the moments and the segmentation had opened. With no partial and no answer for
its new key, Review Orphans had no input to be evaluated against: no derive
(`derivePreviews` needs a partial) and no walk (it waits on the search). So `Current` stood on
the last orphan.

The silence dates from when a re-run started every orphan as waiting, which would have blanked the
card. Since `startOf` a re-run starts from the last chains, so it now publishes those at once, as a
first run publishes its waiting list, and the card is derived from that partial at every click.

## Rejects sent is bookkeeping, and the search runs as auto-run says (2026-12-07)

The user could not clear `Rejects sent` in the inspector: the card writes it back from the
verdicts whenever the two differ, and ran Find Parent Neurons itself (`runNode`), auto-run off or
not. Decided with the user:

- **`sent` is not in the inspector.** A new `ParamBase.bookkeeping` keeps a param a card holds in
  step with another out of the inspector, where `internal` alone still shows it. Still saved, and
  in the key. Rejects are taken back on the card: a row's `↺ N rejected`, or all at once by
  **Clear verdicts** (below).
- **The card no longer runs the search.** Writing `sent` is an edit like any other: with auto-run
  on the next full pass re-runs the search, with it off the search goes stale until Run.
- **Clear verdicts** (user, 2026-12-07), at the card's foot, asked in place as Proofread Merges'
  Start over is: every verdict and the cursor, one undo step, and the session's looked-at marks.
  It keeps the merge record, the accepts of chains Submit has merged any of (`locked`), and the
  edits followed. It replaced a "take back all rejects" button.

## The age of `Searched at`, on the card (2026-12-07)

The user found no ⟳ on Find Parent Neurons. It lived in the foot's `cached 3d ago` line, which
appears only once a node has a fetch time, and a fetch time is written with a result when a run
finishes. Results are not kept across a reload, so the card a reader opens days later, wanting
to search at the present, had no ⟳ until a whole run at the old moments was over.

Now a run record can say how old it is (`ParamBase.recordedSince`), and `Searched at` does: its
oldest moment. The foot draws that as `searched 3d ago ⟳` (`RecordAge`) in place of the cache
line, from the record, so it is there before anything runs. The ⟳ and the right-click menu are
the cache line's own. It covers Find Merge Candidates too.

