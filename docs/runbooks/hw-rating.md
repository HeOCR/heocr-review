# Handwriting rating

A private rating app for generated handwriting at `https://review.heocr.org/app/#hw`. Raters judge glyph and
line images in rounds. A round mixes two trial kinds:

- **pair**: which of two samples looks more like real handwriting, or about the same (a tie);
- **score**: how real a single sample looks, from 1 (clearly generated) to 5 (cannot tell it from real).

Every trial can be skipped (`S`) or skipped and marked broken (`X`, a bad crop or the wrong letter), on any keyboard layout. `Backspace`
undoes the last answer, also after the last trial. On a phone, every action is a button.

| Trial | Keys |
| --- | --- |
| glyph pair (side by side) | `←` / `1` left, `→` / `2` right, `↑` / `=` / `0` about the same |
| line pair (stacked) | `↑` / `1` upper, `↓` / `2` lower, `=` / `0` about the same |
| score | `1`–`5` |

The answer times start at the first frame after the images decode. Pair sides are swapped per rater and trial by a
stable hash, so a rater never learns which side is item A. The export reports logical items, plus which one was
shown first.

## Who can rate

The app is hidden (404 on every route) unless `HW_RATING_ENABLED` is `"1"`. Admins (`ADMIN_REVIEWER_IDS`) can always
rate. Everyone else needs an invite link:

1. An admin opens `#hw` and clicks **Create invite link**. The link admits up to 30 different raters (`max_uses`, 1–100 through
   the API), for 7 days. Only its SHA-256 is stored, with one claim row per rater (`hw_rating_invite_claims`).
2. The admin sends the link privately to the raters. Each signs in with their own Google account.
3. The rater signs in with Google, accepts the terms, and opens the link. The app adds the rater's pseudonym
   (`rv_…`) to `hw_raters`.

No email is stored. Under **Raters**, an admin sees each rater's pseudonym, join date, and answer count. **Remove**
stops a rater, and their answers stay in the export. A removed rater cannot rejoin with a link they already used. A signed-in user without access gets `{"rater":false}` and no
rounds.

A round's own link is `https://review.heocr.org/app/#hw/s/<session_id>`. A link from the root
(`https://review.heocr.org/#hw/s/<session_id>`) forwards to it, and the target survives the Google sign-in.

With `RATERS_HW_ONLY=1` (wrangler.jsonc, on since 2026-12-09) everyone but the admins gets only the handwriting rating:
the other review batches are hidden and their API answers 404. Set it to `"0"` and deploy to give them back.

## Batches

Admins rate whole rounds and see the list of rounds. An invited rater never sees the rounds: `#hw` takes them straight to
their current batch of 40 consecutive trials (`HW_BATCH_SIZE`). When they finish it, **Next batch** opens another.

A new batch is the one the fewest raters have had, across all open rounds, so every trial gets one rating from an
invited rater before any gets a second. Ties go to the newest round, then the earliest batch. A rater never gets the
same batch twice. A batch in a closed round does not block the next one.

A batch goes back to the pool 24 hours after it was handed out (`HW_BATCH_STALE_MS`) unless it is finished, or at
least half answered with an answer in the last 24 hours. The next rater may then get it. Its answers stay, and its
first rater can still finish it. With a 200-trial round, five raters cover it
once; admins' ratings come on top.

## Round bundle

The round lives in a directory holding `manifest.json` and an `images/` folder:

```json
{
  "schema": "hw_rating_manifest.v1",
  "session_id": "hw-r04-glyphs",
  "title": "Round 4: glyphs",
  "items": [
    {"item_id": "real-17", "unit": "glyph", "path": "images/real-17.png", "sha256": "<sha256>", "meta": {"source": "real"}},
    {"item_id": "gen-17", "unit": "glyph", "path": "images/gen-17.png", "sha256": "<sha256>", "meta": {"arm": "v3"}},
    {"item_id": "line-2", "unit": "line", "path": "images/line-2.webp", "sha256": "<sha256>"}
  ],
  "trials": [
    {"trial_id": "p-17", "kind": "pair", "item_a": "real-17", "item_b": "gen-17", "prompt": "א"},
    {"trial_id": "s-2", "kind": "score", "item_a": "line-2", "prompt": "הפגישה נדחתה"}
  ]
}
```

