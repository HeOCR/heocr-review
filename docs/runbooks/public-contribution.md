# Public contribution: photos and scans of HeOCR's print and handwriting packages

`https://review.heocr.org/contribute` (code `src/worker/contribute/`). Anyone aged 18 or over who printed one of HeOCR's
packages (help page on heocr.org: print-and-photograph `P-SS-NN`, print-and-handwrite `W-SS-NN`) uploads its photos or scans,
from a phone or a computer, all at once or over several visits. No sign-in, no D1 write, no schema change.

- **What the visitor sends:** JPEG, HEIC or PNG up to 20 MiB, or a PDF up to 30 MiB; one request per file. The help page
  links `/contribute?package=P-10-03` (only `package` and `lang` are read; any other parameter answers 404).
- **Contribution code:** 10 Crockford base32 characters, made on the visitor's device and kept in its local storage, shown on
  the page as `XXXXX-XXXXX`. It groups one visitor's files; it is no account and names no person. A visitor can type an
  earlier code to continue on another device.
- **Pages are matched by script at intake**, from the page codes printed on each page (ops' `PCT2-XXXXXX` / `PCH2-XXXXXX`,
  QR = the printed string). The upload never reads them. The package the visitor named is recorded as said.
- **Photos** are never decoded or re-encoded: location-bearing tags and opaque metadata are removed (PH1's sanitiser), and
  the make and model are kept without any bracketed suffix. **PDFs** are stored as sent and never opened or served by the
  Worker; a PDF that names scripts, actions or embedded files is refused. Intake strips a PDF's metadata.
- **Storage:** the private bucket `heocr-review-train-captures` (binding `TRAIN_CAPTURE_MEDIA`), under
  `contrib/<event>/<UTC day>/<code>/<sanitized sha256>.<ext>`. The same file from the same code on the same day is stored
  once. Both `P-` and `W-` packages use the same CC0 consent and go to training (Shay's decision, relayed by the lead).
  The sealed bucket remains available to the operator for manual moves. Moved files still count toward the upload limits.
- **Limits:** 30 uploads a minute per client address (Cloudflare's rate-limiting binding `CONTRIB_LIMITER`, plus the
  Worker's own per-isolate counts: 30 a minute, 120 an hour); `per_code_daily` files per code and `daily_cap` files in all
  per UTC day, counted from the bucket.

## Settings (private Worker secrets in `~/.config/heocr/heocr-review.secrets.json`, mode 0600; never printed or committed)

- `CONTRIB_CONFIG`, raw JSON on one line:
  `{"event":"contrib-2026-12","daily_cap":3000,"per_code_daily":400,"consent":{"version":"<id>","text":{"he":"...","en":"..."}},"adult":{"he":"...","en":"..."}}`
  - `event` must start with `contrib-`. The consent is PH2's approved CC0 wording, word for word; the adult line is the
    maintainer-approved one. Each upload records the language and the SHA-256 of both texts as shown.
- `CONTRIB_PREVIEW_SHA256`: SHA-256 of a preview key (`secrets.token_urlsafe(24)`, kept in
  `~/.config/heocr/heocr-review-contrib-preview-key`, mode 0600). With it, `/contribute?key=<key>` works while the event is
  closed to everyone else; the page passes the key to its uploads.
- `CONTRIB_OPERATOR_SHA256`: SHA-256 of the intake bearer `heocr_contrib_v1_` + 43 base64url characters
  (`"heocr_contrib_v1_"+secrets.token_urlsafe(32)`), kept in `~/.config/heocr/heocr-review-contrib-operator.token`.
- `CONTRIB_ENABLED=1`: opens the page to everyone. Only on the lead's word, as a secret update (no deploy).

## Stage, check, open

1. With the lead's go, deploy reviewed main by the production runbook (`volunteer-launch.md`: private export first, record
   the live version id for rollback, recount after), with the three settings above and without `CONTRIB_ENABLED`.
2. Check, read-only: `GET /contribute` answers 404; `/contribute?key=<preview key>` shows the page.
3. Preview test on a phone: one real photo of a printed sample page through the preview link; it appears in the operator
   export; then delete that object (and only it) by its key.
4. Open: `npx wrangler secret put CONTRIB_ENABLED` with the value `1`, and add the same key to the secrets file so a later
   deploy keeps it. `GET /contribute` now answers 200.

Rollback: `npx wrangler secret delete CONTRIB_ENABLED` (and remove it from the secrets file): the page and uploads go back to
the preview key only. Stored files stay.

## Intake export

`GET /api/contribute/operator/export?day=YYYY-MM-DD` with `Authorization: Bearer <operator token>` returns
`heocr.contribute_intake.v1`: per file the key, code, package as named, original filename, both hashes, bytes, MIME type,
make and model, removed tag names, time, consent version/language/digest, the adult line's digest, whether metadata was
stripped (false for PDF), and a download path (`/api/contribute/operator/file?key=...`). Ops downloads, checks the
sanitized hash, reads the page codes, strips PDF metadata and routes pages to training. Never forward the bearer; never
publish captures before intake.

**Writer unknown.** Nobody signs in on `/contribute`, so every row of the export, every stored file and every matched
capture says `writer: "unknown"` (the export says it for files stored before this mark too). The upload code groups files
from one device; it does not identify a writer. The adult page's packs (#229) make 8 people DEV writers, and one of them
may also send handwriting here. For handwriting, filled forms included, `received_at` decides (heocr-lead, 2026-12-22):

- Before #229 went live: it cannot come from one of the 8, so it may go to TRAIN as usual, after the normal check against
  known writers.
- From then on: hold it. Do not use it in TRAIN or DEV, and do not reject or delete it. heocr-lead decides once the 8
  places are filled.

#229 went live on 2026-12-22 at 17:35:34 UTC (19:35:34 in Israel). Compare `received_at` with that moment.

**The sealed bucket's list.** `GET /api/contribute/operator/export?day=YYYY-MM-DD&bucket=sealed` with the same bearer returns
the same rows for the sealed bucket, without file name, make, model, removed tags or download path (and with `moved_from`,
`moved_at`, `moved_reason` for a moved file). No route downloads a sealed file. Both exports report the general consent policy.

**Manual move.** `POST /api/contribute/operator/move?key=<key>` with the same bearer moves one selected object to
`heocr-sealed-handwriting` (`SEALED_HANDWRITING_MEDIA`). A `W-` package is a training upload and does not trigger a move.
The route keeps the same key, bytes and metadata, plus `movedFrom`, `movedAt` and `movedReason`. The copy's size and hash are checked before the
training object is deleted; repeating a finished move answers `already: true`.

## Shakedia forms and synthetic or openly licensed tables

`FB-SS-NN` asks the volunteer to fill a blank Shakedia form from the attached values sheet. `FF-SS-NN` is prefilled with printed Gen3 handwriting. `T-SS-NN` is a table pack. `SS` counts capture pages. Keep the original print and handwriting IDs and their intake format.

### Admit and stage a pack

1. Get the exact public PDF, original source licence, per-page reference files, and print proof from the producer. Use own synthetic, CC0 or public-domain TRAIN sources. TT1, DEV, test and private sources are ineligible. Verify each printed page, including values and instruction sheets, has a unique readable code at least 12 mm inside the edges at both 100% and fit-to-page.
2. Record `manifest.json` with `schema: "heocr.print_pack_manifest.v1"`, `package_id`, `split: "train"`, `origin` (`own_synthetic`, `cc0` or `public_domain`), `source`, `pdf_sha256`, and `print_proof.actual` and `print_proof.fit` (each with `min_code_margin_mm` and `decoded_pages`). List the physical `pages` in PDF order with `pdf_page`, the literal printed `code`, and `role` (`capture`, `values` or `instructions`). Bind every capture to `reference_sha256`. Store those exact JSON files as `refs/<sha256>.json`. Include the values sheet in each `FB` PDF. Volunteers capture the completed worksheet pages; the printed values are their references.
3. Obtain eval's exact admission through the lead. Its `admission.json` uses `schema: "heocr.print_pack_admission.v1"`, `package_id`, `manifest_sha256`, `split: "train"` and the same `origin`. Keep it beside `manifest.json` and `pack.pdf`. Run `npx tsx scripts/stage-contribution-pack.ts --bundle <private-dir> --download <exact-public-pdf-url> --out <new-private-dir>`, adding `--registry <current-registry-file>` when extending the active registry. The command checks the manifest, approval, PDF and reference digests and emits a content-addressed registry and a catalogue entry. Keep each package ID bound to its original manifest. Give revised content a new package ID so previously printed packs stay routable.
4. After the lead approves publication, verify the published URL serves the exact PDF bytes. Stage the emitted `contributor-v1/` keys in private TRAIN storage, read them back, and set `CONTRIB_PACKS_SHA256` to the registry SHA-256 through `scripts/deploy.ts` on the production go. Verify the exact preview or public path `/contribute?package=<id>&manifest=<manifest-sha256>&lang=en`. The Worker serves and accepts a new package only while its registry and exact TRAIN admission verify. Add the emitted entry to the site's `help/packages.json` after the intake route is ready.

For the admitted FORMS-INV producer bundle, run `python3 scripts/prepare-forms-print-packs.py <source-dir> <producer-manifest-sha256> <merged-eval-admission-commit> <new-output-dir>` on macOS with PyMuPDF and Swift. The command verifies the source file pins, capture and guide order, paired references, printed clearance and Code 128 decoding at both print scales. It uses the exact facing PDFs for FB and exact Gen3 PDFs for FF, with no changes to their bytes. Its derived receipts carry the producer SHA-256 and the merged eval record commit. Treat the operator's producer SHA-256 and record commit as inputs from eval's verified admission. Copy the accompanying font notices with the public catalogue.

For Worker-hosted PDFs, use `https://review.heocr.org/contribute/packs/<id>.pdf?manifest=<manifest-sha256>` as the staging download URL. The admission and registry also bind the PDF SHA-256. Stage the emitted PDFs and receipts before enabling the registry. Read back `/contribute/packs.json` and each PDF after both open contribution and print intake are enabled. The site chooser reveals the new choices only when Review announces matching package, manifest, admission and PDF pins.

### Route the captures

New objects use `contrib/<event>/<day>/<visitor code>/<TRAIN record>/<package>/<manifest SHA-256>/<capture SHA-256>.<ext>`. The three records are `forms-inv-fill`, `forms-inv-prefilled` and `public-tables`. Private exports carry `train_record`, `pack_manifest_sha256` and `pack_admission_sha256` alongside the ordinary consent and file hashes. The route reflects the visitor's registered package selection; the actual captured page still needs a matching printed code.

Verify the sanitized capture hash after readback. Decode each printed page code and record `key`, `file_page` (one-based) and `code` in a private JSON array. Run `npx tsx scripts/match-contribution-pack.ts --manifest <manifest.json> --admission <admission.json> --intake <train-export.json> --page-codes <reads.json> --out <new-record.json>`. Match only verified physical page reads. The command checks the exact TRAIN receipt and page reference, counts values sheets and instructions separately, and aborts on unrecognized codes or mismatched receipts. Screen captures for incidental personal information and confirm they match the assigned source or supplied values before TRAIN CLEAN. Send retakes for wrong or omitted fill values rather than transcribing new labels. Hold unmatched or mixed captures in quarantine.

### Refresh the legacy print layout

`scripts/prepare-legacy-print-packs.py` takes a pinned public `HeOCR/heocr-contribute-kits` snapshot with its `print/manifest.json` and `write/manifest.json` and the matching PDFs. With PyMuPDF, NumPy and OpenCV installed, run `python3 scripts/prepare-legacy-print-packs.py <snapshot> <revision> <new-output-dir>`. It checks the released input hashes, fits each original page inside the A4 margins and keeps the existing codes, URL links, printed credits and per-page source licences. It checks QR decoding and physical code clearance for 100% and 95% fit-to-page and emits the exact input and output hashes and margin proof. `--pack` limits a rehearsal to named IDs. Keep the complete refresh private until eval admits its exact manifest and the lead approves publication. After verification of the published bytes, update the existing P/W catalogue URLs and byte counts in place. Preserve their IDs, page codes and intake keys.
