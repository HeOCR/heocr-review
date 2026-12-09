# Handwriting rating

A private rating app for generated handwriting at `https://review.heocr.org/app/#hw`, built to heocr-hw's spec
(2026-12-09). Raters judge generated Hebrew handwriting in rounds. Their ratings train a realism scorer. Raters never
type text. A round can mix three task types:

| Type | Question | Keys (buttons on a phone) |
| --- | --- | --- |
| pair | Which of two samples (A, B) looks more like real handwriting, or about the same | `A` / `←` / `1`, `B` / `→` / `2`, `=` / `0` |
| line | Readable as the text? Yes or no, plus realism 1–5 (sent when both are given) | `Y` / `N`, `1`–`5` |
| sheet | Realism 1–5 for the whole style, plus a tap on every wrong or unnatural letter in the grid | `1`–`5`, tap or Space, `Enter` |

Every task can be skipped (`S`) or marked as a broken image (`X`). Letter keys work on any keyboard layout.
`Backspace` goes back one step to change an answer. The export keeps the last answer and a `changed` count.

The rest of the behaviour:

- **Target text.** The task's `text` is shown above the image, right to left, in a large font.
- **Pair layout.** Wide line images are stacked A over B, with `↑` and `↓` as extra keys. Other pairs sit side by side,
  with `↑` meaning "about the same".
- **Sides.** A and B are swapped per rater and task by a stable hash. The export reports the logical answer and
  `shown_left`.
- **Order.** Each rater gets the whole round in their own random order, written once when they first open it.
- **Hidden repeats.** About 5% of the tasks are repeated in secret for test-retest, at least a few steps after the
  original.
- **Anchors.** Tasks marked `"anchor": "real"` look like any other task. The field comes back in the export.
- **Progress.** The screen shows n of N and the average seconds per item. The rounds page shows how many items each
  rater has done, with counts only and no scores.
- **Times.** The answer time starts at the first frame after the images decode.
- **Saving.** Every answer is saved at once on the server, so a rater can resume on any device.

## Who can rate

The app is hidden (404 on every route) unless `HW_RATING_ENABLED` is `"1"`. Admins (`ADMIN_REVIEWER_IDS`) can always
rate. Everyone else needs a one-time invite:

1. An admin opens `#hw` and clicks **Create invite link**. The link works once, for 7 days, and only its SHA-256 is
   stored.
2. The admin sends the link privately to the rater.
3. The rater signs in with Google, accepts the terms, and opens the link. The app adds the rater's pseudonym
   (`rv_…`) to `hw_raters`.

No email is stored. Under **Raters**, an admin sees each rater's pseudonym, join date, and answer count. **Remove**
stops a rater, and their answers stay in the export. A signed-in user without access gets `{"rater":false}` and no
rounds.

## Round package (heocr-hw → app)

The package is a directory with `round.json` and the images it names:

```json
{"round": "hw-r04", "created": "2026-12-09", "manifest_sha256": "…", "title": "optional, defaults to round",
 "tasks": [
  {"id": "p-0001", "type": "pair",  "a": "img/p-0001-a.png", "b": "img/p-0001-b.png", "text": "שורת יעד", "question": "realism"},
  {"id": "l-0001", "type": "line",  "image": "img/l-0001.png", "text": "שורת יעד", "anchor": "real"},
  {"id": "s-0001", "type": "sheet", "image": "img/s-0001.png", "cells": 27, "grid": [9, 3], "labels": "אבגדהוזחטיכךלמםנןסעפףצץקרשת"}
 ]}
```

The fields:

- `round` and the task ids are 1–100 of `A-Z a-z 0-9 . _ -`.
- Images are relative paths inside the directory, PNG, JPEG, or WebP, at most 4 MB each. The same file may be used
  by several tasks.
- For a sheet:
  - `grid` is `[columns, rows]`;
  - `labels` is a string or a list with one label per cell;
  - cell 0 is at the top right, and cells go row by row to the left. Set `"cell_order": "ltr"` on a task for top-left.
  - the tap grid is laid over the image in equal cells, so draw the letters in an even grid.
- Every other task field (`question`, `anchor`, …) is kept as metadata, never shown, and returned in the export.
- Up to 5000 tasks.

## Import

Test on a local Worker first (`npm run dev` with `.dev.vars`). There is no preview environment.

```bash
npx tsx scripts/import-hw-rating.ts --round <dir> --round-sha256 <sha256 of round.json> --dry-run
npx tsx scripts/import-hw-rating.ts --round <dir> --round-sha256 <sha256> --target local --open
npx tsx scripts/import-hw-rating.ts --round <dir> --round-sha256 <sha256> --target production --yes-production --open
```

The import does the following:

1. Checks `round.json` against the pin, and checks every image's type, size, and dimensions.
2. Adds the hidden repeats. `--repeats 0.05` is the default; use 0 for none.
3. Refuses a round id that already exists.
4. In production, checks the D1 daily write budget. That is about two writes per image and per task, plus one write
   per task for each rater who opens the round.
5. Puts each image in the private `heocr-review-protected` bucket at `hw-rating/<round>/<sha256>.<ext>`. The Worker
   serves images only to raters, `no-store` and `noindex`, and only for the current step and the next one.
6. Writes the round and reads the counts back.

Without `--open`, the round is staged and invisible. An admin can open or close a round on the `#hw` page. Tell the
raters (through the lead) when a round opens.

## Export (app → heocr-hw)

An admin can download the ratings from the `#hw` page (**Download ratings**). On the command line:

```bash
npx tsx scripts/export-hw-rating.ts --round <id> --out <file.jsonl> --target production --yes-production
```

The file is JSONL, mode 0600, with one row per rater and task. A hidden repeat is its own row, marked
`"repeat": true`. Rows for tasks a rater has not reached are left out.

```json
{"round":"hw-r04","task":"p-0001","type":"pair","rater":"rv_…","ms":2840,"ts":"2026-12-09T18:02:11Z","changed":0,"answer":"A","shown_left":"b","manifest_sha256":"…","round_sha256":"…"}
{"round":"hw-r04","task":"l-0001","type":"line","rater":"rv_…","ms":5100,"ts":"…","changed":0,"correct":true,"realism":4,"anchor":"real","manifest_sha256":"…","round_sha256":"…"}
{"round":"hw-r04","task":"s-0001","type":"sheet","rater":"rv_…","ms":9000,"ts":"…","changed":1,"realism":3,"bad_cells":[4,17],"manifest_sha256":"…","round_sha256":"…"}
```

The fields:

- `answer` is `A`, `B`, or `same` (logical images), and `null` when skipped.
- `shown_left` is the image shown first (left, or top when stacked).
- A skipped row has `"skipped": true` and its answer fields set to `null`. A broken image also has `"broken": true`.
- `manifest_sha256` is the round's own field, verbatim. `round_sha256` is the hash of `round.json`.

## Storage and retention

- D1 tables (migrations 0033 and 0034):
  - `hw_raters` and `hw_rating_invites`;
  - `hw_rating_rounds`, `hw_rating_images`, `hw_rating_trials`, `hw_rating_order`, `hw_rating_answers`.
- Images go to R2 under `hw-rating/<round>/`.
- When heocr-hw has exported a round and acknowledged it, close the round and delete its `hw-rating/<round>/` objects.
  This is a manual, admin-approved step. The ratings rows stay.
