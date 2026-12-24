# Pick-one review

For each line crop, a reviewer picks reading **A**, **Gemini** or **neither**, with an optional note. A round is private to the owner unless it is opened to the public.

The owner is the confirmed owner account (`review_owner_accounts`), which is also the restricted-reference reviewer and an administrator. Only the owner reaches `/app/#task/pick/ROUND`. Every other account gets 404 on those routes.

## Batches: one answer per line

No line is shown to two people. Each reviewer, the owner included, works on a **batch**:

- A batch is up to 25 open lines from one randomly chosen slice, taken in order.
- It is leased to that reviewer alone in one atomic statement, so two reviewers never get the same line.
- **One answer decides a line**, whether it's the owner's or a volunteer's.
- A lease lasts 20 minutes and every request renews it. An abandoned batch goes back to the pool and the next reviewer can claim it. An answer sent after someone else claimed the line returns 409, and the page moves on.
- When a volunteer is dropped, their answers stop counting and those lines return to the pool.

## Public rounds

A public round goes to volunteers at `/app/#task/pick/public`, as one more card on the task hub.

- Volunteers need the current CC0 open-contribution consent. The owner account and dropped raters are refused.
- Each answer stores `consent_version` and `licence = CC0-1.0`.
- A public line needs an `https://archive.org/` `scan_url` from the package. The page credits the round's source (for PBY rounds, Project Ben-Yehuda) and links to the scan.
- When the round's `dash_rule` is on, the page shows the dash rule: if the readings differ only in a dash or maqaf, choose Gemini.

## Pick 1 of 4 (kind `choose`)

A public round of kind `choose` is its own task card (`#task/choose/public`, `?kind=choose`). The volunteer sees the crop, 3 or 4 candidate strings (the whole word for a niqqud question) and "None of these" / "Can't tell". The keys are 1-4, 5 and 6.

- **Several answers per item, one first.** An answered item is offered again only once every item of the task has an answer. An item closes after 3 answers from different people. A known-answer item (`gold`) stays open for up to 30 answers: it is how a volunteer's accuracy is measured. Nobody is shown an item they answered; the owner's answer counts as one of the three.
- **Known answers.** About 10% of items carry `gold` (a 0-based candidate index or `"neither"`), only where the answer is certain. It is stored in `pick_items.gold` and never sent to a client.
- **Items.** Each item in `slice-NN.jsonl` has `item_id`, `line_id`, `crop`, `crop_sha256`, `scan_url`, `type`, `category`, `letter_pairs`, `candidates`, `work_id`, and optionally `context` (the line, at most 2000 characters) and `gold`. There is no `choices`, `display_a`, `display_gemini` or `diff`.
- **Never DEV/TEST works.** Import takes `--choose --exclude-works FILE` (one `work_id` per line, `#` comments; required even if the list is empty). An item from a listed work refuses the import. The list comes from eval's registry once it exists.

```sh
npx tsx scripts/import-pick-one.ts --bundle "$DIR" --package-sha256 "$INDEX_SHA" --round ROUND --choose \
  --exclude-works EXCLUDED.txt --public --credit pby --dry-run
```

The dry run prints `knownAnswer`, the number of gold items; aim for about a tenth.

Results are combined, not exported per answer:

```sh
npx tsx scripts/export-pick-choose.ts --round ROUND --out NEW_FILE [--min 0.9] --target production --yes-production
```

This runs a one-coin Dawid-Skene model (each rater's accuracy, set by the known-answer items, weights their answers; "Can't tell" counts for nothing) and writes one line per item: `item_id`, `line_id`, `work_id`, `crop_sha256`, `candidates`, `answer` (the winning candidate, or null for "none"), `probability`, `answers`, `decided` (probability at least `--min`) and `licence`. Known-answer items and reviewer ids are not exported.

## Owner use

The owner's page `/app/#task/pick/ROUND` takes batches from the same pool as the volunteers, one round at a time. It works for private rounds too.

- The progress line shows the lines left in his batch, the lines open, and how many of the round's lines are decided.
- The keys 1, 2 and 3 choose A, Gemini and neither.
- Back reopens lines he answered, and a new choice replaces the saved one.

## Package

A package is a private directory with `index.json`, whose SHA-256 is the package pin, and `slice-NN.tar` files.

- Each tar holds `slice-NN.jsonl` (one item per line) and `crops/<sha256>.png`.
- Each item needs:
  - `item_id`, unique across all rounds
  - `line_id`, `crop`, `crop_sha256`
  - `display_a`, `display_gemini`
  - `diff`: `[op, a_start, a_end, g_start, g_end]`, in code points, end-exclusive
  - `type`, `category`, `letter_pairs`
  - `choices: ["A","Gemini","neither"]`
- A public round also needs `scan_url` on every item. The round's credit comes from `--credit`, not from each item.

## Import

Fetch the index and the slices to a private work directory, then validate them with a dry run:

```sh
npx tsx scripts/import-pick-one.ts --bundle "$DIR" --package-sha256 "$INDEX_SHA" --round ROUND --dry-run \
  [--public --credit pby] [--dash-rule] [--supersede OLD_ROUND]
```

The importer checks:

- the index pin
- each tar's size and SHA-256
- every crop's SHA-256
- unique item IDs
- readings and diff spans
- scan links

Lines the owner has answered in any round (by `line_id`) are skipped, so his answers stay his.

Each tar is stored once in `heocr-review-train-captures` at `owner-pick/v1/<tar_sha256>.tar`, and its full digest is read back. Items are activated only after that. Re-running skips active slices and refuses a different tar for an existing slice. To import part of the package, add `--slices N` or `--slices N-M`.

The settings flags take effect once every slice is active:

- `--public --credit pby` opens the round.
- `--dash-rule` shows the dash rule.
- `--supersede OLD_ROUND` retires the old round's lines that the owner has not answered.

For production, add `--target production --yes-production`, after migration 0062 is applied.

To change an imported round:

```sh
npx tsx scripts/pick-one-round.ts --round ROUND [--backfill-sources] [--public --credit pby | --private] [--dash-rule on|off]
```

`--backfill-sources` reads every active slice tar back from storage, checks its digest and stores the scan links. A round imported before 0062 needs this before it can go public.

The Worker range-reads each crop from its slice tar and re-hashes it on every request. Crops are served `private, no-store`.

## Answers

```sh
npx tsx scripts/export-pick-one.ts --round ROUND --out NEW_FILE --target production --yes-production
```

The export writes one JSON line per decided line:

- `item_id`, `line_id`, `crop_sha256`, `choice`, `note`, `answered_at`
- `source`: `owner` or `public`
- `consent_version` and `licence`, for public answers

Reviewer IDs are never exported. The export refuses an existing output file and writes it with mode 600. Keep it private.

To withdraw a round, use `--private`, or set `active=0` on its `pick_slices` rows. Answers stay.
