"""Write two toy sets of parent chains, the way SEAM's pipeline is asked to write them
(docs/seam-orphan-sets-plan.md): pyarrow, SNAPPY, every id a string column.

    python3 -I src/packs/seam/__fixtures__/make_orphans.py

`pc-test` is a clean set: three orphans, one with two chains, one with one, one with none.
`pc-damaged` holds one of each thing the loader checks: chains out of score order, a path that
does not start at its orphan, an orphan whose only chain is such a path, an orphan the manifest names
and the files do not, a chain missing a step in the links, contacts out of `listing` order, a contact with no supervoxel, and counts that disagree
with the manifest.

The index also lists the merge-candidate fixture (`../fixture.json`), so a test can see each
loader offer only its own kind.
"""

import json
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

out = Path(__file__).parent / "orphans"

# 18 digits, past 2**53: a float64 anywhere on the way names a different segment.
O1, O2, O3 = "720575940600000001", "720575940600000002", "720575940600000003"
O4 = "720575940600000004"
O5 = "720575940600000005"  # named by the damaged manifest, absent from its files
P1, N1, N2, N3 = "720575940611111111", "720575940622222222", "720575940633333333", "720575940644444444"

CHAINS = pa.schema([
    ("orphan", pa.string()), ("rank", pa.int64()), ("path", pa.string()), ("parent", pa.string()),
    ("parent_l2", pa.int64()), ("parent_by", pa.string()), ("links", pa.int64()),
    ("score", pa.float64()), ("weakest", pa.float64()), ("reason", pa.string()),
    ("searches", pa.int64()),
])
LINKS = pa.schema([
    ("orphan", pa.string()), ("path", pa.string()), ("step", pa.int64()), ("from", pa.string()),
    ("to", pa.string()), ("conf", pa.float64()), ("listing", pa.int64()), ("end_uid", pa.int64()),
    ("contact_x", pa.float64()), ("contact_y", pa.float64()), ("contact_z", pa.float64()),
    ("min_dist_um", pa.float64()), ("cand_sv", pa.string()), ("tip_sv", pa.string()),
    ("cand_l2", pa.int64()), ("nucleus", pa.bool_()), ("source", pa.string()), ("rank", pa.int64()),
    ("tip_x", pa.float64()), ("tip_y", pa.float64()), ("tip_z", pa.float64()),
    ("q", pa.float64()), ("r", pa.float64()), ("p_tip", pa.float64()), ("organelle", pa.bool_()),
])


def chain(orphan, path, score, weakest, parent_l2=60, by="size", rank=None):
    return dict(orphan=orphan, rank=rank, path="/".join(path), parent=path[-1], parent_l2=parent_l2,
                parent_by=by, links=len(path) - 1, score=score, weakest=weakest, reason=None,
                searches=4)


def none(orphan, reason):
    return dict(orphan=orphan, rank=None, path=None, parent=None, parent_l2=None, parent_by=None,
                links=None, score=None, weakest=None, reason=reason, searches=2)


def link(orphan, path, step, conf, listing=1, uid=1, cand_sv="88001", tip_sv="88002"):
    ids = path
    return {"orphan": orphan, "path": "/".join(path), "step": step, "from": ids[step - 1],
            "to": ids[step], "conf": conf, "listing": listing, "end_uid": uid,
            "contact_x": 1000.0 * step, "contact_y": 2000.0, "contact_z": 3000.0 + listing,
            "min_dist_um": 0.2, "cand_sv": cand_sv, "tip_sv": tip_sv, "cand_l2": 12,
            "nucleus": None, "source": None, "rank": listing, "tip_x": 900.0 * step,
            "tip_y": 2000.0, "tip_z": 3000.0, "q": 0.4, "r": 0.5, "p_tip": 0.9,
            "organelle": False}


A = [O1, P1, N1]
B = [O1, N2]
C = [O2, N1]

