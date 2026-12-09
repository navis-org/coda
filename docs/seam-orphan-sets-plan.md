# Orphan sets — parent chains precomputed by SEAM

Status: **built and reviewed (2026-12-09)**: phases 1–4. Splitting a set between proofreaders: [seam-task-split-plan.md](seam-task-split-plan.md). The format section is ready to send to SEAM. Builds on [seam-deorphan-plan.md](seam-deorphan-plan.md) (Find
Parent Neurons, Review Orphans) and copies what Load Merge Candidates does for merge sets
([seam-suggestions-plan.md](seam-suggestions-plan.md), `suggestions.ts`).

The ask (user, 2026-12-09): orphan proofreading suits candidates computed ahead of time on a
cluster. Proofread Merges has Load Merge Candidates; Review Orphans needs the same.

## Decisions (user, 2026-12-09)

| Question | Decision |
| --- | --- |
| Who makes the sets | **SEAM's cluster pipeline.** Coda defines the format below and hands it to SEAM; the loader is built and tested against a fixture made the way SEAM would write it (pyarrow). |
| Where they live | **As merge sets do**: a directory with an `index.json` listing sets, each set a manifest and two parquet files. A sibling directory, e.g. `…/flyconnectome/coda/orphans/aedes/`. Same `Suggestions`/`Set` controls. |
| What a reject does | **Moves to the next listed chain, nothing more.** The set holds up to K chains per orphan; after the last, the row says there is no other chain. No search runs in the browser. |
| Roots edited since the set | **As Load Merge Candidates**: the chain is marked edited and Submit refuses it. Chains on untouched roots stay usable; edits made by this card are still followed. |

## The node: Load Parent Neurons (`seam:loadParents`)

Named to pair with Find Parent Neurons, as Load Merge Candidates pairs with Find Merge
Candidates. It reads a set and publishes **the same `Chains` and `Links` tables Find Parent
Neurons publishes**, so it wires into Review Orphans' two sockets with no change to the card's
reading (`chainsFromTables`, `orphanRows`).

- `cost: 'expensive'`, reads only (HTTP byte ranges), writes nothing.
- Params: `Suggestions` (address), `Set` (picked from the index), as Load Merge Candidates.
- Outputs: `Chains`, `Links`, and `Neurons` (one row per orphan: `chains`, best `score`), which
  goes into Meshes as Load Merge Candidates' does.
- No reference wire from Review Orphans: the card's `Rejected` socket has nothing to feed, and
  its `sent` param stays the card's own bookkeeping.
- `searched` is published `true` on every row (the set is finished), so "no other chain" shows
  as soon as the listed chains are all rejected.
- `source`: SEAM writes it per link; where it is empty, the loader fills `set:<version>` as Load
  Merge Candidates does (`setSource`). Help improve sends it with each verdict, so SEAM can tell
  verdicts on its own sets from verdicts on live searches.

### Sharing with Load Merge Candidates

