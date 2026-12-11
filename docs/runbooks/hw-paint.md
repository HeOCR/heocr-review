# Paint rounds

`#hw/s/<session>` presents one synthetic TRAIN handwriting line at native crop resolution. The 1× position fits the whole crop. Use the zoom slider, trackpad pinch, or two fingers to inspect pixels at up to 8× the fitted size. Pan with the Pan tool, the middle mouse button, or the trackpad. Extra and missing paint use source-pixel brush sizes. The eraser removes mask marks. Undo and redo apply to strokes on the current line.

Saving an annotation writes the final mask, stroke log and optional note. “No defects” writes a blank native-size mask. Skip advances without a mask, stroke log or note, and is absent from exports. The app gives the round only to its assigned reviewer while that reviewer is also a project admin with current terms. Saved decisions cannot be replaced from the review screen. Conflicting tabs must reload.

## Import

Use `hw_rating_manifest.v1` with `mode: "paint"` and the original pinned cohort manifest digest in `cohort_sha256`. Provide one `score` trial for each unique PNG. Each trial points to its sole crop through `item_a`. Use the `line` unit and the metadata fields below.

```json
{"split":"train","synthetic":true,"generation":"gen6","source_id":"example","width":807,"height":101}
```

`width` and `height` must match the PNG IHDR and cover the native crop. Crop bytes and the bundle manifest are pinned by SHA-256. Retrospective paint rounds may reuse exact crops from rating rounds. Only use an approved synthetic gen6/gen7 TRAIN manifest. Review all provenance before import.

Run the usual importer with the approved private bundle SHA and the assigned reviewer’s existing pseudonym. The reviewer must also be in `ADMIN_REVIEWER_IDS`. Supply the pseudonym on the command line. The following command validates the bundle locally.

```sh
npx tsx scripts/import-hw-rating.ts --bundle /path/to/bundle --manifest-sha256 SHA256 --paint-reviewer rv_00000001 --dry-run
```

The importer defaults to staged. For an approved production data import, use `--target production --yes-production`. Verify the staged rows and sampled private PNG bytes against the bundle before opening. The worker deployment uses `scripts/deploy.ts` exclusively.

## Export

```sh
npx tsx scripts/export-hw-paint.ts --session hw-paint-v1 --out /path/to/new-snapshot --target production --yes-production
```

The new private directory contains `manifest.json` (`hw_paint_export.v1`) and `masks/<crop SHA-256>.png`. The original `cohort_sha256` lets hw-x verify the cohort. Each entry in `items` gives `crop_sha256`, mask path, mask SHA-256, native width and height, outcome (`painted` or `clean`), accepted strokes and optional note. Reviewer pseudonyms are excluded. The importer’s crop and its masks are separate private R2 objects. D1 owns the current answer and the associated R2 pointer. A stale request deletes only its own uncommitted upload.

The mask is **2-bit grayscale PNG**, with raw samples `0` blank, `1` extra ink, `2` missing ink and `3` unused. Standard decoders that expand to 8-bit produce levels `0`, `85`, `170`, and `255`. At each pixel, the last brush or erase action determines the value. Coordinates in the stroke log are integer source pixels with an upper-left origin and brush sizes in source pixels. Consumers should verify both digests and the dimensions before applying masks. Store and deliver snapshots privately to the generator team.
