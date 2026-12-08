# Searching at the present by default — plan

Status: **built and reviewed** (2026-12-07): phases 1–4. Follows [seam-live-plan.md](seam-live-plan.md), whose
phase 3 made `Searched at` a run record that pins each neuron's moment across reloads. This plan
makes "the present, once per session" the default, with the pin kept as an option.

## The problem

Find Parent Neurons and Find Merge Candidates search each neuron at the moment kept for it in
`Searched at`. A neuron searched once keeps that moment for good, so a workflow opened days later
still searches the segmentation as it stood then. Other people's edits since are invisible until
somebody presses the card's ⟳, and the only thing that says so is the foot's
**searched 3d ago ⟳** line (built 2026-12-06).

The 2026-11-18 decision chose pinning so that saved verdicts keep naming what the search finds
(seam-live-plan.md, "Why a param"). This plan measures what that costs and what it buys.

## What pinning buys, and what it does not

- **It saves no work across a reload.** The memory of finished ends (`endMemory.ts`: a `ByteLru`
  and a module `Map`) is gone after a reload, and the scheduler's result cache is too
  (`core.md`, "Three caches"). The first run after a reload searches every neuron again, pinned or
  not: about 26 s per orphan on Find Parent Neurons (see the de-orphan benchmark, 2026-12-02).
- **Within a session it is what keeps a reject fast.** A reject re-runs the search, and the re-run
  is answered from memory, which is keyed by the neuron's moment (`RunIdentity.moment`). A run at a
  new "now" each time would miss memory and search every orphan again.
- **It keeps verdicts matching, but most would match anyway.** Verdicts name root ids: Review
  Orphans by the path a chain was found on (`foundKey`), Proofread Merges by `neuron/candidate`
  (`verdictKey`). A root id changes only where somebody edited. A chain through untouched roots
  comes back with the same ids, so its verdict still applies. The verdicts that stop matching are
  on chains through edited roots, and those are the ones worth judging again.
- **It is still needed to reproduce a run**: a shared workflow that should show a colleague the
  chains you judged, or a benchmark.

## The proposal

### A mode on `Searched at`, read only when a neuron is first met in a page load

A new enum param on both search nodes, next to `Searched at`: **`Search at`**:

| Value | A neuron first met in this page load is searched at |
| --- | --- |
| **Present** (default) | the present |
| **Saved moment** | its entry in `Searched at`, else the present |

- **The moment is fixed for the rest of the session either way.** A module set in
  `rootMoment.ts`, `sessionMoments` (`root|moment`: a root id and a millisecond name one neuron's moment on any
  datastack), holds every moment `momentsOf`
  searched at in this page load, in both modes (`noteSessionMoments`). Under Present an entry in
  `Searched at` is honoured only where it is in that set (`honouredMoments`). So rejects stay
  fast.
- **As built: a moment is honoured where the record and the session agree, never the session
  alone.** The plan had the session map win over everything, so two nodes would share a neuron's
  moment. But then the ⟳, which empties the record, would find the old moment still in the map and
  search there again — and the store's `refreshNode` cannot reach a pack's module map without a
  new hook. Asking for the record entry *and* its presence in the set makes the ⟳ work with no
  hook: an emptied record has nothing to honour. The cost is that the two nodes do not share a
  moment; they search different things (orphans, a neuron's ends) and rarely the same root.
- **Switching the mode changes nothing until the next page load**: every entry a run used this
  load is in the set, so Present honours it as Saved moment does. That is why the param is
  `presentational` and out of the key: it decides only the moment of a neuron no run has met in
  this load, and that run has no cached answer to disagree with.
- **`Searched at` is still written**, with the moment used. Under **Saved moment** it is what the
  next load reads. Under **Present** it is what the foot's age line reads, and what a switch to
  **Saved moment** keeps.
- **The ⟳ still means "search at the present"** in both modes: it empties the record.
- **An extended piece edited since it was accepted moves its neuron back** (second
  /code-review): a piece is read at its neuron's moment (`aliasOf`), so under Present a piece
  somebody edited between sessions would be rooted as another root's supervoxels. `momentsOf`
  takes each neuron's pieces (`piecesOf`, from Find Merge Candidates; Find Parent Neurons finds its
  pieces afresh each run and passes none), asks their lives in the same `rootLives` call, and moves
  the neuron's moment to just before the first such edit (`beforePieceEdits`), said with
  `noLongerCurrent`. A piece edited before its neuron was made cannot have been accepted on it, and
  is left. Find Merge Candidates now places the pieces once before the moments, for this.
- **The foot's age line reads the same rule** (second /simplify pass): `ParamBase.recordedSince`
  takes the node's params, and `Searched at`'s honours only what `honouredMoments` does. Straight
  after a reload under Present it shows nothing, since the next run searches at the present. The
  card reads it again when the run's state changes too, since a run can note moments without
  writing the record (every moment already its entry).
- **Where the chunkedgraph cannot be asked**, the run goes on at the record's moments in either
  mode, as before, and says so: an old moment beats no answer. Those moments are noted
  **unchecked** (`noteSessionMoments(…, false)`): the age line counts them, since the run did read
  that segmentation, but the search does not, so once the chunkedgraph answers again Present
  searches at the present (first /simplify pass; the age line, first /code-review).
- A replaced root is unchanged: it is read at the last moment it was current, which is the same
  answer in both modes (`momentWithin`).

