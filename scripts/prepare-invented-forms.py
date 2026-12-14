#!/usr/bin/env python3
"""Bind original Shakedia blank pages to the renderer's fictional field values."""

import argparse
import hashlib
import io
import json
import re
import unicodedata
from pathlib import Path

from pypdf import PdfReader, PdfWriter


LAYOUTS = {1, 5, 10}
COPY_KINDS = {"text", "inline_text", "digit_boxes", "date_boxes"}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def pinned(path, digest):
    data = path.read_bytes()
    if sha256(data) != digest:
        raise ValueError(f"SHA-256 mismatch for {path.name}")
    return data


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode()


def wrong_id_checksum(value):
    if not re.fullmatch(r"[0-9]{9}", value):
        return False
    products = [int(digit) * (1 + index % 2) for index, digit in enumerate(value)]
    return sum(number // 10 + number % 10 for number in products) % 10 != 0


def field_text(value, limit):
    return isinstance(value, str) and 0 < len(value) <= limit and value == value.strip() and all(
        unicodedata.category(char) not in {"Cc", "Cf"} for char in value
    )


def copy_fields(blank, filled):
    def shape(field):
        return field["id"], field["label"], field["kind"], field["bbox_pt"]

    if [shape(f) for f in blank["fields"]] != [shape(f) for f in filled["fields"]]:
        raise ValueError(f"Field shapes disagree for {blank['page_id']}")

    fields = []
    for field in filled["fields"]:
        if field["kind"] not in COPY_KINDS:
            continue
        field_id, label, value = field["id"], field["label"], field["written_text"]
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", field_id) or not field_text(label, 160) or not field_text(value, 240):
            raise ValueError(f"Invalid copy field {blank['page_id']}:{field_id}")
        if field_id == "phone" and not re.fullmatch(r"000[0-9]{6}", value):
            raise ValueError(f"Phone value must use the fictional prefix on {blank['page_id']}")
        fields.append({"id": field_id, "label": label, "value": value, "bboxPt": field["bbox_pt"]})

    by_id = {field["id"]: field["value"] for field in fields}
    if not 1 <= len(fields) <= 8 or len(by_id) != len(fields) or not wrong_id_checksum(by_id.get("id", "")):
        raise ValueError(f"Invalid copy list or check digit on {blank['page_id']}")
    return fields


def prepare(source, manifest_sha, destination):
    manifest = json.loads(pinned(source / "MANIFEST.json", manifest_sha))
    fields_sha = manifest["scan_fields_sha256"]
    filled = [json.loads(line) for line in pinned(source / "scan-fields.jsonl", fields_sha).splitlines()]
    by_page = {row["page_id"]: row for row in filled}
    if len(by_page) != len(filled):
        raise ValueError("Duplicate page IDs in the filled field JSON")

    assets = {}
    entries = {}
    for pack in manifest["blank_packs"]:
        pdf = PdfReader(io.BytesIO(pinned(source / pack["pdf"], pack["pdf_sha256"])))
        blanks = json.loads(pinned(source / pack["fields"], pack["fields_sha256"]))
        if len(pdf.pages) != len(blanks) or len(blanks) != pack["pages"]:
            raise ValueError(f"Page count differs for {pack['pdf']}")
        for page_number, (leaf, blank) in enumerate(zip(pdf.pages, blanks), 1):
            if blank["layout"] not in LAYOUTS or blank["form_pages"] != 1:
                continue
            page_id = blank["page_id"]
            ref = by_page[page_id]
            source_page = {"page": page_number, "sha256": pack["pdf_sha256"]}
            if (page_id in entries or blank["page"] != page_number or blank["document_state"] != "blank"
                    or blank["split"] != "TRAIN" or ref["split"] != "TRAIN"
                    or ref["source_blank_page"] != source_page or ref["wording_sha256"] != blank["wording_sha256"]
                    or any(field["written_text"] for field in blank["fields"])
                    or blank["template_id"] not in leaf.extract_text().splitlines()):
                raise ValueError(f"Blank or reference provenance differs for {page_id}")
            fields = copy_fields(blank, ref)
            pdf_writer = PdfWriter()
            pdf_writer.add_page(leaf)
            buffer = io.BytesIO()
            pdf_writer.write(buffer)
            sheet = buffer.getvalue()
            sheet_sha = sha256(sheet)
            reference = json_bytes({"schema": "heocr.contributor.form_reference.v1", "page": page_id,
                                    "worksheetSha256": sheet_sha, "fields": fields})
            reference_sha = sha256(reference)
            assets[f"contributor-v1/sheets/{sheet_sha}.pdf"] = sheet
            assets[f"contributor-v1/form-references/{reference_sha}.json"] = reference
            entries[page_id] = {
                "task": {"id": page_id, "page": page_id, "kind": "form", "pack": "FORMS-INV", "variant": "worksheet",
                         "sheetSha256": sheet_sha, "referenceSha256": reference_sha},
                "sourceBlank": {"file": pack["pdf"], **source_page},
                "wordingSha256": blank["wording_sha256"],
            }

    if len(entries) != manifest["families"] * len(LAYOUTS) or len(assets) != len(entries) * 2:
        raise ValueError("Incomplete starter pack or duplicate asset bytes")
    for name, digest in manifest["font_notice_sha256"].items():
        assets[f"notices/{name}"] = pinned(source / "notices" / name, digest)

    index = json_bytes({"schema": "heocr.forms_inv.train_pack.v1", "split": "TRAIN", "contentLicence": "CC0-1.0",
                        "sourceManifestSha256": manifest_sha, "sourceFieldsSha256": fields_sha,
                        "entries": list(entries.values())})
    destination.mkdir(parents=True, exist_ok=False)
    for key, contents in {**assets, "pack.json": index}.items():
        path = destination / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(contents)
    print(f"{len(entries)} TRAIN worksheets; pack SHA-256 {sha256(index)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="hw-gen's FORMS-INV output directory")
    parser.add_argument("manifest_sha256", help="approved SHA-256 of MANIFEST.json")
    parser.add_argument("destination", type=Path, help="new private staging directory")
    args = parser.parse_args()
    prepare(args.source, args.manifest_sha256, args.destination)
