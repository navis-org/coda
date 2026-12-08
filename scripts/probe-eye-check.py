"""The Python half of `pnpm probe:eye-check` (docs/seam-eye-check-plan.md, phase 5).

Everything an agent would do, done with the code `docs/eye-check.md` prints: the guide's Python
blocks are read out of the document and run as they stand, so this checks the guide, not a copy.

    python3 scripts/probe-eye-check.py convert <SEAM items.json> <out v1 file>
    python3 scripts/probe-eye-check.py link <v1 file> <site>
    python3 scripts/probe-eye-check.py read <name> <csv file> <link>

`convert` turns SEAM's old Aedes form (one Spelunker link per item) into item file v1, and passes
a v1 file through as it is. Test data preparation, not part of the guide: SEAM's own helper will
write v1 directly, and then this half goes (a follow-up in the plan's "Phase 5 results"). The
question and answers it writes are this one check's, the Aedes dense eye check.
"""

import copy
import json
import os
import re
import shutil
import sys
import tempfile
import urllib.parse
from pathlib import Path

GUIDE = Path(__file__).resolve().parent.parent / "docs" / "eye-check.md"


def guide() -> dict:
    """The guide's Python, run: its functions, by name."""
    blocks = re.findall(r"```python\n(.*?)```", GUIDE.read_text(), re.S)
    # The writer block ends by using the agent's own `check`: an empty one, so it runs as written.
    scope: dict = {"check": {}}
    for block in blocks:
        if "def " in block:  # the rest are examples of use, run by `read` where they apply
            exec(block, scope)
    return scope


def guide_csv(path: str) -> dict:
    """The guide's CSV example, run as written against `path` (it opens "verdicts.csv")."""
    blocks = re.findall(r"```python\n(.*?)```", GUIDE.read_text(), re.S)
    (example,) = [b for b in blocks if 'open("verdicts.csv"' in b]
    here = os.getcwd()
    with tempfile.TemporaryDirectory() as folder:
        shutil.copy(path, os.path.join(folder, "verdicts.csv"))
        os.chdir(folder)
        try:
            scope: dict = {}
            exec(example, scope)
            return scope["rows"]
        finally:
            os.chdir(here)


def convert(src: str, out: str) -> None:
    old = json.load(open(src))
    if isinstance(old, dict) and "version" in old:
        json.dump(old, open(out, "w"))
        print(f"{len(old['items'])} items (v1 already)")
        return
    states = [json.loads(urllib.parse.unquote(it["link"].split("#!", 1)[1])) for it in old]
    widest = max(states, key=lambda s: len(s["layers"]))
    base = copy.deepcopy(widest)
    for key in ("position", "crossSectionScale", "projectionScale", "title"):
        base.pop(key, None)
    for layer in base["layers"]:
        for key in ("segments", "segmentColors", "annotations", "visible"):
            layer.pop(key, None)
    items = []
    for it, s in zip(old, states):
        item = {
            "id": it["id"],
            "position": s["position"],
            "scale": {"projection": s["projectionScale"], "crossSection": s["crossSectionScale"]},
        }
        for layer in s["layers"]:
            if layer["type"] == "segmentation":
                # A `!` id is listed but hidden in neuroglancer: not shown, so not the item's.
                colours = {
                    str(i): layer.get("segmentColors", {}).get(str(i), "")
                    for i in layer.get("segments", [])
                    if not str(i).startswith("!")
                }
                part = "segments" if layer.get("visible", True) else "hidden"
                item.setdefault(part, {})[layer["name"]] = colours
            elif layer["type"] == "annotation":
                item.setdefault("points", {})[layer["name"]] = [
                    a["point"] for a in layer.get("annotations", [])
                ]
        items.append(item)
    check = {
        "version": 1,
        "name": "dense eye 1",
        "question": "Does the orange piece belong to the blue neuron?",
        "choices": [
            {"value": "yes", "label": "Belongs to blue"},
            {"value": "no", "label": "Belongs elsewhere"},
            {"value": "notn", "label": "Not a neuron piece"},
            {"value": "cant", "label": "Can't tell"},
        ],
        "base": base,
        "items": items,
    }
    json.dump(check, open(out, "w"), indent=1)
    print(f"{len(items)} items")


def link(path: str, site: str) -> None:
    g = guide()
    print(g["coda_link"](g["eye_check_workflow"](json.load(open(path))), site))


def read(name: str, csv_path: str, link: str) -> None:
    """Both readings, as JSON: the CSV's verdicts and the link's, item → value."""
    g = guide()
    rows = guide_csv(csv_path)
    from_csv = {item: row["verdict"] for item, row in rows.items() if row["verdict"]}
    record = g["eye_verdicts"](link, name)
    from_link = {item: r["verdict"] for item, r in record.items() if r.get("verdict")}
    print(json.dumps({"csv": from_csv, "link": from_link}))


if __name__ == "__main__":
    command, *rest = sys.argv[1:]
    {"convert": convert, "link": link, "read": read}[command](*rest)
