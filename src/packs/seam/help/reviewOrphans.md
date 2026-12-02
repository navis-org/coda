## What Review Orphans does

A queue of orphan fragments, one row per orphan, each with the chain of merges [Find Parent Neurons](#seam:findParents) found to join it to its neuron. Click a row, look at the chain in Neuroglancer, and accept or reject it as a whole.

A verdict is a note saved with the workflow. Nothing is written to the segmentation until you press **Submit** and confirm the merges — see "Submitting merges" below.

```coda-graph
caption: Orphans searched, their chains judged, and a rejected chain making way for the next.
dataset.cave as ds
neuron.inputIds as ids
seam:findParents as parents
seam:reviewOrphans as review
out.neuroglancer as ng
ids -> parents:neurons
ds -> parents:dataset
parents:chains -> review:chains
parents:links -> review:links
review:rejected -> parents:review
ds -> review:dataset
ds -> ng:dataset
review:current -> ng:control
review:layers -> ng:layers
```

For the Aedes brain, `coda.science/seam-orphans` opens this workflow ready-wired, with an empty Input IDs for your orphans.

Wire `Chains` and `Links` from Find Parent Neurons, and `Current` into a [Neuroglancer](#out.neuroglancer) node's `Control` socket. The Neuroglancer card then shows the chain you are on: the orphan in orange, the pieces between in green, and the parent in blue, with the camera on one of the merges.

## Reading a row

The number on the left is the chain's score, the product of its links' `conf`. Beside the orphan's ID are the parent the chain ends at, its size in level-2 chunks (and `nucleus` where the nucleus table holds one in it), how many merges the chain makes, and its weakest link.

On the row you are on:

- **‹ ›** page through the orphan's other chains. Each ends at a different parent, best first.
- The numbered buttons beneath are the chain's merges, 1 the orphan's own. Click one to move the camera to where that merge would be made.

An orphan Find Parent Neurons is still searching reads `still searching`. One whose best chain is listed while its other chains are still being searched reads `other chains still to come`: the chain shown is final and can be judged. One with no chain says why, as `Chains`' `reason` does.

## Verdicts

| Control | What it does |
| ------- | ------------ |
| Accept | the whole chain is right: every merge in it |
| Reject | the chain is wrong somewhere |
| Unsure | come back to it |

Pressing the same verdict again clears it. An orphan joins one neuron, so accepting a second chain of the same orphan takes the accept off the first. The row is marked `another chain accepted` while you page through the others.

There is no accepting part of a chain. If one merge is wrong, reject the chain.

Two tags warn about accepted chains before anything is merged:

- `joins two parents`: the chain shares a piece with an accepted chain that ends at a different parent. Merging both would join two neurons, so neither will be merged until you reject one.
- `N accepted into it`: N accepted chains end at this parent. A wrong large body tends to collect many orphans, so look at it before trusting all N.

### Reviewing from the keyboard

With the card open, **Q** accepts, **W** rejects and **Y** marks the chain unsure; each then moves to the next orphan with no verdict. **G** moves on without one. Ctrl+Z takes back the verdict and the move together. These are Proofread Merges' keys, and with both cards open they go to the one you expanded, pinned or selected.

## Rejected chains

**Wire `Rejected` back into Find Parent Neurons' `Review` input.** The wire is dotted and runs backwards. When you reject a chain, Find Parent Neurons runs again, passes over it and offers the orphan's next best chain in its place. The pieces it already searched in this session are remembered, so this usually takes seconds; after a reload it takes as long as the first run. The exception is an orphan whose search stopped early at `Stop at score`: its other pieces were never searched, so they are searched now. An accept or an unsure changes nothing upstream.

While Find Parent Neurons is still searching, your rejects wait and are handed over when it finishes, so rejecting does not start the search again from the first orphan.

A rejected chain the search has passed over is no longer listed. The orphan's row then shows **↺ N rejected**: click it to take those rejects back, and the chains return on the next run. Ctrl+Z works too.

Your verdicts stay in `Verdicts` whether or not the chain is still listed.

## Submitting merges

Once you have accepted chains, **Submit** at the foot of the card merges them, with your own CAVE token, **one parent at a time**. The button names the next parent and how many pieces go into it, for example `Submit 3 pieces into …482114 (2 parents after)`. When that parent is done, press it again for the next. Once a parent's merges have been listed, it goes to the back of the line, so a parent left with pieces you unticked, or merges that were refused, does not hold up the others.

You need a CAVE Dataset wired into `Dataset`, and to be signed in to its server (Sources). If Submit is greyed out, hover over it to see why.

> [!WARNING]
> **These are real edits**
> Submit changes the shared segmentation, and everybody working on that datastack sees the result. There is no Undo button in Coda: to reverse a merge, take its operation ID from the `Merges` table and undo it with your usual tool, e.g. caveclient's `client.chunkedgraph.undo_operation(...)`.

Submit is [Proofread Merges](#seam:proofreadMerges)' own, so it works as described there: pressing it first checks the merges (that you may edit, that nothing has changed since, and where exactly each merge goes) and lists them in an overlay, with the parent as the merges will make it. Untick anything you are not sure about, then confirm. Nothing is sent before that.

Each chain is planned from the parent outwards: every piece is merged onto the piece one step nearer the parent, and two orphans that reach the parent through the same piece share that merge. If a merge cannot be made, the pieces beyond it on that chain are listed under **not merged** with `nothing to merge onto`; other chains are not affected.

The merges are then sent from the orphan inwards, several at a time. If you stop part way, an orphan can be joined to the next pieces but not yet to the parent: its row reads **part merged**, and the next Submit for that parent finishes it.

Chains tagged `joins two parents` are not submitted. Reject one of them first.

A chain whose pieces are all merged into its parent reads **✓ merged**. Once any of a chain's merges is made, its verdict can no longer be changed, and no other chain of its orphan can be accepted. While a Submit is open or running, the verdicts are held.

If somebody else edits a parent between your Submits, its merges are refused as outdated; run Find Parent Neurons again on the orphans.

## Outputs

| Output     | Contents |
| ---------- | -------- |
| `Verdicts` | one row per judged chain: the orphan, the chain's `path`, its parent, how many merges, and the verdict |
| `Current`  | the chain you are on, for a Neuroglancer card's `Control`: each ID with a `part` (`candidate` the orphan, `accepted` the pieces, `neuron` the parent) and where to look |
| `Layers`   | an annotation layer with a point at every merge of every listed chain: white for an orphan's best chain, grey for its others |
| `Rejected` | the rejected chains, for Find Parent Neurons' `Review` |
| `Merges`   | one row per merge Submit made or tried, for every parent, as on Proofread Merges |

`Layers` holds every chain rather than the one you are on, and is not coloured by verdict, so neither moving through the list nor judging rebuilds the Neuroglancer card's scene.
