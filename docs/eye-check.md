# Eye Check — the guide for agents

How to build an Eye Check for somebody to judge in Coda, and how to read their verdicts back. Eye
Check (`seam:eyeCheck`, SEAM pack) shows a list of neuroglancer scenes one at a time, with one
question. The reader answers each item from the keyboard. The verdicts come back as a CSV, or inside
a Coda link the reader sends you.

You write three things: an **item file** (the scenes and the question), a small **workflow** that
holds it, and a **link** that opens the workflow. All three are below, with Python for each.

The design record is [seam-eye-check-plan.md](seam-eye-check-plan.md). This guide's Python is run
end to end against the app: a link made, every item answered by key in a browser, the verdicts
read back from the CSV and the shared link.

## The item file, version 1

```json
{
  "version": 1,
  "name": "dense eye 1",
  "question": "Does the orange piece belong to the blue neuron?",
  "choices": [
    {"value": "yes",  "label": "Belongs to blue"},
    {"value": "no",   "label": "Belongs elsewhere"},
    {"value": "notn", "label": "Not a neuron piece"},
    {"value": "cant", "label": "Can't tell"}
  ],
  "base": {
    "dimensions": {"x": [16e-9, "m"], "y": [16e-9, "m"], "z": [45e-9, "m"]},
    "layers": [
      {"type": "image", "name": "em", "source": "precomputed://gs://…/em"},
      {"type": "segmentation", "name": "orphan", "source": "graphene://middleauth+https://…"},
      {"type": "segmentation", "name": "target", "source": "graphene://middleauth+https://…"},
      {"type": "segmentation", "name": "second", "source": "graphene://middleauth+https://…"}
    ]
  },
  "items": [
    {
      "id": "e01",
      "caption": "optional, shown under the question",
      "position": [24697, 9908, 4292.5],
      "scale": {"projection": 10000, "crossSection": 2},
      "segments": {"orphan": {"648518346974762954": "#f97316"},
                   "target": {"648518347577392808": "#3b82f6"}},
      "hidden":   {"second": {"648518347000000000": "#a855f7"}},
      "points":   {"contact": [[24697, 9908, 4292.5]]}
    }
  ]
}
```