**Invariant 4's exception widens slightly.** Today: the same key means the same neurons, and a
record entry is what the run that wrote it used. Under **Present** an entry from an earlier load
is not used, so the record is no longer the whole input. This holds where it matters: the
result cache lives for one session, and within a session `sessionMoments` decides. Recorded in
`invariants.md` and `core.md`.

### Saying which verdicts no longer apply

Today only a rejected chain that the search did not find again is shown (**↺ N rejected** on the
orphan's row). Extend it to every verdict, on both review cards:

- **Review Orphans** (`unfoundVerdicts`, `orphanReview.ts`): an accept or unsure whose found path
  is not among the orphan's listed chains, once that orphan's search is done (`searched` true). Not
  a reject (passing over a chain is what a reject asks for), not a locked chain (merged by this
  card), not an orphan no longer listed. A chain followed after an edit keeps its found key, so it
  is still listed and never counted.
- **Proofread Merges**: a verdict whose `neuron/candidate` pair is not among the candidates.
- **Shown** in the foot as "12 verdicts on chains no longer found", with its own button that
  clears those only. Review Orphans' **Clear verdicts** stays as it is.

### What does not change

- Following an edit announced in this tab (`orphanFollow.ts`) is still how a split or merge made
  mid-session reaches the chains.
- The merge record, Submit and the currency checks already read at the server's own now.
- A merged orphan's root is gone in both modes, so it is read at its last moment and shown
  ✓ merged.

## What will bite, quietly

- **A chain can change with no root in it edited.** If someone merges a nearby fragment into a big
  neuron, the walk can rank a different chain first, and under a budget it may not reach the old
  one at all. Its verdict then counts as "no longer found", which is true, though nothing on the
  chain itself changed.
- **"No longer found" must wait for the orphan's search to finish**, or every verdict counts while
  the run is under way. A cancelled search finishes nothing.
- **The followed-edits param (`followed`) from an earlier session** names roots a fresh search
  will never find, so it does nothing, but it stays in the file. **Left** (phase 1): pruning it
  would need the card to know a run searched afresh, and a few hundred bytes do no harm.
- **A run outside the store (MCP)** writes no record, and `honouredMoments` needs the record entry
  as well as the session's note, so under Present every MCP call searches at a new present and
  misses the memory of finished ends. As before this plan, where such a run met every neuron as new
  (seam-live-plan.md, phase 3's "Left"). Saved moment with a record passed in is the way to repeat.
- **Two documents opened from one file share the session set** (keyed by root and moment), so one's
  Saved-moment run makes the other's Present honour the same old moments for the session.
  Accepted (first /code-review): the same workflow, read the same way.

## Decisions (user, 2026-12-07)

| Question | Decision |
| --- | --- |
| Which nodes | **Both** Find Parent Neurons and Find Merge Candidates (one `sessionMoments` set; as built they do not share a neuron's moment, see above). |
| A saved graph with no `Search at` | **Present** (`absentMeans: 'present'`): existing workflows search at the present on their next load. |
| Name and wording | **`Search at`: Present / Saved moment**. |
| Clearing "no longer found" | **Its own button in the foot**; Clear verdicts unchanged. |

## Phases

0. **Decisions.** Done 2026-12-07, above.
1. **The moment.** **Built 2026-12-07.** `sessionMoments` in `rootMoment.ts`; `searchAtParam` in
   `searchShared.ts` (`presentational`, `advanced`, `absentMeans: 'present'`) on both nodes;
   `momentsOf` honours an entry only where `honouredMoments` says so under Present. No store
   hook: the ⟳ works because it empties the record. Tests (`suggestMergesMoments.test.ts`): an
   entry from an earlier load is replaced by the present; a second run in one session keeps the
   moment; a switch either way mid-session changes nothing; an absent mode reads as Present.
2. **"No longer found".** **Built 2026-12-07.** Review Orphans: `unfoundVerdicts`, a foot line
   and **Clear these** (one undo step, sent to the verdict log as presses, as Clear verdicts is).
   Proofread Merges: `unfoundPairs` over the tips as listed, hand picks included (only roots whose
   every end is done, not while the search runs, not a root the merge record's merges retired) and `clearedPairs` (out of `verdicts` and the three pair
   params, as a press taking the verdict back would leave them); nothing goes to the verdict log,
   as Start over sends nothing. Pure tests for the three functions; one card test each.
3. **Docs.** **Done 2026-12-07**: `findMergeCandidates.md` and `findParents.md` ("Which moment is
   searched"), `reviewOrphans.md` and `proofreadMerges.md` (the count and its clear),
   `seam-live-plan.md` (a pointer here), `core.md`, `invariants.md`, `datasets.md`, and CLAUDE.md's
   SEAM line on `Searched at`.
4. **Review.** **Done 2026-12-07**: two /simplify passes, two /code-review passes at high. What
   changed is recorded in the bullets above, marked by pass; besides those: one shared
   `UnfoundVerdicts` foot; `recordRoots` for the merges a card's Submit retired; Review Orphans'
   Clear these, Clear verdicts and the un-reject share `dropVerdicts`; hand picks never count as
   unfound (the tips as listed); an end outside the volume (`never`) holds no root up; moments are
   whole milliseconds, so a replaced root's matches its record entry; the age line's tooltip says
   *the oldest moment kept* (the record is not pruned, by design) and keeps the cache line's
   expired state and lifetime. **Left**: `clearedPairs` beside `withRecentWork`'s filter; the Clear
   verdicts count unmemoised (well under 0.1 ms).
