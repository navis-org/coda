## What Load Parent Neurons does

An orphan is a small piece of segmentation that belongs to some neuron but is not joined to it. Load Parent Neurons reads a set of **parent chains** that SEAM computed ahead of time for a list of orphans: for each orphan, the pieces that would join it, merge by merge, to its **parent**, the first large neuron the chain reaches.

Nothing is computed here and nothing is written. The chains were found on SEAM's cluster at one snapshot; this node reads them. It gives the same `Chains` and `Links` tables as [Find Parent Neurons](#seam:findParents), so you review them the same way: wire both into [Review Orphans](#seam:reviewOrphans).

```coda-graph
caption: Precomputed chains reviewed one orphan at a time.
dataset.cave as ds
seam:loadParents as sets
seam:reviewOrphans as review
out.neuroglancer as ng
sets:chains -> review:chains
sets:links -> review:links
ds -> review:dataset
ds -> ng:dataset
review:current -> ng:control
review:layers -> ng:layers
```

Use this node when somebody has already searched your orphans. To search orphans yourself, in the browser, use [Find Parent Neurons](#seam:findParents).

## Pointing it at a set

Sets are kept the same way as merge candidate sets: a directory with an `index.json` that lists them. Paste the directory into `Suggestions` (the `index.json` is filled in for you) and pick a set in `Set`. You can also paste one set's `manifest.json` directly, and leave `Set` empty.

The Aedes sets are at `https://flyemdev.mrc-lmb.cam.ac.uk/flyconnectome/coda/orphans/aedes/`. A directory can hold merge candidate sets and parent chain sets side by side; `Set` lists only the parent chain sets, and a merge candidate set is refused with a pointer to [Load Merge Candidates](#seam:loadMergeCandidates).

**A card holds the set it was pointed at.** A newer set appearing in the directory shows up in `Set` and changes nothing until you pick it.

## Splitting a set between proofreaders

A large set is usually shared out. `Rows` takes part of it: the orphans at those places in the set's list, counting from 1, for example `101-200`, or several ranges such as `1-50, 120-130`. `401-` runs to the end. Empty reads every orphan.

A set never changes once it is published, so a range names the same orphans for everybody. Whoever shares out the work hands each proofreader a range; Coda does not record who has which, or notice two ranges that overlap.

The checks below are made on your rows only, apart from the counts against the manifest, which are always the whole set's.

Proofreaders working on one set often merge orphans into the same parent. When somebody else's Submit gives a parent a new ID, [Review Orphans](#seam:reviewOrphans) follows the parent to it, so your chains into that parent can still be merged.

## Outputs

| Output    | Contents                                                                               |
| --------- | -------------------------------------------------------------------------------------- |
| `Chains`  | one row per chain, best first within each orphan, and one row for an orphan with none |
| `Links`   | one row per contact of each merge in each chain                                        |
| `Neurons` | one row per orphan this card reads (all of the set's, or those in `Rows`): how many chains it has, and the best score |

`Neurons` goes into [Meshes](#neuron.meshes) to draw the orphans.

The columns are those of Find Parent Neurons; see its page for what each means. A chain's `score` is the product of its links' `conf`, and `weakest` is its lowest link. `source` says which set a link came from, as `set:` and the set's version.

## Rejecting a chain

Each orphan comes with a few chains, best first. When you reject one in Review Orphans, the card moves to the next. Nothing is searched: once you have rejected every chain an orphan has, its row says there is no other chain. To look further, put that orphan into Find Parent Neurons.

## What a set is tied to

A set is made at one snapshot. If somebody has edited a piece of a chain since then, Review Orphans finds out when it opens (it asks the chunkedgraph whether each piece is still current, once you are signed in). The row is tagged **edited since** and Submit leaves that chain out. Chains on pieces nobody has edited can still be reviewed and merged. Merges you make through Review Orphans are followed, so they are never counted as edits by somebody else.

## Checks on reading

The node checks the set as it reads it, and warns rather than refusing, so the rest of the set can still be reviewed:

- the number of orphans, chains and links against what the manifest says;
- that each chain starts at its orphan, ends at its parent and has as many links as it says (one that does not is left out);
- that every link of every chain is in the links file;
- that each orphan's chains are in score order, best first, and each link's contacts in `listing` order (if not, they are put in order);
- that each contact names the supervoxel on both sides, which Submit needs to make the merge.

Root IDs are always read as text. An ID column stored as whole numbers is read exactly; one stored as decimal numbers is refused, because an 18-digit ID stored that way can turn into another neuron's ID.

```coda-params
seam:loadParents: url, set, rows
```