The rules:

- `unit` is `glyph` or `line`.
- Images are PNG, JPEG, or WebP, at most 2 MB each, with no repeated bytes.
- A pair compares two items of the same unit.
- Every item is in a trial.
- The limits are 5000 items and 5000 trials.
- Trials are shown in manifest order, so shuffle and interleave them before import.
- `prompt` is optional text shown above the images (the intended letter or line).
- `meta` is free JSON, never shown to raters and returned in the export. Put arms, real/generated, and seeds here.
- Never include personal data or real people's handwriting that is not cleared for this use.

## Import

Test on a local Worker first (`npm run dev` with `.dev.vars`). There is no preview environment.

```bash
npx tsx scripts/import-hw-rating.ts --bundle <dir> --manifest-sha256 <sha256 of manifest.json> --dry-run
npx tsx scripts/import-hw-rating.ts --bundle <dir> --manifest-sha256 <sha256> --target local --open
npx tsx scripts/import-hw-rating.ts --bundle <dir> --manifest-sha256 <sha256> --target production --yes-production --open
```

The import checks every image's hash and type and refuses an existing round id. In production it also checks the D1
daily write budget, which is about two writes per item and per trial. It puts each image in the private
`heocr-review-protected` bucket at `hw-rating/<session_id>/<sha256>.<ext>`, which the Worker serves only to raters.
It then writes the round and reads the counts back.

Without `--open`, the round is staged and invisible. An admin can open or close a round on the `#hw` page.

## Export

Exports go only through the script. The app has no download button or export route.

```bash
npx tsx scripts/export-hw-rating.ts --session <id> --out <file> --target production --yes-production
```

The file is `hw_ratings_export.v1`, mode 0600. Keep it private, in the consumer's workspace:

```json
{
  "schema": "hw_ratings_export.v1",
  "session_id": "hw-r04-glyphs", "title": "…", "manifest_sha256": "…", "exported_at": "…", "trials": 2,
  "raters": ["rv_…"],
  "batch_size": 40,
  "batches": [{"rater": "rv_…", "batch": 1, "first_position": 1, "last_position": 40, "assigned_at": "…", "answered": 40}],
  "items": [{"item_id": "gen-17", "unit": "glyph", "sha256": "…", "meta": {"arm": "v3"}}],
  "answers": [{
    "trial_id": "p-17", "position": 1, "kind": "pair", "unit": "glyph", "item_a": "real-17", "item_b": "gen-17",
    "prompt": "א", "rater": "rv_…", "rater_role": "rater", "batch": 1, "outcome": "b", "winner_item_id": "gen-17", "score": null,
    "skipped": false, "flagged": false, "flag_reason": null, "shown_first": "gen-17", "latency_ms": 1840, "answered_at": "…"
  }]
}
```

- `outcome` is `a`, `b`, or `tie` for pairs, and `null` for scores and skips.
- `rater_role` is `admin` (rated the whole round, `batch` null) or `rater` (`batch` is the 1-based batch number).
- `batch_size` and `batches` list every batch handed out: rater, number, first and last position, when it was
  assigned, and how many of its trials were answered.
- `score` is 1–5 for score trials.
- `flagged` marks a broken sample. Drop or inspect it rather than counting it as a rating.
- `flag_reason` says why, from one tap after the flag (keys 1–5 in the app): `broken_letter`, `blob` (a blob or too-thick stroke), `stray_marks`, `digits` or `other`. It is null for answers that are not flags and for flags given before 2026-12-09, when reasons came in (migration 0036).

