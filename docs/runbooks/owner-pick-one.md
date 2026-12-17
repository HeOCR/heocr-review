# Owner pick-one review

An owner-only task: for each private TRAIN line crop, the owner picks reading **A**, **Gemini** or **neither**, with an optional note. It never appears in public lists or exports. Only the confirmed owner account (`review_owner_accounts`, also the restricted-reference reviewer and an administrator) gets a hub card, items or crop bytes. Every other account gets 404.

## Package

A package is a private directory with `index.json`, whose SHA-256 is the package pin, and `slice-NN.tar` files. Each tar holds `slice-NN.jsonl` (one item per line) and `crops/<sha256>.png`. Items need `item_id`, `line_id`, `crop`, `crop_sha256`, `display_a`, `display_gemini`, `diff` (`[op, a_start, a_end, g_start, g_end]`, code points, end-exclusive), `type`, `category`, `letter_pairs` and `choices: ["A","Gemini","neither"]`.

## Import

Fetch the index and the slices to a private work directory, then validate them with a dry run:

```sh
npx tsx scripts/import-pick-one.ts --bundle "$DIR" --package-sha256 "$INDEX_SHA" --round ROUND --dry-run
```

The importer checks the index pin, each tar's size and SHA-256, every crop's SHA-256, unique item IDs, readings and diff spans. It then stores each tar once in `heocr-review-train-captures` at `owner-pick/v1/<tar_sha256>.tar` and reads back its full digest. Items are activated only after that. Re-running skips active slices and refuses a different tar for an existing slice. To import part of the package, add `--slices N` or `--slices N-M`. For production, use `--target production --yes-production` after migration 0061 is applied.

The Worker range-reads each crop from its slice tar and re-hashes it on every request. Crops are served `private, no-store`.

## Owner use

The page is at `/app/#task/pick/ROUND`. It shows one slice at a time in package order, with progress for the slice and overall. The keys 1, 2 and 3 choose A, Gemini and neither. Back reopens earlier lines, and a new choice replaces the saved one.

## Answers

```sh
npx tsx scripts/export-pick-one.ts --round ROUND --out NEW_FILE --target production --yes-production
```

The export writes one JSON line per answered item: `item_id`, `line_id`, `crop_sha256`, `choice`, `note`, `answered_at`. Unanswered items are omitted. It refuses an existing output file and writes it with mode 600. Keep it private.

To withdraw a round, set `active=0` on its `pick_slices` rows. Answers stay.
