"""Render an eval-screened public handwriting pool with a single headless Chrome.

Write a private bundle with individual PDFs, given-line JSON and a manifest.
The required screening receipt is a separate artifact pinned by eval. This tool
does not access held-out data or run the screening. Use nice -n 10 for a batch.
"""
import argparse
import base64
import hashlib
import hmac
import html
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unicodedata

import qrcode
from pypdf import PdfReader


ROOT = Path(__file__).resolve().parents[2]
COPY = json.loads((ROOT / "src/shared/public-handwriting.he.json").read_text(encoding="utf-8"))
ASSENT_SHA = "95f22794d2af59e33d14bd888524087fb96fc564617a213b3e437ab7c793ec14"
LINE_SHA = "a841e7430b6c2aa14c8a99690a91df2e47c4ed469e5b1e95768c859943ff403b"
FONT = ROOT / "public/fonts/NotoSansHebrew-400.woff2"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
CSS = """
@page {size:A4 landscape;margin:0}
* {box-sizing:border-box}
@font-face {font-family:Hebrew;src:url(data:font/woff2;base64,FONT)}
body {margin:0;font:12pt/1.55 Hebrew,Arial,sans-serif;direction:rtl;color:#182a3a}
.page {width:297mm;height:209.5mm;padding:8mm 12mm;break-after:page}
.page:last-of-type {break-after:auto;position:relative}
header {display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1px solid #7890a2;padding-bottom:2mm}
h1 {font-size:18pt;font-weight:400;margin:0}
h2 {font-size:12pt;margin:5mm 0 1mm}
p {margin:2mm 0}
.consent {border:1px solid #7890a2;padding:3mm 4mm}
.box {height:48mm;border:1px solid #182a3a;margin-top:3mm}
.token {font:10pt monospace;display:block}
.row {height:14.6mm;border-bottom:.35mm solid #a0adba;white-space:nowrap}
.number {font:9pt Arial;color:#465869;display:inline-block;width:6mm}
.qr {width:29mm;height:29mm;display:block}
.instructions {font-size:10pt}
.sheet-intro {position:absolute;margin:0;top:40mm;right:12mm}
.rows {position:absolute;top:47mm;right:12mm;left:12mm}
"""
FIT = """<script>document.fonts.ready.then(() => {
const ok = [...document.querySelectorAll(".row,.page")].every(
  e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight);
document.body.dataset.fit = ok && document.fonts.check("12pt Hebrew") ? "yes" : "no";
});</script>"""


def sha(data):
    return hashlib.sha256(data).hexdigest()


def clean(text):
    return " ".join(unicodedata.normalize("NFC", text).split())


def bdi(value):
    return f'<bdi dir="ltr">{html.escape(value)}</bdi>'


def qr_svg(url):
    qr = qrcode.QRCode(border=4, error_correction=qrcode.constants.ERROR_CORRECT_M)
    qr.add_data(url)
    qr.make(fit=True)
    cells = qr.get_matrix()
    path = "".join(f"M{x} {y}h1v1h-1z" for y, row in enumerate(cells) for x, dark in enumerate(row) if dark)
    size = len(cells)
    return (f'<svg class="qr" viewBox="0 0 {size} {size}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges">'
            f'<rect width="{size}" height="{size}" fill="white"/><path d="{path}"/></svg>')


def packet(code, token, url, lines, font):
    t = {name: html.escape(value) for name, value in COPY.items()}
    line = html.escape(COPY["consentLine"]).replace("HWxxxx", bdi(code)).replace("CC0 1.0", bdi("CC0 1.0"))
    rows = "".join(f'<div class="row"><span class="number">{i}</span>{html.escape(text)}</div>'
                   for i, text in enumerate(lines, 1))
    return f'''<!doctype html><html lang="he"><meta charset="utf-8"><style>{CSS.replace("FONT", font)}</style><body>
<section class="page"><header><h1>{t["coverTitle"]}</h1><span>{t["writerCode"]} {bdi(code)}</span></header>
<p>{t["adult"]}</p><p>{t["noAccount"]}</p><h2>{t["consentTitle"]}</h2><div class="consent">{t["assent"]}</div>
<p>{t["withdrawal"]} {bdi(COPY["address"])}</p>
<h2>{t["consentPrompt"]}</h2><p>{line}</p><div class="box"></div></section>
<section class="page"><header><div><h1>{t["sheetTitle"]}</h1><div>{t["writerCode"]} {bdi(code)}</div>
<div class="instructions">{t["qrPrompt"]} <bdi dir="ltr" class="token">{html.escape(token)}</bdi></div></div>
{qr_svg(url)}</header><p class="instructions sheet-intro">{t["sheetPrompt"]}</p><div class="rows">{rows}</div></section>{FIT}</body></html>'''


