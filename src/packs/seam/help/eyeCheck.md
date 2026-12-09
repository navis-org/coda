## What Eye Check does

Eye Check shows a list of neuroglancer scenes one at a time, with one question, and you answer each from the keyboard. A typical check asks "Does the orange piece belong to the blue neuron?" of sixty pieces, each in its own place in the volume. The answers are kept with the workflow and come out as a CSV.

A check is an *item file*, usually written by a script or an agent and sent to you as a link that opens the whole thing. The Eye Check card lists the items and the answers; a [Neuroglancer](#out.neuroglancer) node wired to its `Dataset` output shows the item you are on.

```coda-graph
caption: The check, and the viewer that shows its items.
seam:eyeCheck as check
out.neuroglancer as ng
check:dataset -> ng:dataset
```

Turn the Neuroglancer card's `Layer bar` on (a check's link does this for you), so you can switch a layer off to see past it.

Moving to another item changes the segments and points in the viewer and moves the camera; the EM and meshes already loaded stay. A move takes under a second.

## Loading a check

A link made for a check opens with the item file already in it, usually on a dashboard: the card on the left, the viewer on the right. There is nothing to load.

On an empty card you can:

- paste a link to an item file (`https://…`, `gh://` for a gist, `gs://` for a bucket) and press **Load**. Nothing is read until you press it.
- drop the file on the card.
- paste its text into the box and press **Use pasted text**.

A file the card cannot read is refused with a sentence saying which item and which field. Once a check is loaded, the card keeps it; add a second Eye Check node for a second check.

## Answering

The question is at the top of the card, with the item's id and caption under it, then a button per answer. Each button shows its key, e.g. `Belongs to blue (Q)`.

Click into the viewer once, so the keys reach Coda, then use the keys below. They go by where they sit on a US keyboard: on a German one, the key for `Y` is the one marked `Z`; on a French one, `Q` and `W` are the keys marked `A` and `Z`.

| Key | What it does |
| --- | ------------ |
| the answer's letter (`Q`, `W`, `T`, `Y`, `G`) | gives that answer and moves on to the next item without one |
| `J` / `K` | next / previous item, round the ends |
| `U` | takes back the last answer you gave since the card opened, and goes back to its item |
| `Enter` | writes a note on the item: `Enter` saves, `Esc` leaves |

Clicking an answer gives it and stays on the item, so you can still look. Answering an item again replaces its answer. Click a row in the list to go to that item, and **First open** to jump to the first one without an answer. The count at the top (`23 / 62`) is how many have one, and the strip under it has a cell per item: grey until answered, then in the colour of the answer's swatch. The item you are on is outlined, and clicking a cell goes to it. An answer whose label names a colour ("Green") gets that colour, unless the file chose another; the rest get colours that neither the question nor any answer names.

Ctrl+Z also takes back answers and notes, as it does any edit, though answers given by key within a moment of each other come back together; `U` takes them one at a time. Neither Ctrl+Z nor `U` undoes a move between items.

> [!NOTE]
> **With a review card open too**
> Eye Check shares its letters with [Proofread Merges](#seam:proofreadMerges) and [Review Orphans](#seam:reviewOrphans), and `J` with the hand pick. A key goes to the one card that uses it. If several do, it goes to the card you expanded, pinned or selected; expanding, pinning or selecting the Neuroglancer card counts for the card wired into it. Otherwise the status bar asks you to pick one.

## Hidden layers, the camera and added segments

Some checks keep a layer back, for instance a second suggestion or the answer. **Hidden layers** shows it on every item until you press it again. The button is there only if the check has hidden layers.

Each item opens where the check puts it. If you have moved away, **Back to start** puts the camera back, zoom included.

The zoom you set stays as you move from item to item, so you can fit it to the task once. An item whose scene changes a setting outside its layers, such as the layout, reloads the viewer and opens at its own zoom. To have each item open at its own zoom instead, tick `Reset zoom` in the inspector.

A segment you add in the viewer, by double-clicking it, goes when you move to another item, so each item shows only its own. To keep your changes to the segments as you move, added or taken out, tick `Keep added segments` in the inspector. An item that reloads the viewer starts from its own segments either way.

## Getting the answers out

- **Copy CSV** puts the answers on the clipboard, to paste into a chat.
- **Download CSV** saves them as a file.
- **Share workflow** (toolbar), with **In the link**, gives a link holding the check and your answers. Whoever opens it can read them, or carry on where you stopped.

The CSV has one row per item, in the check's order, answered or not: `item`, `verdict` (the answer's value), `note`, `at` (when) and `seconds` (how long the item was shown before you answered it, added up over every visit, the clock running while the card is open). The same table is the node's `Verdicts` output, if you want to wire it on, e.g. into a [Download](#out.download) node.

> [!WARNING]
> **Send your answers before you close the tab**
> Your answers are kept in this browser tab: a reload keeps them, but after closing the tab you may not get them back. Opening the check's link again in the same tab (it opens once you reload) starts a second copy beside the first; your answers so far are in the first, in the document switcher. In another tab it is a separate copy, and the two never meet. When you stop, press **Copy CSV** or **Share workflow** and send what it gives to whoever asked.

## Making a check

The item file format, the workflow around it and how to make the link are in the [guide for agents](https://github.com/navis-org/coda/blob/main/docs/eye-check.md).
