# Notebook contributions

Adults open `/write/notebook` in Hebrew or `/write/notebook?lang=en` in English, sign in with Google or GitHub, and accept the shared CC0 consent once. They choose a public-domain excerpt with 30–40 numbered lines, copy one numbered entry per ruled line and write the page code above the text. A signed-in writer can return to the same code on another device. Private contributor and held-out assignments retain their existing roster restrictions.

## Admit and enable

The candidate uses exactly two 32-line excerpts from the published HeOCR htext TRAIN pool. The generator verifies the full upstream byte hashes and records exact line ranges and source editions. Generate the exact catalog with `scripts/build-notebook-catalog.py` after downloading `plain.txt` into `tsel/` and `gutenberg_lines_plain_v1.txt` into `gutenberg/` at the revisions pinned in that script. Pass their parent directory and the output JSON path as arguments.

Eval admits the exact catalog, including provenance and text projection, before enabling mode. Store the catalog in `TRAIN_CAPTURE_MEDIA` at `contributor-v1/notebook/catalogs/<catalog-sha256>.json`, and the independent receipt at `contributor-v1/notebook/admissions/<admission-sha256>.json`. The receipt contains `{"schema":"heocr.notebook_admission.v1","manifest_sha256":"<catalog-sha256>","origin":"train_pd"}`. Set `NOTEBOOK_CATALOG_SHA256` and `NOTEBOOK_ADMISSION_SHA256` in the existing Worker secrets file and deploy through `scripts/deploy.ts`. Keep both pins unset before admission. Removing either pin closes intake.

## Read back an intake

`notebook_pages` stores `code`, `writer_id`, and the exact UTF-8 `manifest_json`. Its `page.lines` array is in screen and notebook order. The manifest identifies the source, catalog and admission, and snapshots the writer’s consent version, digest, language and acceptance time. It includes no provider identity. Join `contributor_enrolments` on `writer_id` and require `split='train'`, `open_contribution=1` and `withdrawn_at IS NULL` when preparing a TRAIN intake.

The submitted JPEG is at `contributor-v1/quarantine/<writer_id>/notebook/<code>.jpg`. Hash the original `manifest_json` bytes and compare to the R2 `manifestSha256` metadata. Verify the photo against the recorded `sha256`. The browser estimates line bands on the upright image. The server flags an unavailable estimate or a difference greater than the larger of four lines and 15% of the expected count rounded up. The estimate is supplied by the browser and helps prioritize review. Check the written code, actual line count, exact text alignment and privacy on the stored pixels, including on unflagged pages, before calling anything CLEAN. The written code occupies a header outside the transcript. Confirm any roster matches across sign-in providers before TRAIN admission.

Photos stay in private TRAIN quarantine, including all flagged uploads. A photo must be separately cleared for downstream use or publication. Use the existing writer withdrawal receipt and operator purge path to remove quarantine photos if a writer withdraws. Leave manifest and consent records with project operators.
