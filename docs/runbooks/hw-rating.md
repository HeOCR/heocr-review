# Handwriting rating

A public rating app for generated handwriting at `https://review.heocr.org/app/#hw`. Raters judge glyph and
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

Enable `HW_RATING_ENABLED=1` for rating. Admins (`ADMIN_REVIEWER_IDS`) can rate whole rounds.
Other contributors sign in with Google or GitHub and accept the adult CC0 consent at `/app/#open`.
They can return to the same account whenever they want and receive batches from eval-admitted public rounds.
Existing account-level assignments to private rounds retain their original scope.

Under **Raters**, an admin sees each rater's pseudonym, join date, and answer count. **Remove** excludes the rater
from future work. Their previous answers stay in the export with the exclusion flag.

A round's own link is `https://review.heocr.org/app/#hw/s/<session_id>`. A link from the root
(`https://review.heocr.org/#hw/s/<session_id>`) forwards to it, and the target survives sign-in.

With `RATERS_HW_ONLY=1`, ordinary contributors can access admitted public tasks and their rating batches. Legacy administrative review remains restricted.

## Batches

Admins rate whole rounds and see the list of rounds. `#hw` opens a contributor's current batch of 40 consecutive trials (`HW_BATCH_SIZE`). When they finish it, **Next batch** opens another.

A new batch is the one the fewest raters have had, across all open rounds, so every trial gets one contributor rating before any gets a second. Ties go to the newest round, then the earliest batch. When someone (an admin too) already answered part of a batch, the next rater gets it from its first unanswered trial to its last; a batch with every trial answered comes last. A rater never gets the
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
- A `line` image under 160 px tall is shown at notebook size (62 CSS px). A taller one is treated as a page of several lines and fills the column.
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
npx tsx scripts/import-hw-rating.ts --bundle "$DIR" --manifest-sha256 "$MANIFEST_SHA" \
  --public-admission "$RECEIPT" --public-admission-sha256 "$RECEIPT_SHA" --dry-run
```

Use the [open contribution admission procedure](open-contribution.md) for owner and volunteer rounds. Run locally before the authorized production import. Replace `--dry-run` with `--target production --yes-production` for launch. Public is the default. Use `--stage` to delay opening or `--private` for a protected exception. Production checks the D1 write budget. The importer verifies every image hash, type and receipt, rejects an existing round ID, and reads back counts. To open a subset of an older round, use the [public task importer](public-tasks.md).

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

- D1 stores round manifests, trials, answers, batches, public consent and rater exclusions. Historical claims remain available to verify existing private assignments.
- Images go to R2 under `hw-rating/`.

To retire a round, close it in the app. Deleting its R2 objects and rows is a manual, admin-approved step.

Set `"notes": true` in a handwriting rating manifest to enable per-item notes for that round.
Saving a note leaves the current trial in place. A rating, skip or flag saves the note with the answer.
The private export includes `notes` for saved notes, including those without an answer, and adds the note
to each completed answer. A note alone does not count toward coverage.

## Admin OCR review

The same phone queue supports private `pointed` and `error_triage` rounds for admins with current terms and raters with an existing assignment to that exact round. Public OCR review uses independently admitted TRAIN material under the [open contribution runbook](open-contribution.md).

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

### Blind letters

Rating manifests may use `kind: "letter"` throughout, one TRAIN glyph per trial, with no prompts, references or notes. Public letter rounds require synthetic TRAIN glyphs and matching synthetic admission for every item. Real controls remain private. Each item's private metadata must include `task: "blind_letter"`, `split: "train"`, a unique `source_id`, boolean `synthetic` and a single Hebrew form or decimal digit as `target`. Use opaque IDs, strip image metadata, and give real and generated stimuli the same canvas and processing. Use fresh source crops. Keep each repeat in the original batch, at most once and at most 5% of trials.

Apply migration 0053 using the deployment script before importing. It adds an explicit marker to single-image score trials and stores the bounded picker response and optional flags with the score in the same revision-checked write. The app receives the trial kind and position-based image URLs. It never receives item metadata or the correct answer.

The existing private rating export includes `letter_report` for this task. Its confusion matrices have intended forms as rows and responses as columns. Unreadable is a response. Skips and dropped raters do not count. The first presentation per rater and item determines the main result. Paired repeats measure consistency only. Means are unweighted over responses. Per-character differences subtract the matching real mean, or are null if absent. The separate pooled-control difference includes all real characters. Treat small counts and historical handwriting as descriptive context.

Public synthetic TRAIN letters and unprompted single-line scores enter the [volunteer stream](public-tasks.md) on import. Their task types are `letter` and `handwriting`. Use the signed-out catalogue to check discovery and the private export to inspect votes. The export marks stream votes with batch zero. The original admin and assigned-rater paths remain available for private sessions.

### Public synthetic rotation

Use a fresh all-synthetic TRAIN manifest with `meta.synthetic: true` and `meta.split: "train"` per item. Obtain exact public admission before importing. Keep real controls, restricted data and mask annotation out of this round. The importer refuses a private launch of an all-synthetic rating. Keep up to two synthetic rounds **per task type**. Migration 0060 records first publication order in `synthetic_publications`. Blind letters, glyph scores, line scores and pairs rotate independently. A linked rating counts once. In a mixed bundle, a new line round leaves other kinds available. Staged rounds, hidden controls and real print never take a slot.

Retirement hides older tasks from volunteers, including old links and unfinished assignments. It leaves owner access, votes and export eligibility intact. Reopening a flag cannot bring back a retired round. For a privacy withdrawal, use the normal public flag or close the session. Both override owner discovery in the task stream. Check `retired_synthetic`, `public_task_due` and the signed-out `/api/public-tasks` after import. The native session status alone does not establish public visibility.
