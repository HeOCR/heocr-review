# Public handwriting intake

This is the adult public HW cohort under amendments 10 and 10B. The signed-in
review app keeps its existing human reviewer rule. Only the separate public HW
cover queue uses the approved agent operators. Attaching or deploying the
public flow requires the maintainer's approval of
`src/shared/public-handwriting.he.json`. Keep the pinned assent and line bytes
unchanged. The two web pages show the CC0 irreversibility sentence beside the
pinned assent. The project-wide privacy page must be updated and versioned
with the maintainer's approval before launch. The same copy file includes the
proposed Hebrew privacy wording.

## Stage a private, screened packet batch

Have hw and eval produce the public prompt pool as JSON with `train` and `dev`
arrays. Use only cleared prompts, with no personal details. Obtain eval's pin
for the counts-only `heocr.public_hw_screen.v1` receipt with the exact
`pool_sha256` and zero `test_overlap`, `pdf_d_reservations`, `never_train` and
`dev_synthetic_train_overlap` counts. The renderer never reads any holdout
references. Use this same pinned pool for successive passes or an extended,
rescreened pool that preserves the earlier prefix of each split.

With Chrome, Python, `qrcode==8.2` and `pypdf`, render batches of up to 300 in
order using `nice -n 10 python3 scripts/public-handwriting/render.py --pool …
--screen … --screen-sha256 … --start 1 --count … --out …`. Load
`PUBLIC_HW_KEY` from the private credentials without printing it. Pass
`--local` to render inventoried fixture packets for a loopback Worker only.
Keep the private bundle until verified registration. Its PDFs contain upload
tokens. Inspect template layout, code and QR with a fixture. Never commit
packet bundles or credential-bearing URLs.

After provisioning, run `npx tsx scripts/public-handwriting/register.ts
--bundle … --screen-sha256 … --dry-run`. The dry run verifies local files.
One operator registers at a time, from the same private bundle, with
`--yes-production`. It stages and reads back the two files for each code
before registering the rows. If registration fails partway, keep the exact
bundle and read back D1 before retrying. Registration gives each code an
issue order after all earlier ones: the batch's TRAIN codes first, then its
DEV codes, each in code order. Earlier batches keep their order. The issuer
will pause at any missing order and normal issuance never skips an expired
code. To pull a code that has not been issued (for example a DEV packet that
a later screen finds overlapping), set `pulled_at` to the current time with
`UPDATE public_hw_codes SET pulled_at=… WHERE n=… AND issued_at IS NULL`,
read the row back, and delete its two staging objects. The issuer skips a
pulled code.

## Multi-sheet codes

A code may have 1 to 5 sheets of ten printed lines (`public_hw_codes.sheets`,
default 1): one code, one person. Each sheet page prints "k/N · HWnnnn" in its
left margin (numbers only, so the approved copy is unchanged). The upload page asks the server for the count
(`GET /api/write/sheets`) and shows one photo field per sheet. Sheet 1 keeps the
`sheet` slot and key; sheets 2–5 use `POST /api/write/upload/sheet/k`, slot
`sheetk` and key `public-hw/sheets/HWnnnn-k`. A code is received once the cover
and every sheet are in. The per-address daily cap is the sheet count plus
three (four for a one-sheet code, as before). Intake crops one sheet at a time
(`intake.py --sheet k`). The record lists lines in sheet order, ten per
sheet, and `sheet_clean_sha256`. A withdrawal or rejection deletes every sheet
and crop.

To give an issued code more sheets before anything is uploaded, reissue it.
The code, its split and its upload token stay the same, and it keeps its own
ten lines as sheet 1. Each further sheet takes the ten screened lines of a
donor: a registered code of the same split that was never issued. The donor is
pulled, its prompt hashes move to the reissued code and its staged files are
deleted, so no line goes to two codes:

    npx tsx scripts/public-handwriting/reissue.ts prepare --code HW0001 --donors HW0326,HW0327 --out DIR
    python3 scripts/public-handwriting/render.py --reissue-code HW0001 --reissue-token TOKEN \
      --reissue-lines DIR/lines.json --out DIR/render
    npx tsx scripts/public-handwriting/reissue.ts apply --bundle DIR --yes-production

Tell eval which codes were reissued and pulled (an amendment notice). A TRAIN
reissue does not wait on eval.

## Packs on the adult page

Migration 0071 gave 24 unissued one-sheet DEV codes to the adult page (`#adult`): 8 places, 3 sheets of 10 lines each. It
set `pulled_at` on them, so the code route never issues them. The lines are read from the staging bucket and checked
against `lines_sha`; if one is missing, the page shows its general sheets and logs an error.

- The first 8 adults who open the page after sign-in and consent get a place, in `adult_pack_writers`. Admins and anyone
  who already has an enrolment do not.
- A row there is permanent. Everything that account sends (this page, notebook and print pages, forms) gets
  `split='dev'` on its enrolment and goes to `CONTRIBUTOR_DEV_MEDIA`, not the TRAIN bucket. Never delete a row.
- A place with no photo from this page for 14 days, or whose writer withdrew, goes to the next adult, with the same lines.
- The page and its API never say how the photos are used. A pack photo is `kind='pack'` in `adult_uploads`; `prompt_ids`
  names its lines, for example `HW0011-03`.
