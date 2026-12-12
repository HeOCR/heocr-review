# Reference correction

One owner corrects up to five readers' line texts for private scanned pages and exports a reviewed reference per page.
The app is at `#rc` and appears only for that owner.

## Access and privacy

- The Worker serves the routes only when `REF_CORRECT_ENABLED` is `1` in the Worker secrets file. The signed-in reviewer
  must also be `RESTRICTED_REFERENCE_REVIEWER_ID`, on the production origin, with the current terms. Each round also has
  its own `reviewer_id`, and it must be the same reviewer. Everyone else gets 404, as if nothing were there.
- Page images go in the protected bucket (`heocr-review-protected`, binding `RESTRICTED_REFERENCE_MEDIA`) at
  `ref-correct/<round>/<sha256>.<ext>`. They are served only through
  `/api/ref-correct/r/<round>/p/<page>/image`, with `private, no-store`.
- Private pages, their text and the readers' output never go into this repository, tests, pull requests, issues or
  screenshots. Use invented pages and text for fixtures and UI checks. Keep the input and export directories private
  (0700) outside every repository.

## Input

A round is a directory with `round.json`, the page images and one reader file per page and reader.

`round.json`, schema `heocr.ref_correct.round.v1`:

```json
{
  "schema": "heocr.ref_correct.round.v1",
  "round": "rc-2026-12-a",
  "title": "Private pages, round A",
  "pages": [
    { "page_id": "page-001", "image": "images/page-001.png", "image_sha256": "<64 hex>",
      "readers": ["readers/page-001.heocr-default.json", "readers/page-001.claude.json"] }
  ]
}
```

- `round`: `[A-Za-z0-9._-]{1,100}`, never reused.
- `page_id`: `[A-Za-z0-9._-]{1,60}`.
- Each page lists 1–5 reader files.
- Paths are relative to `round.json`.
- Images are PNG or JPEG of at most 40 MB.

Reader file, schema `heocr.ref_correct.reader.v1`, one per page and reader:

```json
{
  "schema": "heocr.ref_correct.reader.v1",
  "page_id": "page-001",
  "image_sha256": "<64 hex: the exact image this reader read>",
  "reader": { "id": "heocr-default", "label": "HeOCR", "version": "0.4.11 default" },
  "lines": [
    { "n": 1, "kind": "text", "box": [120, 88, 1710, 140], "text": "…" },
    { "n": 2, "kind": "table", "box": [120, 150, 1710, 196], "text": "cell | cell | cell" },
    { "n": 3, "kind": "text", "box": null, "text": null }
  ]
}
```

- **Line-aligned.** Every reader file of a page has the same lines: `n` counts 1, 2, 3… in Hebrew reading order, and
  line `n` is the same printed line, with the same `kind`, in all of them. Whoever produces the files does the
  alignment, by reading the same line crops or by aligning full-page readings to one segmentation. A line found by
  only some readers gets its own `n` in every file, with `text: null` in the others.
- `text`: one line without newlines, up to 4,000 characters, or `null` when the reader gave nothing for this line.
  Never an empty string.
- `kind`: `text`, or `table` for a table row. A row's cells are in right-to-left order, separated by `|`, with empty
  cells kept (`a |  | c`).
- `box`: `[x0, y0, x1, y1]` in the image's pixels, or `null`. The first reader listed supplies the box the app
  outlines, and the import checks it lies inside the image.
- Reader ids: `[a-z0-9-]`, up to 40 characters, unique per page. Use `heocr-default`, `heocr-heavy`, `claude`, `gpt`
  and `gemini`, and list the readers in that order: a tie goes to the reader listed first.

## What the app proposes

- Text is NFC, with runs of spaces collapsed. Table cells are joined by ` | `.
- The proposal is the text most readers gave.
- Each line gets a status:
  - `agreed`: at least two readers, all with the same text.
  - `numbers`: the numbers, amounts or dates (digits with their inner separators) differ between readers, including a
    reader that has no text for the line.
  - `text`: other differences.
  - `single`: only one reader gave text.
- Pages are queued with open lines first, then by the most `numbers` lines and the most `text` lines. On a page the
  lines stay in reading order. "Next open line" goes to `numbers` lines first, then `text`, `single` and `agreed`.

## Working on a page

- **Typing:** edits save themselves after a short pause.
- **Enter:** confirms the line and moves to the next one. **Shift+Enter** adds a line below inside the same row: a line the
  readers missed.