def validate_input(pool_bytes, receipt_bytes, expected_sha):
    if sha(receipt_bytes) != expected_sha:
        raise ValueError("screen receipt SHA-256 does not match eval's pin")
    receipt = json.loads(receipt_bytes)
    if (receipt.get("schema") != "heocr.public_hw_screen.v1" or receipt.get("pool_sha256") != sha(pool_bytes)
            or any(receipt.get(check) != 0 for check in (
                "test_overlap", "pdf_d_reservations", "never_train", "dev_synthetic_train_overlap"))):
        raise ValueError("screen receipt does not clear the exact pool and all required checks")
    pool = json.loads(pool_bytes)
    if set(pool) != {"train", "dev"} or any(not isinstance(group, list) for group in pool.values()):
        raise ValueError("expected separate TRAIN and DEV prompt arrays")
    all_lines = set()
    for group in pool.values():
        for text in group:
            if (not isinstance(text, str) or text != clean(text) or not 1 <= len(text) <= 150
                    or not re.search(r"[\u05D0-\u05EA]", text)
                    or any(unicodedata.category(ch) in {"Cc", "Cf", "Cs"} for ch in text)
                    or text in all_lines):
                raise ValueError("invalid or repeated prompt")
            all_lines.add(text)
    return pool


def split_for(n):
    digest = sha(f"20261210:hw3-public:{n}".encode("utf-8"))
    return "train" if int(digest[:16], 16) * 5 < 4 * (1 << 64) else "dev"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pool", type=Path, required=True)
    parser.add_argument("--screen", type=Path, required=True)
    parser.add_argument("--screen-sha256", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--start", type=int, default=1)
    parser.add_argument("--count", type=int, required=True)
    parser.add_argument("--chrome", default=CHROME)
    parser.add_argument("--local", action="store_true", help="render QR for the local Worker and a fixture key")
    a = parser.parse_args()
    stop = a.start + a.count
    if not 1 <= a.start < stop <= 1_000_000 or a.count > 300:
        parser.error("render a batch of 1 to 300 consecutive codes")
    key = os.environ.get("PUBLIC_HW_KEY", "")
    if len(key) < 32:
        parser.error("PUBLIC_HW_KEY is required in the process environment")
    if sha(COPY["assent"].encode()) != ASSENT_SHA or sha(COPY["consentLine"].encode()) != LINE_SHA:
        parser.error("the consent text or line differs from amendment 10")
    pool = validate_input(a.pool.read_bytes(), a.screen.read_bytes(), a.screen_sha256)
    cursor = {split: 0 for split in pool}
    assignments = []
    for n in range(1, stop):
        split = split_for(n)
        if n >= a.start:
            lines = pool[split][cursor[split]:cursor[split] + 10]
            if len(lines) != 10:
                parser.error(f"too few screened prompts for {split}")
            assignments.append((n, split, lines))
        cursor[split] += 10
    a.out.mkdir(mode=0o700, parents=False, exist_ok=False)
    font = base64.b64encode(FONT.read_bytes()).decode()
    origin = "http://localhost:8787" if a.local else "https://review.heocr.org"
    manifest = []
    with tempfile.TemporaryDirectory(dir=a.out) as tmp:
        tmp_path = Path(tmp).resolve()
        page = tmp_path / "packet.html"
        chrome = [a.chrome, "--headless", "--disable-gpu", "--no-first-run",
                  f"--user-data-dir={tmp_path / 'chrome'}", "--virtual-time-budget=3000"]
        for n, split, lines in assignments:
            code = f"HW{n:04d}"
            sig = hmac.digest(key.encode(), f"heocr:hw3-public:upload:v1:{code}".encode(), "sha256")[:16]
            token = code + "." + base64.urlsafe_b64encode(sig).decode().rstrip("=")
            page.write_text(packet(code, token, f"{origin}/write/upload#{token}", lines, font), encoding="utf-8")
            pdf = (a.out / f"{code}.pdf").resolve()
            dom = subprocess.run(chrome + ["--window-size=1123,794", "--dump-dom", page.as_uri()],
                                 capture_output=True, check=True, timeout=60).stdout
            if b'data-fit="yes"' not in dom:
                raise ValueError(f"{code}: packet does not fit or Hebrew font did not load")
            subprocess.run(chrome + ["--no-pdf-header-footer", f"--print-to-pdf={pdf}", page.as_uri()],
                           capture_output=True, check=True, timeout=90)
            rendered = PdfReader(pdf)
            if len(rendered.pages) != 2 or any(code not in p.extract_text() for p in rendered.pages):
                raise ValueError(f"{code}: packet should have two pages with the assigned code")
            prompts = json.dumps(lines, ensure_ascii=False, separators=(",", ":")).encode()
            (a.out / f"{code}.json").write_bytes(prompts)
            pdf_sha, lines_sha = sha(pdf.read_bytes()), sha(prompts)
            manifest.append({"code": code, "split": split, "pdf_sha256": pdf_sha, "lines_sha256": lines_sha})
    (a.out / "manifest.json").write_text(json.dumps({"screen_sha256": a.screen_sha256, "local": a.local,
                                                    "sheets": manifest}, indent=2) + "\n", encoding="utf-8")
    print(f"{len(manifest)} packets rendered")


if __name__ == "__main__":
    main()