- The notebook and print pages give a pack writer TRAIN sentences, so what they write there is DEV by writer and TRAIN by
  text, and cannot be used for either. While any of their three sheets is unsent, those pages say that the sheets come
  first, with a link.
- `/contribute` has no sign-in, so a photo sent there cannot be tied to a pack writer.

## Provision and release

Add two permanent private R2 bindings to the launch configuration
`PUBLIC_HW_COVERS` (`heocr-review-public-hw-covers`) and `PUBLIC_HW_STAGING`
(`heocr-review-public-hw-staging`). Disable public access and bucket locks
that prevent deletion. The cover-only bucket needs an independent five-day
object expiry rule on `public-hw/covers/` as a fallback. R2 expiry is
asynchronous. Configure `"triggers": { "crons": ["*/5 * * * *"] }` for the
Worker sweep, verify both the schedule and R2 policy, and monitor deletion
failures and old objects. The Worker stops serving covers after five days and
deletes them early to leave time for retries before the seven-day ceiling.
If cleanup is impaired, stop issuance and uploads, fix cleanup, and verify
absence before reopening. Leave both bindings and the schedule in place
while any covers or daily counters remain.

Record Shay's exact approved copy SHA-256 in the existing private Worker
secrets file as `PUBLIC_HW_APPROVED_COPY_SHA256`. Provision `PUBLIC_HW_KEY`
and three separate token verifiers `PUBLIC_HW_PRIMARY_SHA256`,
`PUBLIC_HW_AUDIT_SHA256` and `PUBLIC_HW_INTAKE_SHA256`. Tokens are
`heocr_hw3_<role>_` followed by the URL-safe encoding of 32 random bytes
without padding. Give each operator only their own role's token.
Set `PUBLIC_HW_ENABLED=1` and `PUBLIC_HW_ISSUING=1` in the Worker secrets
file at authorized launch. Leave issuance off until the screened first
batch is staged, the second agent is available, and eval/hw can register
the DEV exclusion layer on first DEV issuance. With issuance off, issued
codes can still download and submit. Deploy only with
`npx tsx scripts/deploy.ts production --yes-production`.
Shay announces and the lead gets the live URL after read-back.

Daily caps are exact per IP in UTC. Shared public connections share their
cap. The page requests one code per person and remembers an issued code in
the same browser until expiry. Anonymous users on different connections
and browsers can evade the one-person rule. This residual split risk must
accompany figures. The pair has two immutable slots. An attempt to replace
a slot in a complete, undecided pair holds that pair for operator follow-up.
The extra file is not retained. Issue and upload tokens go in headers or
the upload URL fragment to keep them out of the Worker URL.

## Operate and export

Use `/write/operator` or the corresponding
`/api/write/operator/{queue,HWnnnn/cover,HWnnnn/decision}` routes.
The primary agent and independent duplicate agent use separate runs and
credentials. Review directly from the queue without saving covers in chat,
screenshots, browser downloads, repositories or another service. If a cover
format cannot be viewed privately, reject it as unreadable or open a private
local decoder with no persistent copy. Compare the exact cover text and
handwritten line, including the code. Refer to the pinned file for wording.
Reject unclear, nonhandwritten, mismatched, unreadable, and recurring hands.
Only perceive recurrence from material currently authorized for review.
Do not keep prior covers or writer fingerprints. The second agent receives
neither the primary verdict nor reasons. A first decision on a sampled
cover is provisional until the duplicate is recorded. On a final decision
the API checks R2 deletion before marking the result available. A hold from
a disagreement, replacement or expired review never reaches export.
A rejected contributor may ask the owner or delegate for reconsideration.
The same agent cannot retry a rejected decision.

The intake credential sees only accepted sheets and their prompts.
Use `/api/write/operator/accepted` for the paginated code list and
`/api/write/operator/stats?from=YYYY-MM-DD` for the weekly counts to eval.
No images, signed upload codes or per-code records go to eval.
Use `scripts/public-handwriting/intake.py` with Pillow, NumPy, local
`heocr[crnn]`, the approved pinned ONNX reader, and `pillow-heif` for HEIC
input. Supply the four page corners after orientation, clockwise from the
upper left. For handwritten copies on plain paper, also supply the ordered
handwriting line boxes after cropping. The crop uses no cover or consent
data. Line matches are exact after NFC and whitespace normalization. A
mismatch drops the line. Fewer than half matching drops the entire sheet.
No model text is saved or corrected. The intake tool reads back the crop
and the Worker verifies that the uncropped copy is gone. Only bundles with
a finished manifest go to hw and data, grouped by the predetermined split.

Watch the intake-only `/api/write/operator/dev-exclusions` roster for first
DEV issuance. It lists issued DEV codes immediately and adds known raw
and crop digests once available. At first DEV issuance, coordinate with hw
and eval to start the public DEV hash layer. Update and pin it in `train_clean` before any TRAIN build using
this cohort. Verify no DEV prompt is present in synthetic TRAIN and no
cross-split prompt reuse. DEV figures are selection only, identify the cohort
as self-selected volunteers and disclose the one-code residual risk.
There is no TEST. Public release is deferred pending the owner decision and
privacy check required in amendment 10 §5.

For an owner-confirmed withdrawal, POST to
`/api/write/operator/HWnnnn/withdraw` using the intake credential. Verify
staging deletion, remove derived copies under the team's control, and
notify data of the code-only exclusion for the next TRAIN build. Public
copies already held elsewhere may remain.