| Field | Required | What it is |
| ----- | -------- | ---------- |
| `version` | yes | `1`. Anything else is refused. |
| `name` | no | Shown at the top of the card, and in the CSV's file name. Default `Eye check`. |
| `question` | yes | One question, the same for every item. |
| `choices` | yes | 2 to 8 answers (one colour each in the card's progress strip). `value` (required) is what the verdict records; `label` is what the button says (default: the value); `key` and `colour` are optional, see Keys and Answer colours below. |
| `base` | yes* | A neuroglancer state every item is drawn on. It needs `dimensions` and a `layers` list, each layer with a unique `name`; a layer items put segments in needs a segmentation `type`, and one they put points in must be a local annotation layer (`"source": "local://annotations"`). A camera in it (`position`, `projectionScale`, `crossSectionScale`) is where an item opens that gives none (an item with its own `scene` uses that scene's camera instead). |
| `items` | yes | At least one. |
| `items[].id` | yes | Text, unique. A number is refused. |
| `items[].caption` | no | Text shown with the item. |
| `items[].position` | no | Where the camera opens, in `base`'s units (one number per dimension). |
| `items[].scale` | no | `projection` (3D zoom) and `crossSection` (2D zoom), positive numbers, neuroglancer's own units. Needs a `position`, in the item or in `base`. Applied to the first item shown and on **Back to start**; between items the reader's own zoom stays, unless they tick `Reset zoom` on the card or a move reloads the viewer (a per-item `scene` changing a setting outside its layers, see below). |
| `items[].segments` | no | Layer name → {segment id → colour}. The ids this item shows in that layer. |
| `items[].hidden` | no | The same shape. Drawn only while the reader presses **Hidden layers**: a second suggestion, the answer, anything the reader should see only on request. |
| `items[].points` | no | Layer name → list of points, each in `base`'s units. |
| `items[].scene` | no | A whole neuroglancer state for this item, instead of `segments`/`hidden`/`points`. The slow path; see below. |

\* `base` may be left out only if every item has its own `scene`.

Rules the card enforces. A file that breaks one is refused whole, with a sentence naming the item
and the field, so a check never quietly loses items:

- **Every layer an item names must be in `base`.** The one exception is `points`: a points layer
  missing from `base` is added as a local annotation layer. A segmentation layer missing from `base`
  is refused, since the card cannot guess its source.
- **A layer some item fills is empty on every item that does not name it**, whatever `base`
  lists in it. A layer no item names keeps what `base` gives it (the EM, a fixed context neuron).
- **Segment ids are text**, as object keys, which JSON always writes as strings. Never write an id
  as a number anywhere: an 18-digit id does not survive a float.
- **Colours** are `#rrggbb`, `#rgb`, or `""` / `null` for neuroglancer's own colour.
- **Keys.** A choice's `key` must be one of `Q W T Y G` (either case); any other refuses the file.
  Choices without one take the free ones in order. Past five, a choice is a button only. Two
  choices may not ask for the same key.
- **Answer colours.** Each answer's button and its cells in the progress strip take one of the
  chart palette's eight colours: `blue orange teal yellow pink green purple red`. A choice's
  `colour` names one (either case); any other word refuses the file, and two choices may not ask
  for the same one. A choice without one takes the colour its label names, if it names exactly one
  ("Green" is green; also `cyan`/`turquoise` → teal, `amber`/`gold` → yellow, `magenta` → pink,
  `violet` → purple) and no earlier choice has it. The rest take the free colours in order,
  skipping any the question or a choice names, so in "which object does the orange piece belong
  to?" "None of these" is not orange. These colours are the card's, not the scene's: write the
  scene's segment colours to match if the answers name them.
- **`segments` and `hidden` may not name the same layer** in one item.
- **A zoom needs a place to look at:** an item that opens with a zoom (its `scale`, or `base`'s
  `projectionScale`/`crossSectionScale`) and no `position` in itself or in `base` is refused.

**Keep every item on the same layer list.** Moving between items is fast (about 0.7 s, measured 2026-12-08 on the Aedes check in Chrome)
because Coda changes the live layers' segments and points in place and rebuilds nothing. That
holds when items differ only in `segments`, `hidden`, `points` and the camera. A per-item `scene`
whose layers differ from the last item's makes the move rebuild every layer, meshes included,
though the camera and the reader's zoom stay. One that differs in a setting outside the layers,
such as `layout` or an orientation, makes the move a reload of the viewer, which opens at the
item's own camera and zoom.

**Blind checks:** the card shows only what the file gives. Keep scores, sizes and anything else
that would lead the reader in your own records, keyed by item id.

## The workflow

Two nodes and one wire, opening straight into a dashboard: the Eye Check on the left, the viewer on
the right. The item file goes in as **text**, in the `items` param.

```json
{
  "version": 1,
  "meta": {"name": "dense eye 1"},
  "nodes": [
    {"id": "check", "type": "seam:eyeCheck", "position": {"x": 0, "y": 0},
     "params": {"items": "<the item file, as a JSON string>"}},
    {"id": "view", "type": "out.neuroglancer", "position": {"x": 480, "y": 0},
     "params": {"layout": "xy-3d", "showLayerBar": true}}
  ],
  "edges": [
    {"id": "e1", "source": "check", "sourceHandle": "dataset",
     "target": "view", "targetHandle": "dataset"}
  ],
  "dashboard": {
    "columns": 3,
    "open": true,
    "cells": [{"nodeId": "check", "h": 6}, {"nodeId": "view", "w": 2, "h": 6}]
  }
}
```

- `layout` is the Neuroglancer card's, and it wins over `base`'s: `3d`, `xy-3d` (a section and
  3D) or `4panel`.
- **Keep `showLayerBar` on.** It shows neuroglancer's layer bar in the card, so the reader can
  switch a layer off to see past it (the EM, one of two coloured pieces) and back on. Off, the
  card shows no layer controls at all.
- `"open": true` opens the dashboard rather than the canvas. `h: 6` is the full height.
- Instead of `items`, you may give `itemsUrl` (`https://…`, `gh://<user>/<gist>`,
  `gs://<bucket>/<path>`).
  The card then shows a **Load** button naming the host and reads nothing until it is pressed.
  A gist is read as a Coda link reads one: its only file, or the one ending `.coda.json`.
  Inline `items` is the normal route: the whole check travels in the link.

## The link

`https://coda.science/#!c1.` followed by the workflow, minified, deflated raw (no zlib header), in
base64url without padding:

```python
import base64, json, zlib

def coda_link(workflow: dict, site: str = "https://coda.science/") -> str:
    text = json.dumps(workflow, separators=(",", ":"), ensure_ascii=False)
    z = zlib.compressobj(level=9, wbits=-15)          # raw deflate
    packed = z.compress(text.encode()) + z.flush()
    return site + "#!c1." + base64.urlsafe_b64encode(packed).decode().rstrip("=")

def eye_check_workflow(check: dict, layout: str = "xy-3d") -> dict:
    return {
        "version": 1,
        "meta": {"name": check.get("name", "Eye check")},
        "nodes": [
            {"id": "check", "type": "seam:eyeCheck", "position": {"x": 0, "y": 0},
             "params": {"items": json.dumps(check, separators=(",", ":"))}},
            {"id": "view", "type": "out.neuroglancer", "position": {"x": 480, "y": 0},
             "params": {"layout": layout, "showLayerBar": True}},
        ],
        "edges": [{"id": "e1", "source": "check", "sourceHandle": "dataset",
                   "target": "view", "targetHandle": "dataset"}],
        "dashboard": {"columns": 3, "open": True,
                      "cells": [{"nodeId": "check", "h": 6}, {"nodeId": "view", "w": 2, "h": 6}]},
    }

link = coda_link(eye_check_workflow(check))
```

`https://coda.science/#!{…}` with the workflow as plain JSON also works, and is handy for reading
a link by eye, but it is about three times longer. The other link forms (a gist, a bucket, a URL)
are in [persistence.md](persistence.md); from JavaScript or the MCP server, `shareLink` makes the
packed one ([mcp.md](mcp.md)).

**Sizes** (measured 2026-12-08 with the Python above, the Aedes "dense eye" check, two
segmentation layers per item): 1,134 characters for one item, then about 57 an item — 62 items in
4,613 characters, roughly 150 items in 10 kB. Split a longer check, or use `itemsUrl`: chat
clients may cut a link past that.

## Reading the verdicts back

### From the CSV

**Copy CSV** and **Download CSV** on the card write one row per item, in file order, judged or not:

| Column | What it is |
| ------ | ---------- |
| `item` | the item's id |
| `verdict` | the chosen choice's `value`, empty if none |
| `note` | the reader's note, empty if none |
| `at` | when the verdict was given, ISO 8601 UTC, empty if none |
| `seconds` | time the item was shown before its verdicts, added up (see below), to 0.1 s; empty if never answered |

```python
import csv
with open("verdicts.csv", newline="") as f:
    rows = {row["item"]: row for row in csv.DictReader(f)}   # ids stay text
```

### From a Coda link the reader sends you

The reader presses **Share workflow**, keeps **In the link**, and sends you the link. Decode it,
find your Eye Check node, and read its `verdicts` param:

```python
import base64, json, zlib
from urllib.parse import unquote

def read_coda_link(link: str) -> dict:
    payload = unquote(link.split("#!", 1)[1])
    if payload.startswith("{"):
        return json.loads(payload)
    if not payload.startswith("c1."):
        raise ValueError("not a packed Coda link (a gist or URL link points elsewhere)")
    blob = payload[3:]
    raw = base64.urlsafe_b64decode(blob + "=" * (-len(blob) % 4))
    return json.loads(zlib.decompress(raw, wbits=-15))

def check_name(items: str) -> "str | None":
    """An item file's name as the card shows it, or None for text that is not a check."""
    try:
        check = json.loads(items or "{}")
    except ValueError:
        return None
    if not isinstance(check, dict):
        return None
    named = check.get("name")
    return (named.strip() if isinstance(named, str) else "") or "Eye check"

def eye_verdicts(link: str, name: str) -> dict:
    """The verdicts of the check called `name` (its item file's "name", default "Eye check")."""
    graph = read_coda_link(link)
    nodes = [n for n in graph["nodes"] if n["type"] == "seam:eyeCheck"
             and check_name(n["params"].get("items")) == name]
    if len(nodes) != 1:
        raise ValueError(f"{len(nodes)} Eye Check nodes hold a check called {name!r}")
    node = nodes[0]
    record = json.loads(node["params"].get("verdicts") or '{"version": 1, "items": {}}')
    if record.get("version") != 1:
        raise ValueError(f"verdicts of version {record.get('version')}")
    return record["items"]
```

The `verdicts` param is a JSON string, **the contract this guide promises**:

```json
{"version": 1, "items": {
  "e01": {"verdict": "yes", "at": "2026-12-08T14:02:11.000Z", "note": "thin branch", "seconds": 12.4},
  "e02": {"verdict": "no", "at": "2026-12-08T14:02:30.000Z", "seconds": 3.1},
  "e03": {"seconds": 8}
}}
```

- Every field is optional; read with `.get`. An item with nothing at all is absent.
- `verdict` is a choice's `value`; `at` is there only with a verdict.
- `seconds` is a running total, written with each verdict: the time the item was shown before it,
  added to what the record already held, so it carries across reloads and sessions. It is
  wall-clock time while the card is open, a hidden tab or a reader who walked away included. Time
  not yet attached to a verdict is held by the open card only: time after an item's last verdict,
  on an item never answered, or before a reload on an item answered after it, is not recorded. A record with `seconds`
  alone had a verdict that was taken back with `U`.
- Items are written in id order, numbers in ids compared as numbers (`e2` before `e10`).
- A change to this shape will be a new `version`.

The link and the CSV say the same thing; the link also keeps the check itself, so a reader can
reopen it and carry on.

## What happens to the reader's verdicts

Coda keeps no copy anywhere but the reader's browser, by its usual rules for a document
([persistence.md](persistence.md), "The open workflows, across a reload"):

- **Reload:** kept. Each change is saved within about a second.
- **The link opened again in the same tab** (it opens on a reload): a second copy of the check
  opens beside the first; the verdicts so far are in the first, in the document switcher.
- **The link opened in another tab:** a separate copy. The two tabs' verdicts never meet.
- **A closed tab:** not reliably recoverable. A fresh tab may reopen the last workflow, and the
  browser's "reopen closed tab" may bring the tab back, but neither is a promise.

## What to tell the reader

Click into the viewer once, then answer with the letter on each answer button; `J`/`K` move,
`U` takes back the last answer, `Enter` writes a note. The card's help page (the **?** on it) has
the rest. And: **when you stop, press Copy CSV (or Share workflow → In the link) and send me what
it gives.**