## Storage

- D1 tables (migrations 0033–0036): `hw_raters`, `hw_rating_invites`, `hw_rating_invite_claims`, `hw_rating_sessions`,
  `hw_rating_items`, `hw_rating_trials`, `hw_rating_answers`, `hw_rating_batches`.
- Images go to R2 under `hw-rating/`.

To retire a round, close it in the app. Deleting its R2 objects and rows is a manual, admin-approved step.

Set `"notes": true` in a handwriting rating manifest to enable per-item notes for that round.
Saving a note leaves the current trial in place. A rating, skip or flag saves the note with the answer.
The private export includes `notes` for saved notes, including those without an answer, and adds the note
to each completed answer. A note alone does not count toward coverage.

## Admin OCR review

The same phone queue also supports `mode: "pointed"` and `mode: "error_triage"`. Only signed-in admins who
accepted the current terms can open these rounds, including their images. General handwriting invites never assign
them. Use an independently licensed and cleared source and keep its pins with the operator's bundle.

- Pointed rounds take TRAIN lines. Set `prompt` to the pointed label or reader output that should be judged.
  The two answers are **Correct** and **Wrong**. In the label-cleaning export, join `judgments[].item_id` to
  `items[].item_id` and use `items[].meta.source_id` to locate the TRAIN row. Verify the source and label hashes
  before modifying labels. Skipped and unanswered items carry no judgment.
- Error-triage rounds take cleared DEV crops. Set `prompt` to the actual model reading (empty for an omitted line)
  and `reference` to the reference for the same crop. The view highlights edits in both readings. Choose
  **HeOCR is right, the reference is wrong** when the scan supports the model's reading, including historical spelling.
  Send the aggregate counts and number of judgments to lead and release.
- Pointed-comparison rounds (`mode: "pointed_compare"`) take TRAIN lines where two pointings of the same letters
  differ. Set `prompt` to HeOCR's pointing and `reference` to Dicta Nakdan's. The answers are **HeOCR is right**,
  **Dicta is right**, **Both are wrong** (an optional typed fix goes with it; the field starts from HeOCR's pointing)
  and **Not sure**. The export carries `fix` per judgment.
- Review lines are shown at reading size. The page finds the orange outline drawn around the reviewed line, then sizes
  the image so the outlined line is at least 72 CSS pixels tall (at most 3× the image's pixels; a tall crop stops near
  half the screen). A wide line scrolls sideways, starting at its right end, instead of shrinking to fit a phone.
  Tapping the image opens it full screen with zoom (+ and −, up to 4×); Esc or Close returns, and the answer keys do
  nothing while it is open. An image without an outline is fitted to the width as before. Round images keep their
  context as built: the outline with about one line above and below.
- A round can have its own volunteer cohort: an admin invite with `session` naming an OCR-review round
  (`POST /api/hw-rating/invites {"session": "<round>"}`). Who joins with it gets 40-line batches of that round only,
  never general handwriting batches. A handwriting rater who also uses the round invite gets both.
- An optional note can be saved without advancing, or saved together with an answer. Reloading or undoing an
  answer restores its saved note. A note without an answer does not count as a judgment.

Use `kind: "score"` for each single-image trial. Each item needs a unique `meta.source_id`, the applicable
`meta.split` (`train` or `dev`), and private provenance. Import rejects old image hashes and source IDs.
At most 5% of the trials can be repeats, and each item can repeat at most once. The usual export command writes
`ocr_review_decisions.v1` for these modes. Counts exclude skipped trials. The `skipped` field gives the
number of explicitly skipped responses. `notes` includes saved notes from answered, skipped, and otherwise unanswered items.
For error triage, add `--reference-corrections-out <private-json>` to the export command. Give only that DEV-only
list to the data team. It includes the source line ID, crop hash, reading, current reference, and note, with reviewer
pseudonyms omitted.
