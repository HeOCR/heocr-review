# Complete lines

Open `/app/#task/lines` for public TRAIN or `/app/#task/lines/owner` for private TRAIN. Discovery, the original page, its line text and the answer each enforce the audience on the server. Only the designated account that is also in the owner roster and admin list gets private pages. Both streams require the account’s current open CC0 consent to edit. A page leaves the public queue after three independent submissions or the private queue after the owner's submission. Dropped reviewers do not count. Handwritten pages come first within each queue. Skipping moves the cursor without writing an answer.

## Prepare a private bundle

Use the coverage report as a lead for obtaining the actual page and extraction from their custodian. An omitted training slot or a duplicate capture alone does not establish a missing line. Confirm the exact TRAIN page, its rights and the gap first. Exclude DEV, TEST, sealed, unknown, withdrawn and unassigned material from both streams. Keep packs outside the checkout.

1. Save an upright PNG and a UTF-8 JSON extraction, named by their lowercase SHA-256 digests with extensions `.png` and `.json`. The extraction has `corners` and `lines` only. Corners are four source pixel pairs, clockwise from the top left. Each line contains its zero-based integer `source`, a four-point `box` in the same system, and `text`. Use the full image rectangle as the initial page corners if there is no rectification. Empty extractions are valid.
2. Make `manifest.json` with this structure. Use real hashes in place of the illustrative tokens.

```json
{
  "schema":"heocr.complete-lines.v1", "stream":"owner", "split":"train",
  "items":[{"kind":"handwriting","image":"PNG_SHA256","extraction":"JSON_SHA256",
    "split":"train","incomplete":true,"rights":"private-train","identity_free":false}]
}
```

3. The other kind is `capture`. For `public`, require `identity_free: true` for both raster and text and rights `pd`, `cc0` or `own-synthetic`. Obtain independent admission for the exact manifest digest through the lead. Use the custodian's authorization for owner-only TRAIN and eval's admission for public TRAIN. Never reuse a receipt for the other audience. The receipt is a separate file.

```json
{"schema":"heocr.complete-lines-admission.v1","split":"train","stream":"owner",
 "approved_by":"custodian","approved":true,"manifest_sha256":"MANIFEST_SHA256"}
```

4. For public admission the values are `public` and `eval`. Verify the receipt pin independently and run a dry run first.

```sh
npx tsx scripts/import-complete-lines.ts --bundle "$DIR" --manifest-sha256 "$PIN" \
  --admission "$RECEIPT" --admission-sha256 "$PROOF" --dry-run
```

The live import uses `--target production --yes-production` instead of `--dry-run` after the migration is deployed. Each private R2 object gets a full hash readback before enabling the queue. Images are re-encoded without metadata. The page key is the stored image digest. Deactivate a withdrawn page by setting its `line_pages.active` to zero. Record the manifest and receipt pins for each batch.

## Answer contract

`line_answers` holds the reviewer pseudonym, answer time, consent version, CC0-1.0 licence, owner flag and complete revision. A revision stores the four page corners and resulting lines in the original upright coordinates. A new line has a null source. Omitted original indices indicate removal. The browser deskews a preview locally. The source image remains unchanged. Join through `page_id` to the private input pins when preparing downstream alignment. Retain answers privately pending screening. Do not export owner-only content through public label dumps.

## Owner handwriting handoff

For the custodian's private bundle, supply `--owner-handwriting` with the pinned `TRAIN.jsonl` and `rights.json` hashes. The importer checks each page against the custodian's review-only scope, preserves the upright JPEG without another rotation, and rejects image metadata. Line order is existing extractions, suggested crops, then cross-capture projections. The archived manifest maps each source index to the exact original polygon, capture identifier, source hash and slot. The editor starts from the bounds of each polygon. Suggestions have dashed outlines and separate labels. The reviewer must confirm the visible count, even where the expected count differs. This route never authorizes publication of the images or automatic training on the edits.

Use `--stage-only` to store the content-addressed objects privately and check the full readback before deployment. This leaves D1 untouched. After deployment, repeat with `--from-stage` to verify every object against the pinned local bundle again before registering it in D1.

### Owner review of dense pages

For a private page with many accepted lines, keep only the unresolved suggestions in the editable revision. Optional owner hints carry `done` (accepted quadrilaterals in the original pixel grid), `reasons` (one per original suggestion) and `outside` (count wholly beyond the image). Keep the source-index map with the private batch. The green outlines are a read-only aid and stay out of submitted edits. Never substitute a new box for invisible content. Keep illegible captures inactive for recapture. The server also refuses answers when the owner hint `recapture` is true.

### Correct perspective and project lines

Choose **Deskew preview** and move the four handles onto the paper. Arrow keys move a focused handle by one source pixel and Shift with an arrow moves it by ten. The small preview follows the drag. **Apply deskew** opens the corrected page for editing. The editor maps each drag and new line back to the original capture. Select a line and use **Rotate left 1°** or **Rotate right 1°** to adjust its angle. Drag each corner separately to fit a sloping or trapezoidal line. **Save and continue** records the geometry with that answer.

The original `line_answers.revision` remains in upright capture pixels. Migration 0059 adds nullable `line_answers.rectification` for each capture and reviewer. The Worker computes it from the validated revision. Its `width` and `height` are the rounded longer opposing edge lengths in original pixels. Its nine `sourceToPage` values form a row-major homography. Multiply the matrix by the column vector (x, y, 1) and divide the first two coordinates by the third. The page spans (0, 0) to (width, height). Use the same transform for the image and all source boxes, including read-only accepted context.

`boxes[i]` is the projected quadrilateral for `revision.lines[i]`, including a new or edited line. Preserve source indices when consuming these arrays. Clip at rasterization, since coordinates can fall outside the corrected frame. A null box crosses the projective horizon and needs review. Prior answers retain their original revision and a null rectification column. Consumers can call `projectedRevision` from `src/shared/complete-lines.ts` on these revisions. A correction never overwrites another reviewer's transform, the original image or the original extraction.
