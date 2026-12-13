"""Crop an accepted sheet and export only lines the pinned local reader matches.

The intake credential cannot read covers. Only page geometry is supplied by
the operator. Ground truth is always the preassigned prompt. Reader output
is compared in memory and is never written. Run after consent acceptance.
"""
import argparse
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import unicodedata
from urllib.request import Request, urlopen

from PIL import Image, ImageOps


SIZE = 2376, 1680  # A4 landscape at 8 pixels/mm; match render.py's printed rule positions.
LIMIT = 15 * 1024 * 1024


def norm(value):
    return " ".join(unicodedata.normalize("NFC", value).split())


def page_crop(image, points):
    if len(points) != 4 or any(len(p) != 2 or not all(0 <= v <= 1 for v in p) for p in points):
        raise ValueError("provide four normalized corners in top-left, top-right, bottom-right, bottom-left order")
    import numpy as np
    vertices = np.asarray(points)
    edges = np.roll(vertices, -1, axis=0) - vertices
    cross = edges[:, 0] * np.roll(edges[:, 1], -1) - edges[:, 1] * np.roll(edges[:, 0], -1)
    if min(cross) <= 0.02:
        raise ValueError("corners must define a clockwise convex page")
    # Pillow requires the inverse map, from the rectified page to the photo.
    dx, dy = SIZE[0] - 1, SIZE[1] - 1
    rows, values = [], []
    for (x, y), (u, v) in zip([(0, 0), (dx, 0), (dx, dy), (0, dy)], points, strict=True):
        u, v = u * (image.width - 1), v * (image.height - 1)
        rows.extend(((x, y, 1, 0, 0, 0, -x*u, -y*u), (0, 0, 0, x, y, 1, -x*v, -y*v)))
        values.extend((u, v))
    transform = np.linalg.solve(np.asarray(rows), np.asarray(values)).tolist()
    return image.transform(SIZE, Image.Transform.PERSPECTIVE, transform, resample=Image.Resampling.BICUBIC)


def crop_lines(page, number, bands=None):
    if bands is None:
        bands = [(96, round(8 * (47 + i * 14.6 + 6.0)), 2280, round(8 * (47 + i * 14.6 + 14.3)))
                 for i in range(number)]
    if len(bands) != number:
        raise ValueError("provide one bounding box per prompt")
    regions = []
    last = 0
    for left, top, right, bottom in bands:
        if not (0 <= left < right <= page.width and last <= top < bottom <= page.height):
            raise ValueError("line geometry must be inside the cropped page and ordered top to bottom")
        regions.append(page.crop((left, top, right, bottom)))
        last = bottom
    return regions


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--code", required=True)
    parser.add_argument("--corners", required=True, help="JSON array of normalized points after EXIF rotation")
    parser.add_argument("--bands", help="JSON pixel boxes in the rectified page, for handwritten copies on plain paper")
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--model-sha256", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--local", action="store_true")
    parser.add_argument("--sheet", type=int, default=1, help="sheet 1-5 of a multi-sheet code (each is cropped on its own)")
    a = parser.parse_args()
    if not 1 <= a.sheet <= 5:
        parser.error("--sheet is 1 to 5")
    if not re.fullmatch(r"HW\d{4,6}", a.code) or not re.fullmatch(r"[0-9a-f]{64}", a.model_sha256):
        parser.error("invalid code or model SHA-256")
    if a.out.exists():
        parser.error("output already exists")
    token = os.environ.get("PUBLIC_HW_INTAKE_TOKEN", "")
    if not re.fullmatch(r"heocr_hw3_intake_[A-Za-z0-9_-]{43}", token):
        parser.error("PUBLIC_HW_INTAKE_TOKEN is required in the process environment")
    origin = "http://localhost:8787" if a.local else "https://review.heocr.org"
    endpoint = f"{origin}/api/write/operator/{a.code}"
    headers = {"authorization": "Bearer " + token, "User-Agent": "research-crawler/1.0"}

    def request(path, data=None, method=None):
        extra = {"content-type": "application/octet-stream"} if data is not None else {}
        req = Request(f"{endpoint}/{path}", headers={**headers, **extra}, data=data, method=method)
        with urlopen(req, timeout=60) as res:
            body = res.read(LIMIT + 1)
            if len(body) > LIMIT:
                raise ValueError("oversized intake response")
            return body, res.headers.get_content_type()

    record = json.loads(request("record")[0])
    sheets = record.get("sheets", 1)
    if a.sheet > sheets:
        parser.error(f"{a.code} has {sheets} sheet(s)")
    # Sheet k holds lines 10(k-1)+1 .. 10k of the code; sheet 1 keeps the original routes.
    suffix = "" if a.sheet == 1 else f"/{a.sheet}"
    given = record["lines"][10 * (a.sheet - 1):10 * a.sheet]
    original, kind = request("sheet" + suffix)
    if kind == "image/heic":
        from pillow_heif import register_heif_opener
        register_heif_opener()
    with Image.open(BytesIO(original)) as opened:
        if opened.width * opened.height > 50_000_000:
            raise ValueError("image dimensions exceed intake limit")
        page = page_crop(ImageOps.exif_transpose(opened).convert("RGB"), json.loads(a.corners))
    crops = crop_lines(page, len(given), json.loads(a.bands) if a.bands else None)
    import onnxruntime
    from heocr.ocr.crnn import CrnnReader
    onnxruntime.disable_telemetry_events()
    reader = CrnnReader(a.model, a.model_sha256)
    guesses = reader.recognize_many(crops)
    keep = [i for i, (guess, line) in enumerate(zip(guesses, given, strict=True))
            if guess and norm(guess) == norm(line)]
    if len(keep) < (len(crops) + 1) // 2:
        if sheets == 1:
            request("discard", method="POST")
            print(f"{a.code}: dropped ({len(keep)}/{len(crops)} matched)")
        else:
            # One weak sheet does not drop the person's other sheets; discard the code by hand if all are weak.
            print(f"{a.code} sheet {a.sheet}: skipped ({len(keep)}/{len(crops)} matched)")
        return

    png = BytesIO()
    # Reconstruct from pixels so Pillow does not propagate source EXIF/ICC or text chunks.
    Image.frombytes("RGB", page.size, page.tobytes()).save(png, format="PNG", optimize=False)
    cropped = png.getvalue()
    a.out.mkdir(mode=0o700, parents=False, exist_ok=False)
    # Save the approved derivative and its recipe before asking the server to remove the only raw copy.
    (a.out / "page.png").write_bytes(cropped)
    lines = []
    for i in keep:
        path = f"line-{i+1:02d}.png"
        crop = crops[i]
        Image.frombytes("RGB", crop.size, crop.tobytes()).save(a.out / path)
        lines.append({"line": i + 1, "image": path, "text": given[i]})
    result = json.loads(request("clean" + suffix, cropped, "PUT")[0])
    retained, _ = request("clean" + suffix)
    if hashlib.sha256(retained).hexdigest() != result["sha256"]:
        raise ValueError("clean sheet failed read-back")
    # The manifest is written last. An incomplete local export is never a dataset input.
    record.pop("lines")
    record.update(sheet=a.sheet, clean_sha256=result["sha256"], recognizer_sha256=a.model_sha256, lines=lines)
    (a.out / "manifest.json").write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{a.code} sheet {a.sheet}: kept {len(lines)}/{len(crops)} matching lines")


if __name__ == "__main__":
    main()