The address handling is the same question, so it is shared, not copied: `suggestionsAddress`,
the peek, `parseSuggestionIndex`, `chosenManifest` and `suggestionSetIssues`, generalised over
**which kind of manifest** a set is. A merge manifest has `pipeline`; an orphan manifest has
`kind: "parent-chains"`. Each loader refuses the other kind by name ("that is a set of merge
candidates; use Load Merge Candidates"). The index entry gains `orphans` and `chains` counts for
the dropdown label.

### Checked on read

Each is the failure a reader could not otherwise see:

- **Counts against the manifest** (warn, as `warnOnCounts`): orphans, chains, links.
- **Ids are text** (refuse). `readFields` reads an int64 id column exactly as text and refuses a
  float one; the manifest's `orphans` list is refused if any entry is not a string (invariant 8).
- **Every chain's path agrees with its links** (warn and drop): the first id is the row's
  orphan, the last is `parent`, `links` = path length − 1, and `Links` holds every step.
  `chainsFromTables` already drops a chain missing a step; the loader counts them and says so.
- **Rank order**: within an orphan, rows by `score`, highest first (the file's order among
  ties). Out of order is re-sorted with a warning, since the card's "next chain" follows row
  order; likewise each step's contacts by `listing`, since the card reads the first as the best.
- **An orphan whose every chain is left out** — paths that disagree, repeat a root, or miss a
  step in the links — keeps a no-chain row saying so, so the card still lists it.
- **The manifest's `orphans` against the chains file** (warn): an orphan the manifest names and the
  file does not is listed with no chain; one in the file and not the manifest stays in `Chains`
  and is left out of `Neurons`.
- **Counts** are taken from the files as read, before any chain is left out.

## The card: edited since the set

Review Orphans today marks a chain `broken` only when an edit announced in this tab parts a
piece (`chainNow`), and Submit's plan refuses an outdated root (`mergePlan`, step 3) only at
Submit. With a set made days ago, a reader would review chains Submit then refuses. So the card
asks `rootCurrency` (reads only, as Proofread Merges does) about every root on the listed
chains — orphan, pieces, parent — and marks a chain with a non-current root **edited**, in the
existing `review-row__outdated` style, with the root and a remedy ("ask SEAM for a newer set").
Submit refuses those chains up front.

The chain in view is asked again as the reader comes to it, where its answer is more than
`RECHECK_ROW_MS` (20 s) old, as on Proofread Merges, so an edit made while the card is open shows
before Submit (`useRecheckInView`).

This applies to Find Parent Neurons' chains too (a piece edited after the run), which is right
and costs one batched read per orphan list.

**The edits this card makes win.** An orphan merged through this card has a new root; the old
one is not current, but the card follows it (`orphanFollow`, `chainNow`). As on Proofread Merges
(`ReviewBody.tsx`, the check after a followed edit), a root this tab has followed is judged by
its successor, never marked edited.

## The format, for SEAM

To be sent to SEAM once the loader reads the fixture. Everything below is what the loader
checks; a field it does not list is ignored.

### Directory and index

```
…/orphans/<dataset>/index.json
…/orphans/<dataset>/<set-id>/manifest.json
…/orphans/<dataset>/<set-id>/chains.parquet
…/orphans/<dataset>/<set-id>/links.parquet
```

`index.json` is the merge sets' index, with **`"kind": "parent-chains"` on each orphan set's entry**:
`{"sets": [{"id", "kind", "path", "label", "datastack", "snapshot", "counts": {"orphans",
"chains"}}]}`, `path` relative to the index. An entry with no `kind` is a merge set, as before
kinds. Ids are unique and stable: a card stores the id, and a new run is a new id.

### Manifest

```json
{
  "kind": "parent-chains",
  "version": "pc1-<hash>",
  "commit": "<SEAM commit>",
  "datastack": "wclee_aedes_brain",
  "dataset": "aedes",
  "snapshot": "2026-12-01T00:00:00Z",
  "orphans": ["7205…", "…"],
  "rule": { "parent_l2": 41, "nucleus": true, "max_chains": 5, "max_links": 6 },
  "counts": { "orphans": 120, "chains": 480, "links": 1650 }
}
```

- `snapshot`: the one moment every orphan was searched at, UTC.
- `orphans`: every orphan asked about, as text, including those with no chain.
- `rule`: what counted as a parent and the limits, shown on the card; not used to compute.

### `chains.parquet` — one row per chain, and one for an orphan with none

| Column | Type | Meaning |
| --- | --- | --- |
| `orphan` | string | the orphan's root id |
| `rank` | int64 | 1 the best, by `score`; null on the no-chain row |
| `path` | string | root ids from orphan to parent, joined by `/` |
| `parent` | string | the last id of `path` |
| `parent_l2` | int64 | the parent's level-2 chunk count |
| `parent_by` | string | `nucleus` or `size` — which half of the rule it met |
| `links` | int64 | steps in the chain (path length − 1) |
| `score` | float64 | product of the links' `conf` |
| `weakest` | float64 | the lowest link `conf` |
| `reason` | string | why there is no chain (no-chain row only): `already a parent`, `budget`, `too long`, `below floor`, `all refused`, `no candidates` |
| `searches` | int64 | how many end searches the walk made (optional) |

### `links.parquet` — one row per contact of each step

| Column | Type | Meaning |
| --- | --- | --- |
| `orphan` | string | the orphan's root id |
| `path` | string | the chain, as in `chains.parquet` |
| `step` | int64 | 1 the orphan's own link |
| `from`, `to` | string | the piece whose end listed the candidate, and the candidate |
| `conf` | float64 | the candidate's score at this end |
| `listing` | int64 | 1 the best contact of this step (the link's own `conf`) |
| `end_uid` | int64 | the end's id |
| `contact_x/y/z` | float64 | the contact, nm |
| `min_dist_um` | float64 | |
| `cand_sv`, `tip_sv` | string | the supervoxels either side — **required for Submit**, which merges at them |
| `cand_l2` | int64 | the candidate's level-2 chunk count |
| `nucleus` | bool | a nucleus in the candidate; null where not asked |
| `source` | string | which ranker/assessor scored it; empty means the set's version |
| `rank` | int64 | the candidate's place in the end's list |
| `tip_x/y/z` | float64 | the end, nm |
| `q`, `r`, `p_tip` | float64 | the end's own numbers, where an assessor ran |
| `organelle` | bool | |

Every id column is a **string** (pyarrow `string`), never int64 or float: an 18-digit root id
through a float64 is a different neuron. SNAPPY compression, as the merge sets.

## Phases

1. **Reader and node**: generalise the index/manifest helpers over kind; `loadParents` with its
   checks; a fixture (`__fixtures__/make_orphans.py`, pyarrow, three orphans: two with chains,
   one with none) and tests over real parquet bytes, as `suggestions.test.ts` does. Glyph, see
   also, pack registration, Python and R emitters (or a refusal, as the exporters decide for a
   reader of hosted files).
2. **Card**: `rootCurrency` over listed chains, the edited mark, Submit's up-front refusal, the
   followed-edit exemption; tests.
3. **Help and docs**: `loadParents.md` in navis's voice, a "Precomputed chains" paragraph on
   Review Orphans, this file's status, CLAUDE.md only if a rule falls out.
4. **Review**: 2× /simplify, 2× /code-review high.

## What will bite

- **Two kinds behind one address helper.** A merge index and an orphan index look the same; the
  entry's `kind` decides which loader's dropdown lists it, and the fetched manifest's kind is
  checked again, so an index wrong about one refuses in a sentence, not on a missing column.
- **Stale sets look fine.** Without the currency check a week-old set reviews normally and fails
  at Submit; phase 2 is what makes a set usable, not a nicety.
- **`cand_sv`/`tip_sv` missing.** A chain without them cannot be merged; the card already refuses
  such a link at Submit. The loader warns with a count so SEAM hears of it on first read.

## Review passes (2026-12-09)

- **/simplify ×2.**
  - Shared, not copied: the address controls (`setAddress.ts`), `fetchJson`, `asString`,
    `manifestCountsWarning`, `fileUrl`.
  - The manifest is fetched once a run (`chosenManifest` returns it), and the two files are read
    side by side.
  - The "edited since" test is a hook, `useEditedSince`, keyed by the edited roots, so an answer
    about other roots rebuilds nothing.
  - Proofread Merges keeps its own inline check: it also asks `edited` about roots a viewer
    suggested, which the hook would not answer.
- **/code-review high ×2.** Fixed:
  - **The index's `kind`**: in the spec, on each entry. The fetched manifest's kind is checked too,
    and a mismatch says how to fix the index rather than sending the reader to the other loader.
  - **The order of each step's contacts**: `listing`, since the card reads the first as the best.
  - **Counts**: taken before chains are left out.
  - **Orphans**: one left with nothing is still listed, and the manifest's list is compared with
    the file.
  - **Chains**: one missing a step is left out, and a path that repeats a root is refused.
  - **Re-asking**: the chain in view is asked again (`RECHECK_ROW_MS`).
  - **Equal scores** keep the set's own order.
  - **"No other chain"** shows when every listed chain is rejected and no `reason` is given.
  - **Remedies** are worded for both sources.
- **Left**:
  - Nothing checks the set's `datastack` against the Dataset wired into Review Orphans; Load Merge
    Candidates has the same gap.
  - An index entry with an unknown `kind` is listed as a merge set.
  - No Python or R emitter (the exporters' coverage tests say why).