- **Removing a line:** empty the text and confirm. The row stays reviewed and the export leaves the line out.
- **Readers' variants:** the chips. One tap takes that text and saves it.
- **Can't read** marks the whole line. The `[?]` button inserts `[?]` where a span cannot be read.
- **Page is in Arabic** (הדף בערבית) marks the whole page as Arabic. Every line then counts as done with no line work,
  the page drops to the end of the queue with the finished pages, and "Next page" skips it. Press it again to undo.
- **Arabic** (ערבית) on a line marks just that line, for pages that mix Hebrew and Arabic. The line counts as done. Press
  it again to undo.
- **Not on the page** (לא מופיע) on a line means the readers invented it and it is not in the image. The line counts
  as done and adds no text; a saved answer is kept but ignored. Press it again to undo.
- No mark changes a saved answer. Bulk accept skips Arabic lines, Arabic pages and lines not on the page.
- **Accept agreed lines (n)** confirms every `agreed` line on the page that has no answer yet.
- **Zoom:** the − and + buttons, or **Alt+=** and **Alt+-**. The focused line is outlined on the image when its reader gave a box.

## Import

Check first, then import. The dry run prints counts only.

```sh
npx tsx scripts/import-ref-correct.ts --round <dir>/round.json --reviewer from-secrets --dry-run
npx tsx scripts/import-ref-correct.ts --round <dir>/round.json --reviewer from-secrets --target production --yes-production
```

- `--reviewer from-secrets` reads `RESTRICTED_REFERENCE_REVIEWER_ID` from `~/.config/heocr/heocr-review.secrets.json`.
- The import refuses an existing round id.
- It reads every image back from the bucket before writing the round to D1, then checks the page and line counts.

For readers that give plain text without boxes (a Tesseract draft, say), build the reader files and `round.json` with:

```sh
npx tsx scripts/ref-correct-text-round.ts --images <dir> --texts <dir> --round <id> --title <title> \
  --reader-id tesseract --label Tesseract --version "<engine and settings>" --out <new private dir>
```

The page ids come from the image names: each `<id>.png` needs a matching `<id>.txt`. Blank lines are dropped, every line
is `text` with no box, and the result has one reader, so every line is `single`.

## Export

```sh
npx tsx scripts/export-ref-correct.ts --round <id> --out <new private dir> --target production --yes-production
```

The export writes one `<page>.reference.json` per page (schema `heocr.ref_correct.reference.v1`) and a `manifest.json`
listing each file's SHA-256. All are mode 0600. Each page file has:

- `image_sha256`, `width` and `height`: the exact image reviewed.
- `readers`: the readers' ids, labels and versions.
- `reviewer`: `"owner"`.
- `language`: `"ara"` for a page marked Arabic, otherwise `"heb"`.
- `hebrew_reference`: `false` for a page marked Arabic. Leave those pages out of every Hebrew reference set.
- `complete`: every line has an answer, is marked Arabic or is marked not on the page.
- `coverage`: counts of lines, reviewed, `edited`, `chip`, `accepted` (confirmed unchanged), `bulk` (accepted agreed),
  `unreadable`, `removed`, `disagreed`, `arabic` and `not_on_page`.
- `lines[]`: per line `n`, `kind`, `box`, the status at import, `text` (`null` while unreviewed; it may hold several
  lines when lines were added), `unreadable`, `source` and `language` (`"ara"` for a line marked Arabic or on a page
  marked Arabic, otherwise `null`) and `not_on_page`. Arabic lines and lines not on the page stay in `lines` with any
  text that was saved; they are never deleted.
- `text`: the reviewed Hebrew reference in reading order. Removed lines, Arabic lines and lines not on the page are left out, an unreadable
  line is `[?]`, and an unreviewed line is missing. It is `null` for a page marked Arabic. Use only `complete` pages
  with `hebrew_reference: true` as Hebrew references.

`manifest.json` repeats each page's `language` and `hebrew_reference`.

## Closing and later rounds

- Close a round so that it stops accepting changes: `UPDATE ref_correct_rounds SET status='closed' WHERE id='<round>'`.
- When new readings arrive with different lines, import them as a new round.
- An earlier round's export can join the new round as one more reader once it is aligned to the new lines. The new
  round then starts from the owner's earlier text.