clean_chains = [
    chain(O1, A, 0.6, 0.75, rank=1),
    chain(O1, B, 0.3, 0.3, rank=2),
    chain(O2, C, 0.8, 0.8, by="nucleus", rank=1),
    none(O3, "no candidates"),
]
clean_links = [
    link(O1, A, 1, 0.8, uid=11), link(O1, A, 1, 0.5, listing=2, uid=11),
    link(O1, A, 2, 0.75, uid=12),
    link(O1, B, 1, 0.3, uid=13),
    link(O2, C, 1, 0.8, uid=21),
]

D = [O3, N3]
damaged_chains = [
    chain(O1, B, 0.3, 0.3, rank=1),                 # out of score order
    chain(O1, A, 0.6, 0.75, rank=2),
    chain(O2, C, 0.8, 0.8, by="nucleus", rank=1),
    chain(O2, [N2, N1], 0.5, 0.5, rank=2),          # does not start at its orphan
    chain(O3, D, 0.4, 0.4, rank=1),                 # no links rows
    chain(O4, [N3, N1], 0.7, 0.7, rank=1),          # O4's only chain disagrees with its row
]
damaged_links = [
    link(O1, A, 1, 0.5, listing=2, uid=11), link(O1, A, 1, 0.8, uid=11),  # out of listing order
    link(O1, A, 2, 0.75, uid=12),
    link(O1, B, 1, 0.3, uid=13, cand_sv=None),      # no supervoxel on one side
    link(O2, C, 1, 0.8, uid=21),
    link(O2, [N2, N1], 1, 0.5, uid=22),
]


def write(set_id, chains, links, counts, orphans=(O1, O2, O3)):
    folder = out / set_id
    folder.mkdir(parents=True, exist_ok=True)
    pq.write_table(pa.Table.from_pylist(chains, schema=CHAINS), folder / "chains.parquet",
                   compression="snappy")
    pq.write_table(pa.Table.from_pylist(links, schema=LINKS), folder / "links.parquet",
                   compression="snappy")
    manifest = {
        "kind": "parent-chains",
        "version": f"{set_id}-0123abcd",
        "commit": "0123456789abcdef0123456789abcdef01234567",
        "datastack": "wclee_aedes_brain",
        "dataset": "aedes",
        "snapshot": "2026-12-01T00:00:00Z",
        "orphans": list(orphans),
        "rule": {"parent_l2": 41, "nucleus": True, "max_chains": 5, "max_links": 6},
        "counts": counts,
    }
    (folder / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")


write("pc-test", clean_chains, clean_links, {"orphans": 3, "chains": 3, "links": 5})
write("pc-damaged", damaged_chains, damaged_links, {"orphans": 4, "chains": 99, "links": 6},
      orphans=(O1, O2, O3, O4, O5))

index = {
    "what": "Sets of parent chains for Coda's tests, beside one merge-candidate set.",
    "sets": [
        {"id": "pc-test", "kind": "parent-chains", "path": "pc-test/manifest.json",
         "label": "Toy parent chains", "datastack": "wclee_aedes_brain",
         "snapshot": "2026-12-01T00:00:00Z", "counts": {"orphans": 3, "chains": 3}},
        {"id": "pc-damaged", "kind": "parent-chains", "path": "pc-damaged/manifest.json",
         "label": "Toy parent chains, damaged", "datastack": "wclee_aedes_brain",
         "snapshot": "2026-12-01T00:00:00Z", "counts": {"orphans": 3, "chains": 99}},
        {"id": "rv2", "path": "../fixture.json", "label": "Aedes rv2 merge candidates",
         "datastack": "wclee_aedes_brain"},
        # No `kind`, so listed as a merge set, but its manifest is a set of parent chains.
        {"id": "pc-unkinded", "path": "pc-test/manifest.json", "label": "Wrong about its kind"},
    ],
}
(out / "index.json").write_text(json.dumps(index, indent=1) + "\n")
