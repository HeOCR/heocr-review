# PH2-TEST phone upload

The upload form is `https://review.heocr.org/ph2` (code `src/worker/ph2/index.ts`, merged in #132; this runbook and the
`participants` setting came with the PH2-TEST event). It is PH1's form on a separate event: original JPEG, still HEIC and PNG
files, one request per photo, 20 MiB per photo, at most `cap` receipts for the event. Participants enter the event code, pick
their own code, confirm the wording shown and select all photos at once; the page reports "N photos uploaded". No Google
account, no D1 write, no schema change.

**Two photographers per page** need nothing special: a duplicate is a byte-identical photo from the same participant (it
returns the earlier receipt); two participants uploading the same bytes get two receipts. The picture is never decoded or
re-encoded: the Worker removes location-bearing tags and opaque metadata (XMP, IPTC, maker notes, JPEG trailers) and keeps the
coded image data, Make, Model, times and orientation. The original SHA-256 and the sanitized one are recorded per file.

## Settings (private Worker secrets, mode 0600; never in a repository, a URL or a log)

- `PH2_CONFIG`, raw JSON on one line:
  `{"event":"ph2-test-2026-12","opens_at":"<ISO with offset>","closes_at":"<ISO with offset>","cap":400,"participants":["P12","P13","P14","P15","P16","P17"],"consent":{"version":"ph2-test-2026-12-02-1","text":{"he":"...","en":"..."}}}`
  - `event` must start with `ph2-`; `cap` is 1 to 400 (about 350 photos are expected: two per page); `participants` is optional
    (default P01 to P20) and lists the only codes the page offers and the API accepts.
  - The value must reach the Worker as raw JSON (see the PH1 runbook's note on `.dev.vars` and quoting); a 404 on `/ph2` with
    the flag set means check this first.
- `PH2_EVENT_CODE_SHA256`: SHA-256 of the event code as typed (at least 128 random bits, e.g. 22 base64url characters from
  `python3 -c "import secrets;print(secrets.token_urlsafe(24))"`). Share the code only with the six photographers (it is
  written by hand on their instruction sheet).
- `PH2_OPERATOR_SHA256`: SHA-256 of a distinct read-only bearer `heocr_ph2_v1_` + 43 base64url characters
  (`"heocr_ph2_v1_"+secrets.token_urlsafe(32)`). Supply it only to the intake custodian.
- `PH2_CAPTURE_ENABLED=1`, only after explicit approval and after the prints are handed out.
- The bucket is the existing private restricted R2 binding `RESTRICTED_REFERENCE_MEDIA` (public access and custom domains
  disabled); the objects are under `ph2/quarantine/<event>/photos/NNN`.

## Consent wording (to be approved by eval and lead before it is set; PH1's CC0 copy plus what is kept)

- English: By uploading, you release these photos under CC0. We keep your code, the upload time, the file name and the phone
  model, not your name; location data is deleted. Please don't photograph people, other documents or personal items.
- Hebrew: בהעלאת התמונות אתם משחררים אותן לשימוש חופשי לפי CC0. נשמור את הקוד שלכם, זמן ההעלאה, שם הקובץ ודגם הטלפון, לא את שמכם; נתוני מיקום נמחקים. נא לא לצלם אנשים, מסמכים אחרים או חפצים אישיים.

Each upload records the language and the SHA-256 of the exact wording shown; the operator export lists both policy digests.

## Stage, check, launch

1. Deploy reviewed main with the production runbook (`volunteer-launch.md` steps 0 to the end: record the live version id for
   rollback first), leaving `PH2_CAPTURE_ENABLED` unset.
2. With nothing set for PH2 the three routes must answer 404: signed-out `GET /ph2`, `POST /api/ph2/upload` and an
   uncredentialed `GET /api/ph2/operator/export`. Do not make production test uploads.
3. Set the four settings above. `GET /ph2` still 404s until `PH2_CAPTURE_ENABLED=1` and the window is open.
4. Launch: set `PH2_CAPTURE_ENABLED=1` (a secret update, no deploy). Check with the participants' first upload only.
5. Close: unset the flag or let `closes_at` pass. The operator export keeps working after.

Rollback: unset `PH2_CAPTURE_ENABLED` (the page and uploads return 404 at once); the stored photos stay.

## Custodian export

`GET /api/ph2/operator/export` with the bearer returns `heocr.ph2_phone_intake.v1` (count, consents, original filenames, both
hashes, removed tag names, Make and Model, each transfer declaration, a download path per photo). The ops fetch tool
`records/ph2-upload-fetch-20261202/ph2_fetch.py` in heocr-ops downloads every photo, verifies it against `sanitized_sha256` and
saves it to `~/temp/heocr/ph2-test/incoming/<code>/phone/` with the `arrivals.jsonl` lines the PH2 intake reads. Never forward the
bearer; never publish captures. Keep the code-to-person key with the organiser, separate from these files.
