# Pick-one review

For each line crop, a reviewer picks reading **A**, **Gemini** or **neither**, with an optional note. A round is private to the owner unless it is opened to the public.

The owner is the confirmed owner account (`review_owner_accounts`), which is also the restricted-reference reviewer and an administrator. Only the owner reaches `/app/#task/pick/ROUND`. Every other account gets 404 on those routes.

## Public rounds

A public round goes to volunteers at `/app/#task/pick/public`. It shows as one more card on the task hub. The rules:

- Volunteers need the current CC0 open-contribution consent. Dropped raters and the owner account are refused.
- Each vote stores `consent_version` and `licence = CC0-1.0`.
- A line needs a scan link: an `https://archive.org/` `scan_url` from the package. The page credits the round's source (for PBY rounds, Project Ben-Yehuda) and links to the scan. When the round's `dash_rule` is on, it also shows the dash rule: if the readings differ only in a dash or maqaf, Gemini's dash is right.
- Each volunteer votes once per line. A line with one vote is offered first, so it settles.
- **Two agreeing votes** settle a line. **Two that differ** make it disputed: it leaves the public stream and goes to the owner's queue.
- A line the owner has answered is his. It is never offered publicly, and his answer overrides any votes. Votes from dropped raters stop counting.

## Owner use

The owner's page starts with **his queue**: disputed lines first, then unanswered lines in slices he keeps. "All lines in order" walks every line not yet decided, slice by slice, with progress.

On any line, "Keep slice N for me" takes that slice off the public stream. "Release" gives it back; answers and votes are unchanged. The keys 1, 2 and 3 choose A, Gemini and neither. Back reopens earlier lines, and a new choice replaces the saved one.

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
- A public round also needs `scan_url` on every item.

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

The export writes one JSON line per answer:

- `item_id`, `line_id`, `crop_sha256`, `choice`, `note`, `answered_at`
- `source`: `owner` or `public`
- `votes`: the line's counted public votes
- `status` of the line:
  - `owner` when he answered it
  - `public` when two votes agree
  - `disputed`
  - `open`
- `consent_version` and `licence`, for public votes

Reviewer IDs are never exported. The export refuses an existing output file and writes it with mode 600. Keep it private.

To withdraw a round, use `--private`, or set `active=0` on its `pick_slices` rows. Answers stay.
