## What Find Parent Neurons does

Find Parent Neurons takes a set of orphan fragments, small pieces of segmentation that belong to some neuron but are not joined to it, and looks for the chain of merges that would join each one to its neuron. For each orphan it finds the fragment's open ends, searches around them for the piece that continues it, and carries on from the most likely pieces until a chain reaches a **parent**: a piece with a nucleus, or one of at least `Parent from (chunks)` level-2 chunks.

```coda-graph
caption: Orphans from a list of IDs, searched to their parents.
dataset.cave as ds
neuron.inputIds as ids
seam:findParents as parents
ids -> parents:neurons
ds -> parents:dataset
```

For the Aedes brain, `coda.science/seam-orphans` opens this node ready-wired to [Review Orphans](#seam:reviewOrphans) and a Neuroglancer card.

Wire any table of neurons into `Neurons` (Input IDs, a CAVE query, a filtered table) and the CAVE Dataset they come from into `Dataset`. Nothing is written anywhere: the node reads meshes, segmentation and root IDs.

## How a chain is found

Each piece is searched with the same two steps the other SEAM nodes use. Its open ends are found as [Find Open Ends](#seam:openEnds) finds them, on the piece's mesh after decimating it and dropping its internal membrane. Those ends are then searched as [Find Merge Candidates](#seam:findMergeCandidates) searches an extended piece, with the orphan and every piece already on the chain read as one object, so none of them comes back as a candidate.

A chain scores the product of its links' `conf`. The node always searches the most promising chain next, so the chains come out best first. For each orphan:

- each piece is searched once, by its best route;
- each parent gets one chain, so the chains you page through end at different neurons;
- the end a piece joins the chain by is not searched.

A fragment too small to have a skeleton is searched from one end at its middle, where it fits inside one search box.

The walk stops when it has `Chains per orphan` chains, or has searched `Pieces searched per orphan` pieces, or has nothing left above `Least chain score`. A chain has at most `Most links` merges.

It also stops as soon as the best chain scores at least `Stop at score`. The orphan's other chains are then the ones the search met on the way, so there may be fewer than `Chains per orphan`. At 1 the alternatives are always searched for.

The defaults of `Least chain score` and `Stop at score` come from 62 proofread Aedes orphans: no right chain scored below 0.08, and a best chain of 0.5 or more was right 22 times in 26, with no right alternative among those orphans. That is one brain region of one dataset, so check both numbers on your own data.

> [!NOTE]
> **Rejecting a confident chain starts a new search**
> An orphan that stopped at `Stop at score` was not searched past its best chain. If you reject that chain in Review Orphans, the node searches on from where it stopped, which takes as long as searching the pieces would have the first time.

> [!WARNING]
> **The models were trained the other way round**
> SEAM's models saw a large neuron searched for small pieces. Here a small orphan is searched for a large parent, so `conf`, and with it the chain score, has only been checked on one set of orphans. `Parent from (chunks)` is a first guess too. Look at the chains before you trust the scores.

## Reviewing the chains

Wire `Chains` and `Links` into [Review Orphans](#seam:reviewOrphans), and its `Rejected` output back into this node's `Review` input. The wire is dotted and runs backwards. A chain you reject there is passed over the next time this node runs, and the orphan's next best chain takes its place. If the walk meets the rejected chain again, it is still listed in `Chains`, with `rejected` true and no `rank`, but it never counts towards `Chains per orphan`.

## Parents

A piece is a parent if it has a nucleus in `Nucleus table`, or if it has at least `Parent from (chunks)` level-2 chunks. Set that number above the size of your largest orphan: an orphan that already counts as a parent is not searched, and the node warns how many there were. The nucleus table is only asked about pieces of at least `Nucleus lookup from (chunks)` chunks.

## Which moment is searched

Each orphan is searched as it stood at one moment, as in [Find Merge Candidates](#seam:findMergeCandidates). With `Search at` on **Present** (the default), the first run after a reload searches every orphan as the segmentation is now, and keeps that moment for the rest of the session, so a re-run after a reject is quick. With **Saved moment**, it searches at the moments kept in `Searched at`, so you get the same chains after a reload.

Verdicts name the IDs along a chain, so a verdict on a chain whose pieces nobody edited still matches. Where somebody edited a piece, the chain comes back with other IDs; [Review Orphans](#seam:reviewOrphans) counts the verdicts on chains no longer found and can clear them.

The foot of the card says how old the oldest moment the next run will use is, for example **searched 2h ago ⟳**; with **Saved moment** it shows even before anything has run since a reload. Its ⟳ forgets the moments, and the next run searches every orphan as the segmentation is now, in either mode.

## What is remembered

Searched ends and each piece's open ends are remembered for the session, and an end Find Merge Candidates searched is remembered for both nodes. Changing a setting and changing it back, or running again, answers what it already has straight away. `Clear Cache` forgets both, and fetches each piece's mesh again.

## Time

`Chains` lists every orphan as soon as the node starts, before any is searched (except on a run started by a reject in Review Orphans, where the last run's rows stay until new ones arrive). Three orphans are searched at once, and each piece's ends four at once. Every orphan is searched to its best chain first. That chain appears in `Chains` once nothing better is left to search for the orphan, which can be several pieces after it was first met. Once every orphan has started that turn, the node goes back for the other chains. An orphan with no chain to find uses up its pieces in the first turn. So you can start reviewing best chains while the alternatives are still being searched; [Review Orphans](#seam:reviewOrphans) marks such a row "other chains still to come".

A piece of one or two chunks takes a few seconds; most of that is finding its ends. With the defaults, an orphan costs at most 20 pieces.

## Outputs

| Output       | Contents |
| ------------ | -------- |
| `Chains`     | one row per chain, best first within each orphan; one row for an orphan with none, saying why in `reason` |
| `Links`      | one row per contact of every merge in every chain, `listing` 1 the best |
| `Candidates` | every searched end's ranked list, as Find Merge Candidates publishes it |

`Chains` columns:

| Column     | Contents |
| ---------- | -------- |
| `neuronId` | the orphan |
| `rank`     | 1 for the orphan's best chain |
| `parent`   | the parent the chain reaches, and `parent_l2` its size |
| `links`    | how many merges the chain makes |
| `score`    | the product of its links' `conf`; `weakest` is the lowest one |
| `path`     | the orphan, every piece and the parent, joined by `/`: the chain's name, which `Links` joins on |
| `parent_by` | "nucleus" or "size": which half of the parent rule the parent met |
| `searched` | true once the orphan is done, empty while it waits or has only its best chain so far, false if it never will be |
| `piece`    | while the orphan is being searched: which piece the search is on, 1 the orphan itself. `ends_done` and `ends_total` count that piece's ends. All three are empty before and after |

`reason` is one of "already a parent", "rejected" (every chain found was one you rejected), "budget" (out of searches), "too long", "below floor", "all refused" (candidates were found but none could be taken, often because their size could not be read) and "no candidates". An orphan that was never searched has `searched` false and says why: "not a root at any moment" (the chunkedgraph never made that ID), or "could not be searched" with the error, for example a mesh that would not load.

A merge in `Links` is between `from` and `to`, step `step` of the chain named by `path`. The contact is on the end of `from` named by `end_uid`, at `contact_x`, `contact_y` and `contact_z`, with `cand_sv` the supervoxel of `to` nearest it. `rank` is `to`'s place in that end's list, the end itself is at `tip_x`, `tip_y` and `tip_z`, `q`, `r` and `p_tip` are the end's scores, and `source` names the models that scored it: what Review Orphans sends to SEAM with **Help improve**.

```coda-params
seam:findParents: parentChunks, maxChains, maxLinks, maxSearches, minScore, stopScore, nucleusTable, download
```
