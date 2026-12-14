"""Verify an eval-admitted producer manifest and stage its exact print PDFs and references."""

import argparse
import hashlib
import json
import math
import re
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf


MM = 72 / 25.4
FOOTER_INSET = 64
SCALES = {"actual": 1.0, "fit": 0.95}
KINDS = {"fill-by-hand": "FB", "pre-filled": "FF"}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def write_json(path, data):
    raw = (json.dumps(data, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()
    path.write_bytes(raw)
    return sha(raw)


def asset(base, pin):
    path = (base / pin["path"]).resolve()
    if not path.is_relative_to(base):
        raise ValueError("asset path leaves the producer bundle")
    raw = path.read_bytes()
    if len(raw) != pin["bytes"] or sha(raw) != pin["sha256"]:
        raise ValueError(f"source asset does not match its pin: {pin['path']}")
    return raw


def code_clearance(page, template, scale):
    bounds = page.rect
    footer = pymupdf.Rect(0, bounds.height - FOOTER_INSET, bounds.width, bounds.height)
    label, = page.search_for(template, clip=footer)
    bars = [d["rect"] for d in page.get_drawings() if d["type"] == "f" and footer.contains(d["rect"])]
    if not bars or len({round(bar.y0, 2) for bar in bars}) != 1:
        raise ValueError(f"expected a single printed barcode on {template}")
    barcode = pymupdf.Rect(bars[0])
    for bar in bars[1:]:
        barcode |= bar
    quiet_zone = barcode + (-18, 0, 18, 0)
    dx, dy = bounds.width * (1 - scale) / 2, bounds.height * (1 - scale) / 2
    margins = []
    for rect in (label, quiet_zone):
        scaled = pymupdf.Rect(*(v * scale for v in rect))
        for fitted in (scaled, scaled + (dx, dy, dx, dy)):
            margins.append(min(fitted.x0, fitted.y0, bounds.width - fitted.x1, bounds.height - fitted.y1) / MM)
    clearance = math.floor(min(margins) * 1000) / 1000
    if clearance < 12:
        raise ValueError(f"{template}: code clearance {clearance} mm at {scale:.0%}")
    return clearance, quiet_zone + (0, -4, 0, 4)


def same_render(page, source):
    def image(p):
        pix = p.get_pixmap(colorspace=pymupdf.csGRAY)
        return pix.width, pix.height, pix.samples
    with pymupdf.open(stream=source, filetype="pdf") as original:
        return len(original) == 1 and image(page) == image(original[0])


def check_reference(ref, entry, sheet, manual):
    if ref["page"] != entry["pageId"] or ref["worksheetSha256"] != sha(sheet):
        raise ValueError("a worksheet reference was paired with the wrong page")
    fields = {field["id"]: field["value"] for field in ref["fields"]}
    ident = fields.get("id", "")
    if not re.fullmatch(r"[0-9]{9}", ident):
        raise ValueError("a form ID is missing or invalidly formatted")
    products = [int(digit) * (1 + position % 2) for position, digit in enumerate(ident)]
    if sum(value // 10 + value % 10 for value in products) % 10 == 0:
        raise ValueError("a form ID has a valid check digit")
    if "phone" in fields and not re.fullmatch(r"000[0-9]{6}", fields["phone"]):
        raise ValueError("expected a fictional phone number")
    if manual and fields.keys() & {"signature", "stamp"}:
        raise ValueError("manual copy guides must leave signatures and stamps blank")


def prepare(base, output, manifest_pin, eval_commit):
    producer_bytes = (base / "manifest.json").read_bytes()
    if sha(producer_bytes) != manifest_pin or not re.fullmatch(r"[0-9a-f]{40}", eval_commit):
        raise ValueError("expected the exact producer manifest and merged admission record commit")
    source = json.loads(producer_bytes)
    if (source["schema"], source["split"], source["contentLicence"]) != (
        "heocr.forms_inv.public_contribution_packs.v1", "TRAIN", "CC0-1.0"
    ):
        raise ValueError("expected CC0 FORMS-INV TRAIN packs")
    for key in ("unchangedFormWordingSubset", "newInstructionSheetWording"):
        asset(base, source[key])
    modes = {(p["kind"], p["capturePages"]) for p in source["packs"]}
    if len(source["packs"]) != 6 or modes != {(kind, size) for kind in KINDS for size in (5, 10, 20)}:
        raise ValueError("expected each of the six admitted chooser options")
    output.mkdir(mode=0o700)
    notices = output / "notices"
    notices.mkdir()
    for pin in source["fontNotices"]:
        (notices / Path(pin["path"]).name).write_bytes(asset(base, pin))
    seen_codes = set()
    with TemporaryDirectory(dir=output) as transient:
        scratch = Path(transient)
        reads = {mode: [] for mode in SCALES}
        for pack in source["packs"]:
            manual = pack["kind"] == "fill-by-hand"
            package = f'{KINDS[pack["kind"]]}-{pack["capturePages"]:02d}-01'
            bundle = output / package
            refs = bundle / "refs"
            refs.mkdir(parents=True)
            pdf = asset(base, pack["pdf"])
            facing = asset(base, pack["facingPdf"]) if manual else pdf
            pages = {}
            proofs = {mode: [] for mode in SCALES}
            with pymupdf.open(stream=pdf, filetype="pdf") as original, pymupdf.open(stream=facing, filetype="pdf") as delivery:
                if len(original) != pack["capturePages"] or len(delivery) != len(original) * (2 if manual else 1):
                    raise ValueError(f"{package}: wrong physical page count")
                for entry in pack["entries"]:
                    sheet = asset(base, entry["sheet"])
                    reference = asset(base, entry["reference"])
                    check_reference(json.loads(reference),entry,sheet,manual)
                    (refs / f"{sha(reference)}.json").write_bytes(reference)
                    if not same_render(original[entry["packPage"] - 1], sheet):
                        raise ValueError(f"{package}: the standalone page and its source pack differ")
                    capture_page = entry["pairedFormPage"] if manual else entry["packPage"]
                    planned = [(capture_page, entry["code"], "capture", sheet)]
                    if manual:
                        planned.append((entry["pairedGuidePage"], entry["guideCode"], "values", asset(base, entry["guide"])))
                    for number, code, role, expected in planned:
                        if number in pages or code in seen_codes or not 1 <= number <= len(delivery):
                            raise ValueError(f"{package}: overlapping physical pages or codes")
                        seen_codes.add(code)
                        page = delivery[number - 1]
                        if not same_render(page, expected):
                            raise ValueError(f"{package}: wrong printed page at position {number}")
                        pages[number] = {"pdf_page": number, "code": code, "role": role}
                        if role == "capture":
                            pages[number]["reference_sha256"] = sha(reference)
                        for mode, scale in SCALES.items():
                            margin, clip = code_clearance(page, entry["pageId"].rsplit("-", 1)[0], scale)
                            proofs[mode].append(margin)
                            image = scratch / f"{package}-{number}-{mode}.png"
                            zoom = scale * 300 / 72
                            page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip, colorspace=pymupdf.csGRAY).save(image)
                            reads[mode].append(f"{image}\t{code}")
                if len(pages) != len(delivery):
                    raise ValueError(f"{package}: a printed page has no manifest entry")
            checked = {mode: {"min_code_margin_mm": min(margins), "decoded_pages": len(margins)}
                       for mode, margins in proofs.items()}
            manifest = {"schema": "heocr.print_pack_manifest.v1", "package_id": package, "split": "train",
                        "origin": "own_synthetic", "source": f"FORMS-INV producer manifest {manifest_pin}",
                        "pdf_sha256": sha(facing), "pages": [pages[n] for n in sorted(pages)], "print_proof": checked}
            pin = write_json(bundle / "manifest.json", manifest)
            write_json(bundle / "admission.json", {
                "schema": "heocr.print_pack_admission.v1", "package_id": package, "manifest_sha256": pin,
                "split": "train", "origin": "own_synthetic", "source_manifest_sha256": manifest_pin,
                "eval_record_commit": eval_commit, "pdf_sha256": sha(facing),
            })
            (bundle / "pack.pdf").write_bytes(facing)
            print(package, pin, checked)
        mappings = []
        for mode, entries in reads.items():
            mapping = scratch / f"{mode}.tsv"
            mapping.write_text("\n".join(entries) + "\n")
            mappings.append(mapping)
        subprocess.run(["swift", str(Path(__file__).with_name("check-print-barcodes.swift")), *mappings], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("producer_manifest_sha256")
    parser.add_argument("eval_record_commit")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    output = args.output.resolve()
    if output.exists():
        raise FileExistsError(output)
    with TemporaryDirectory(prefix=".forms-pack-check-", dir=output.parent) as transient:
        staging = Path(transient) / "admitted"
        prepare(args.source.resolve(), staging, args.producer_manifest_sha256, args.eval_record_commit)
        staging.rename(output)
