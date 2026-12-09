# Splitting a published set between proofreaders

Status: **built and reviewed (2026-12-09)**: 2× /simplify, 2× /code-review high. Builds on [seam-orphan-sets-plan.md](seam-orphan-sets-plan.md)
(Load Parent Neurons) and Load Merge Candidates.

The ask (user, 2026-12-09): a precomputed set may hold hundreds of orphans or neurons, worked
through by several proofreaders. Each needs to take the part assigned to them; the simplest way is
a range over the set's list.

## Decisions (user, 2026-12-09)

| Question | Decision |
| --- | --- |
| How a part is named | **`Rows`**: one text field of 1-based, inclusive ranges over the set's own list, comma-separated — `101-200`, `1-50, 120-130`, `401-` to the end. Empty is the whole set. |
| Where | **Both loaders only** (Load Parent Neurons over the manifest's `orphans`, Load Merge Candidates over its `neurons`). A live search's proofreader pastes their own ids. |
| Shared parents | **Followed.** A parent somebody else merged into is followed onto its new root, not refused. |

## `Rows` (`setRows.ts`)

- **Positions in the set's own list.** A published set never changes (a card holds it by id), so
  `101-200` names the same orphans for everybody. The coordinator hands out ranges; nothing in the
  set records who has which.
- **Every output follows**: the tables, the cloud and the layer on Load Merge Candidates; `Chains`,
  `Links` and `Neurons` on Load Parent Neurons, cut *before* the checks, so what the card warns
  about is the proofreader's own rows.
- **Except the counts**, which are the whole set's against its manifest.
- **Rows past the end** are counted (each once, across overlapping ranges) and warned about; a
  `Rows` that takes nothing says so. Text it cannot read is refused, on the card (`validate`) and
  on a run. Spaces around a hyphen, and an en or em dash, read as a range, since a range is often
  pasted from a message. Thousands separators are refused in a sentence (`1,001-1,200` would
  otherwise split on its commas into rows nobody meant), and so is a leading zero.
- **In the key** (it changes what `evaluate` returns), so a new range is a new run of the loader.
  `absentMeans: ''` — a saved graph without it reads the whole set, as it did.

## A shared parent

Orphans split between proofreaders often reach the same parent. One proofreader's Submit gives the
parent a new root, and on everybody else's card the currency check (`useEditedSince`) calls the old
one outdated: their chains into it would be `edited since` and refused.

Review Orphans now follows such a parent as a **suggested edit** of its root
(`RootEdit.certain: false`), through the same follow it runs for edits made in its own tab: the
parent's anchors are read, and where the root they are under now still holds the chain's contact,
the chain runs into it (the parent grew) and Submit merges there. A split that parted the
contacts breaks the chain, as any followed edit does. A read that fails, or that a Submit takes
the card from, is asked again after a minute; a background read that fails says nothing on the
status bar.

It is asked of roots that are some chain's parent. Once followed, a root is followed on every
chain that holds it, one it is a middle piece of included, since a retired root is retired for the
whole card (`chainNow`). A root that is no chain's parent and that somebody else edited stays
`edited since`. The currency check, and the re-check of the chain in view, ask about each chain *as
it stands now*, so a parent followed onto a new root is watched in turn.

## Not done

- No record of who has which range: the coordinator's list is the record.
- Two proofreaders given overlapping ranges are not told so.
- For merge candidates the shared-root case is rare (two neurons' lists naming one piece) and
  is left to Submit's own check.
