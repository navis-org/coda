## What Review Orphans does

A queue of orphan fragments, one row per orphan, each with the chain of merges [Find Parent Neurons](#seam:findParents) found to join it to its neuron, or that SEAM found ahead of time and [Load Parent Neurons](#seam:loadParents) reads. Click a row, look at the chain in Neuroglancer, and accept or reject it as a whole.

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

The number on the left is the chain's score, the product of its links' `conf`. Under it, on an orphan's best chain, is a rounded estimate of how often a best chain with that score was right: `<10%` below 0.1, `≈20%` up to 0.6, `≈70%` up to 0.8 and `≥90%` from there. It comes from 61 proofread Aedes orphans in one brain region, so read it as a guide. The list sorts and filters on the score, never on the estimate, and an orphan's other chains show none: they were almost never right, whatever they scored. Beside the orphan's ID are the parent the chain ends at, its size in level-2 chunks (and `nucleus` where the nucleus table holds one in it), how many merges the chain makes, and its weakest link.

On the row you are on:

- **‹ ›** page through the orphan's other chains. Each ends at a different parent, best first.
- The numbered buttons beneath are the chain's merges, 1 the orphan's own. Click one to move the camera to where that merge would be made. Each is outlined in red by how weak its link is: the stronger the outline, the lower the link's `conf`, so the weak link of a chain stands out.

The whole list appears as soon as Find Parent Neurons starts. (When it runs again because you rejected a chain, the rows you have stay up until the new ones arrive.) An orphan it has not reached yet reads `queued`. One it is searching now reads `searching`, with the piece it is on (1 is the orphan itself) and how many of that piece's ends are done, beside a small bar. A large piece has many ends, so the count is what shows it moving.

An orphan whose best chain is listed while its other chains are still to be searched reads `other chains still to come`: the chain shown is final and can be judged. One with no chain says why, as `Chains`' `reason` does.

Right-click a row to copy the orphan's ID, or every ID of the chain it shows (the orphan, the pieces between and the parent, separated by commas).

## Filtering and sorting

On the canvas card, **Filters ▾** in the foot shows three fields. In a dashboard cell they are behind the cell's ⚙, and on the expanded card in its panel, as Proofread Merges' are:

- `Min score` lists only orphans whose best chain scores at least that. A chain you rejected does not count, so an orphan with no chain, or only rejected ones, is not listed while it is set.
- `Verdict` lists only orphans with that verdict on one of their chains, for a second pass. "not judged" is every orphan with a chain you have not judged yet. On a second pass, **G** and the verdict keys move to the next listed row, on the chain that carries the verdict.
- `Sort by` orders the rows as the orphans came in, or by the score of each orphan's best chain you have not rejected, best first. By score, rows move while the search is still running, and after a reject.

The orphan you are on stays listed whatever the filters say, until you move off it: a verdict or a filter never takes the row from under you.

The counts in the foot and Submit read every orphan, listed or not: a filter never keeps an accepted chain from being merged.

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

With the card open, **Q** accepts, **W** rejects and **Y** marks the chain unsure; each then moves to the next orphan with no verdict. **G** moves on without one, and **E** puts the camera on the chain's next link, back to the first after the last. Ctrl+Z takes back the verdict and the move together. These are Proofread Merges' keys, and with both cards open they go to the one you expanded, pinned or selected.

## Rejected chains

**Wire `Rejected` back into Find Parent Neurons' `Review` input.** The wire is dotted and runs backwards. When you reject a chain, Find Parent Neurons runs again, passes over it and offers the orphan's next best chain in its place. With auto-run off it does not run by itself: it is marked out of date, and you press **Run** when you are ready, so several rejects cost one run. The pieces it already searched in this session are remembered, so this usually takes seconds; after a reload it takes as long as the first run. The exception is an orphan whose search stopped early at `Stop at score`: its other pieces were never searched, so they are searched now. An accept or an unsure changes nothing upstream.

While Find Parent Neurons is still searching, your rejects wait and are handed over when it finishes, so rejecting does not start the search again from the first orphan.

A rejected chain stays on its row, with its score struck out. While the search runs, the row reads **rejected — looking for the next best**, and the other rows keep their chains. The new chains join the rejected one in the row's list, in order of score, so `‹ ›` pages through all of them.

If the search finds nothing but the rejected chains, the row says **no other chain** once it is done.

While the orphan has chains you have not looked at since the reject, the row's **›** pulses, on any row, not just the one you are on. Clicking it shows the next chain you have not seen. The pulsing stops once you accept one of the orphan's chains, or once you have looked at each. **Q**, **W**, **Y** and **G** also come back to such an orphan, on its first chain you have not seen. What you have looked at is kept only until you reload the page.

If the search does not find a rejected chain again, that chain is no longer listed. This happens when one of its pieces was edited, or when the search stops before reaching it (at `Stop at score`, or out of searches). The orphan's row then shows **↺ N rejected**: click it to take those rejects back, and the chains return on the next run. Ctrl+Z works too.

Your verdicts stay in `Verdicts` whether or not the chain is still listed.

**Verdicts on chains no longer found.** Find Parent Neurons searches at the present after a reload (see its `Search at`), so a chain through a piece somebody edited since comes back with other IDs, and an accept or unsure on the old chain applies to nothing. Once an orphan's search is done, the foot counts these, for example **3 verdicts on chains no longer found**, and **Clear these** clears just them, in one step. If you share verdicts with SEAM, each one already sent is taken back, as with Clear verdicts. A reject is not counted: making the search pass over a chain is what a reject is for. Nor is a chain Submit has merged.

**Clear verdicts**, at the foot of the card, starts the review over. It asks first, then clears every verdict, rejects included, and puts the cursor back on the first orphan, in one step: Ctrl+Z brings it all back. Two things stay. A chain Submit has merged keeps its accept, since that merge is on the server. And the `Merges` record is never cleared. Clearing the rejects changes what Find Parent Neurons is asked, so it runs again as auto-run says. If you share verdicts with SEAM, each one already sent is taken back.

## Edits made while reviewing

If you split or merge a piece of a listed chain in this tab, either with **K** (the split gallery) or in a Neuroglancer card, the card follows the edit. It looks up which segments the chain's contacts belong to now, and the chain runs through those instead. The row is tagged **followed an edit**; hover over the tag to see the ids before and after. `Current`, the viewer and Submit all use the new ids.

Each chain is followed on its own. If you split a parent and two orphans' chains meet different halves of it, each chain goes to the half it meets. Those become two parents, each merged on its own at Submit.

A split can also cut a chain. If the two contacts of one piece (the one towards the orphan and the one towards the parent) end up in different segments, the chain no longer joins the orphan to a parent. The row is then tagged **broken by an edit**, and Submit refuses that chain. Reject it to have Find Parent Neurons look for another.

Your verdicts stay where they were: a verdict belongs to the chain as the search found it, so it carries over to the followed chain.

Only edits made in this tab are followed. An edit made while a Submit is open is followed once it closes.

If someone else edits a piece, or you edit one in another tab, the card cannot follow it, but it does notice. Once you are signed in, it asks the chunkedgraph whether every piece on the listed chains is still current. A chain through a piece that is not is tagged **edited since**, and Submit leaves it out. This matters most for chains from [Load Parent Neurons](#seam:loadParents), which may have been found days before you review them. Submit still checks every segment again before merging.

The parent is the exception. When several proofreaders share one set, one person's Submit often gives a parent a new ID under everybody else's chains. The card then looks up which segment the chain's contact with the parent is in now. If that segment still holds the contact, the parent has only grown: the row is tagged **followed an edit**, and Submit merges into the parent's new ID. If somebody split the parent through the contact, the chain is broken, as with an edit made in this tab. Once the card has followed a parent, it follows it on every chain that passes through it.

## Submitting merges

Once you have accepted chains, **Submit** at the foot of the card merges them, with your own CAVE token, into **all their parents at once**. The button says how many chains are left to merge, for example `Submit 12 chains`.

You need a CAVE Dataset wired into `Dataset`, and to be signed in to its server (Sources). If Submit is greyed out, hover over it to see why.

> [!WARNING]
> **These are real edits**
> Submit changes the shared segmentation, and everybody working on that datastack sees the result. There is no Undo button in Coda: to reverse a merge, take its operation ID from the `Merges` table and undo it with your usual tool, e.g. caveclient's `client.chunkedgraph.undo_operation(...)`.

Pressing Submit first checks the merges: that you may edit, that nothing has changed since the search, and where exactly each merge goes. It then lists every accepted chain in an overlay, one row per chain. Click a row to see that chain in the viewer: its parent drawn see-through, the pieces about to join it, and a line at each merge. The arrow keys move through the list.

A chain is merged as a whole or not at all. Untick a row to leave that chain out of this Submit; its verdict stays as it is. If the check refuses any piece of a chain, for example because it was edited since the search, the row says which piece and why, and none of that chain is merged. Confirm, and the ticked chains are sent. Nothing is sent before that.

The merges are then sent from the orphan inwards, several at a time, for all parents together. Each row shows how far its chain has got. If you stop part way, or a merge fails (which stops the whole batch), an orphan can be joined to the next pieces but not yet to the parent: its row on the card reads **part merged**, and the next Submit finishes it.

Chains tagged `joins two parents` are not submitted. Reject one of them first.

A chain whose pieces are all merged into its parent reads **✓ merged**. Once any of a chain's merges is made, its verdict can no longer be changed, and no other chain of its orphan can be accepted. While a Submit is open or running, the verdicts are held.

If somebody else edits a parent between your Submits, its chains are refused as outdated. Run Find Parent Neurons again on those orphans, using the ⟳ in its foot (**searched … ago ⟳**) so the search reads the segmentation as it is now.

## Sending your verdicts to SEAM

Tick **Help improve** in the card's foot to send what you decide to the lab's server, where it helps SEAM get better, as on [Proofread Merges](#seam:proofreadMerges). The setting is shared with Proofread Merges: ticked on one card, it is ticked on both.

Each merge of a chain is an end of one piece and a candidate found there, so what is sent is about those pairs:

- Accepting a chain sends every merge of it as an accept. Wire Find Parent Neurons' `Candidates` into this card's `Candidates` as well, and the candidates ranked above each merge at the same end are sent as rejected.
- Rejecting a chain of one merge sends a reject. Rejecting a chain of several merges sends nothing, since it does not say which merge was wrong.

Each is sent as you press it, as on Proofread Merges. Changing your mind, or accepting another chain of the same orphan, takes back what was sent. An undo does not: it changes the verdicts without a press. The records are marked as coming from Review Orphans, so SEAM never mixes them with Proofread Merges' tips. Chains found by a Find Parent Neurons run from before this was added carry too little to send, and are skipped; run it again to send them.

## Outputs

| Output     | Contents |
| ---------- | -------- |
| `Verdicts` | one row per judged chain: the orphan, the chain's `path`, its parent, how many merges, and the verdict |
| `Current`  | the chain you are on, for a Neuroglancer card's `Control`: each ID with a `part` (`candidate` the orphan, `accepted` the pieces, `neuron` the parent) and where to look |
| `Layers`   | an annotation layer with a point at every merge of the chains of the orphan you are on: white for the chain shown, grey for its others |
| `Rejected` | the rejected chains, for Find Parent Neurons' `Review` |
| `Merges`   | one row per merge Submit made or tried, for every parent, as on Proofread Merges |

`Layers` changes as you move through the list; the Neuroglancer card takes the new points in place, without rebuilding its scene. It is not coloured by verdict.
