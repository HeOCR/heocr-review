# Public contribution: photos and scans of HeOCR's printed packages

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
  once. Training only: nothing here is a test set.
- **Handwriting packages (`W-…`) are a closed held-out set (HW-1 TEST):** every upload naming a `W-` package goes to the
  private bucket `heocr-sealed-handwriting` (binding `SEALED_HANDWRITING_MEDIA`) under the same key layout, never to
  training. Without that binding such an upload is refused (503), not redirected. The Worker never reads or serves a file
  in the sealed bucket; the operator export lists it by metadata only (`&bucket=sealed`, below). The per-code and daily limits count both buckets.
- **Limits:** 30 uploads a minute per client address (Cloudflare's rate-limiting binding `CONTRIB_LIMITER`, plus the
  Worker's own per-isolate counts: 30 a minute, 120 an hour); `per_code_daily` files per code and `daily_cap` files in all
  per UTC day, counted from the bucket.

## Settings (private Worker secrets in `~/.config/heocr/heocr-review.secrets.json`, mode 0600; never printed or committed)

- `CONTRIB_CONFIG`, raw JSON on one line:
  `{"event":"contrib-2026-12","daily_cap":3000,"per_code_daily":400,"consent":{"version":"<id>","text":{"he":"...","en":"..."}},"adult":{"he":"...","en":"..."}}`
  - Optional `"handwriting":{"consent":{"version":"<id>","text":{"he":"...","en":"..."}},"thanks":{"he":"...","en":"..."}}`:
    the owner-approved consent and thank-you for handwriting packages, shown only on `/contribute?package=W-…`. Its
    version must differ from the general one; a W- upload must confirm it, and records its version and the SHA-256 of
    the text shown. Without this section a W- page answers 404 and W- uploads are refused (503). A malformed section
    closes the whole event.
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

**The sealed bucket's list.** `GET /api/contribute/operator/export?day=YYYY-MM-DD&bucket=sealed` with the same bearer returns
the same rows for the sealed bucket, without file name, make, model, removed tags or download path (and with `moved_from`,
`moved_at`, `moved_reason` for a moved file). No route downloads a sealed file. The export also names the handwriting consent's
version and digests.

**Misfiled handwriting.** When ops' QR script finds a handwriting page in the training bucket (a visitor named no package or
a print one), `POST /api/contribute/operator/move?key=<key>` with the same bearer moves that one object to the sealed bucket:
same key, bytes and metadata, plus `movedFrom`, `movedAt` and `movedReason`. The copy's size and hash are checked before the
training object is deleted; repeating a finished move answers `already: true`.
