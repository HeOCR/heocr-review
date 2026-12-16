"""Prepare private TRAIN input for the plenary pilot and batch A. No database writes."""

import argparse
import hashlib
import json
import os
import tarfile
from pathlib import Path

IMAGES = "c7266434e933ac59e56dd7b5571dc40771b29870cac8924918f0b4f6282a7f1f"
MARKS = "143d77c23541abf4de7ee37e3b72e41b20519c8c7f26926438fce6a0b6cfacdc"
LABELS = "3edba0324dad7d20f05dd333b187006349140f3774281f34b54dcad15a4aa2f9"


def read_labels(path, pin):
    with path.open("rb") as raw:
        if hashlib.file_digest(raw, "sha256").hexdigest() != pin:
            raise ValueError("archive SHA-256 mismatch")
        raw.seek(0)
        with tarfile.open(fileobj=raw, mode="r:") as archive:
            member = archive.getmember("crops.jsonl")
            if not member.isfile():
                raise ValueError("expected a regular crops.jsonl member")
            return archive.extractfile(member).read()


def index(data):
    rows = {}
    for row in map(json.loads, data.splitlines()):
        if row["id"] in rows:
            raise ValueError("duplicate source row")
        rows[row["id"]] = row
    return rows


def compare(old, new):
    if old.keys() != new.keys():
        raise ValueError("source IDs changed")
    changed = set()
    for key, row in new.items():
        original = old[key]
        if original["doc_text"] != row["doc_text"]:
            changed.add(key)
        if any(original.get(k) != row.get(k) for k in (original.keys() | row.keys())
               - {"doc_text", "doc_text_marks_restored"}):
            raise ValueError("unexpected change outside transcript labels")
    return changed


def check_batch(manifest, rows, changed):
    selected = set()
    stale = 0
    for item in manifest["items"]:
        if item["kind"] == "verify" and item["origin"] == "synthetic":
            continue
        key = item.get("source_row")
        if (item["kind"] != "correct" or key not in rows or key in selected
                or item["images"] != [rows[key]["crop_sha256"]]):
            raise ValueError("unexpected source row or crop")
        selected.add(key)
        stale += item["prompt"] != rows[key]["doc_text"]
    if not selected or stale:
        raise ValueError(f"selected {len(selected)}, mismatched transcript labels {stale}")
    return {"selected": len(selected), "restored_in_selection": len(selected & changed)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--marks", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--check-manifest", type=Path)
    args = parser.parse_args()
    data = read_labels(args.marks, MARKS)
    if hashlib.sha256(data).hexdigest() != LABELS:
        raise ValueError("label digest mismatch")
    rows = index(data)
    changed = compare(index(read_labels(args.images, IMAGES)), rows)
    result = {"rows": len(rows), "restored": len(changed), "crops_sha256": LABELS}
    if args.check_manifest:
        result.update(check_batch(json.loads(args.check_manifest.read_bytes()), rows, changed))
    # Preserve every code point and the custodian's JSONL digest. Never overwrite a prior batch.
    with open(args.output, "xb", opener=lambda p, flags: os.open(p, flags, 0o600)) as out:
        out.write(data)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
