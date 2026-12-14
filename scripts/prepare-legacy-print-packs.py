#!/usr/bin/env python3
"""Refresh original P/W layouts and verify existing printed codes at both print scales."""

import argparse
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit

import cv2
import numpy as np
import pymupdf


LAYOUT_SCALE = 0.92
PRINT_SCALES = {"actual": 1.0, "fit": 0.95}
READ_DPI = (300, 240, 200, 360, 400)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def fit_rect(rect, bounds, scale):
    return pymupdf.Rect(rect.x0 * scale, rect.y0 * scale, rect.x1 * scale, rect.y1 * scale) + (
        bounds.width * (1 - scale) / 2, bounds.height * (1 - scale) / 2,
        bounds.width * (1 - scale) / 2, bounds.height * (1 - scale) / 2,
    )


def margin_mm(rect, bounds):
    return min(rect.x0, rect.y0, bounds.width - rect.x1, bounds.height - rect.y1) * 25.4 / 72


def qr_check(page, clip, scale, detector):
    # Scanner sampling varies independently of print size. Some module alignments are
    # easier to decode at another sampling resolution without changing physical scale.
    for dpi in READ_DPI:
        zoom = dpi / 72 * scale
        raster = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip, colorspace=pymupdf.csGRAY)
        pixels = np.frombuffer(raster.samples, dtype=np.uint8).reshape(raster.height, raster.width)
        value, corners, _ = detector.detectAndDecode(pixels)
        if value and corners is not None:
            break
    else:
        raise ValueError(f"undecodable QR on page {page.number + 1} at {scale:.0%}")
    coords = corners.reshape(4, 2)
    rect = pymupdf.Rect(
        (raster.x + coords[:, 0].min()) * 72 / dpi, (raster.y + coords[:, 1].min()) * 72 / dpi,
        (raster.x + coords[:, 0].max()) * 72 / dpi, (raster.y + coords[:, 1].max()) * 72 / dpi,
    )
    # The origin-aligned margin is conservative for the top and left. Check the centred placement too.
    bounds = page.rect
    dx, dy = bounds.width * (1 - scale) / 2, bounds.height * (1 - scale) / 2
    return value, min(margin_mm(rect, bounds), margin_mm(rect + (dx, dy, dx, dy), bounds))


def verify(document, package, page_codes):
    detector = cv2.QRCodeDetector()
    margins = {mode: float("inf") for mode in PRINT_SCALES}
    cover = document[0]
    covers = cover.search_for(package)
    if not covers:
        raise ValueError(f"{package}: missing cover code")
    for mode, scale in PRINT_SCALES.items():
        for code in covers:
            aligned = pymupdf.Rect(*(where * scale for where in code))
            margins[mode] = min(margins[mode], margin_mm(aligned, cover.rect), margin_mm(fit_rect(code, cover.rect, scale), cover.rect))
    for page, code in zip(list(document)[1:], page_codes, strict=True):
        width, height = page.rect.width, page.rect.height
        clips = (pymupdf.Rect(width - 120, 0, width, 97), pymupdf.Rect(0, height - 97, 120, height))
        text_codes = page.search_for(code)
        if not text_codes:
            raise ValueError(f"{package}: {code} missing from printed text")
        for mode, scale in PRINT_SCALES.items():
            for rect in text_codes:
                aligned = pymupdf.Rect(*(where * scale for where in rect))
                margins[mode] = min(margins[mode], margin_mm(aligned, page.rect), margin_mm(fit_rect(rect, page.rect, scale), page.rect))
            for clip in clips:
                seen, margin = qr_check(page, clip, scale, detector)
                if seen != code:
                    raise ValueError(f"{package}: unexpected QR on page {page.number + 1}")
                margins[mode] = min(margins[mode], margin)
    if min(margins.values()) < 12:
        raise ValueError(f"{package}: print code falls within 12 mm of the edge")
    return {mode: round(margin, 3) for mode, margin in margins.items()}


def refresh(contents, output, package, page_codes):
    with pymupdf.open(stream=contents, filetype="pdf") as source, pymupdf.open() as result:
        if len(source) != len(page_codes) + 1:
            raise ValueError(f"{package}: source page count differs from the published manifest")
        for source_page in source:
            bounds = source_page.rect
            page = result.new_page(width=bounds.width, height=bounds.height)
            page.show_pdf_page(fit_rect(bounds, bounds, LAYOUT_SCALE), source, source_page.number)
            for link in source_page.get_links():
                if link["kind"] != pymupdf.LINK_URI or urlsplit(link["uri"]).scheme not in {"http", "https"}:
                    raise ValueError(f"{package}: unexpected source link")
                page.insert_link({"kind": pymupdf.LINK_URI, "from": fit_rect(link["from"], bounds, LAYOUT_SCALE), "uri": link["uri"]})
        result.save(output, garbage=4, deflate=True, no_new_id=True)
    with pymupdf.open(output) as refreshed:
        return verify(refreshed, package, page_codes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="pinned public kits snapshot with print/ and write/ manifests")
    parser.add_argument("revision", help="Hugging Face source revision")
    parser.add_argument("out", type=Path, help="new private output directory")
    parser.add_argument("--pack", action="append", help="verify a subset while preparing the release")
    args = parser.parse_args()
    cv2.setNumThreads(1)
    manifests, records = {}, []
    args.out.mkdir(mode=0o700)
    for kind in ("print", "write"):
        original = (args.source / kind / "manifest.json").read_bytes()
        manifests[kind] = sha256(original)
        (args.out / kind).mkdir()
        for package in json.loads(original)["packages"]:
            ident = package["package_id"]
            if args.pack and ident not in args.pack:
                continue
            path = Path(kind) / f"{ident}.pdf"
            content = (args.source / path).read_bytes()
            if sha256(content) != package["sha256"]:
                raise ValueError(f"{ident}: input does not match the published manifest")
            output = args.out / path
            margins = refresh(content, output, ident, package["page_ids"])
            records.append({"package_id": ident, "pdf": path.as_posix(), "source_pdf_sha256": package["sha256"],
                            "sha256": sha256(output.read_bytes()), "bytes": output.stat().st_size,
                            "page_ids": package["page_ids"], "min_code_margin_mm": margins})
    if not records or (args.pack and {r["package_id"] for r in records} != set(args.pack)):
        raise ValueError("no matching published packs")
    manifest = {"schema": "heocr.legacy_print_refresh.v1", "source_dataset": "HeOCR/heocr-contribute-kits",
                "source_revision": args.revision, "source_manifests_sha256": manifests,
                "print_scales": PRINT_SCALES, "read_dpi": list(READ_DPI), "layout_scale": LAYOUT_SCALE, "packages": records}
    receipt = (json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()
    (args.out / "refresh-manifest.json").write_bytes(receipt)
    print(f"{len(records)} packages; {sum(len(r['page_ids']) + 1 for r in records)} pages; manifest SHA-256 {sha256(receipt)}")


if __name__ == "__main__":
    main()
