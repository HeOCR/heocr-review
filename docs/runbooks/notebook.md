# Handwriting contributions

Adults open `/write/notebook` or `/write/print` (also `/write`), optionally with `?lang=en`. Google and GitHub use the shared adult CC0 consent. Selecting a genre opens a notebook page. The next-page button and every new PDF request draw again. Printing supports one sheet or the existing 2, 5, 10, 15, 20 and 30 sheet sizes. Each assignment gives a numbered reference and a separate ruled A4 sheet, both with the same code, author and title. Capture only the ruled sheet as a JPEG or PNG, one file per code. Always use the original sign-in method.

## Admit and enable

1. Require the independent admission of the exact real-text TRAIN catalog. The admission covers prompts only. Keep version 1 catalogs, old static packs and old assignment records for historical intake reconciliation only. No legacy prompt or worksheet is a fallback.
2. Run `npx tsx scripts/prepare-notebook-v2.ts catalog.json admission.json output` locally with an empty output directory. The input contract is covered by `test/node/notebook-v2.test.ts`. The admission names the full catalog byte SHA-256, the source commit, `scope=writer_prompt_catalog_only` and `origin=train_pd`. Reject a mismatch before staging. Keep the actual independent record with its custodian.
3. Copy the generated subtree to the same keys in the private `TRAIN_CAPTURE_MEDIA` bucket. Read back every object and compare the full hash with its basename. The admission binding covers the original receipt hash, manifest and index. The index points to hash-checked blocks of at most 32 pages. Only index metadata and selected blocks are loaded per request.
4. Use the reported `manifest_sha256` for `NOTEBOOK_CATALOG_SHA256` and `admission_sha256` for `NOTEBOOK_ADMISSION_SHA256` in the mode-600 secrets file. Preserve other entries. Deploy the merged revision only with `npx tsx scripts/deploy.ts production --yes-production`. Verify production config and both languages, including five fresh pages per genre and mixed, source credits and distinct IDs. Use an authorized test identity, never a contributor account.
5. To halt new assignments remove the pins and redeploy. Never restore a retired catalog as a fallback.

## Assignment semantics

The Worker draws without replacement from unseen IDs in the requested genre, or the union for mixed. All pages in a PDF are assigned together before rendering. D1 enforces uniqueness for `(writer_id, page_id)` across devices, modes and catalog revisions. If too few pages remain, the request returns `409 notebook_exhausted` without issuing a partial pack. Explicit code lookup lets the owner resume an assignment on a different device. This does not draw a new page. A new writer pseudonym has its own history.

## Read back an intake

`notebook_pages` stores `code`, `page_id`, `writer_id`, and the exact UTF-8 `manifest_json`. Its `page.lines` array is in screen and notebook order. The manifest identifies the source, catalog and admission, and snapshots the writer’s consent version, digest, language and acceptance time. It includes no provider identity. Join `contributor_enrolments` on `writer_id` and require `split='train'`, `open_contribution=1` and `withdrawn_at IS NULL` when preparing a TRAIN intake.

The submitted JPEG is at `contributor-v1/quarantine/<writer_id>/notebook/<code>.jpg`. Check the server-bound `page_id`, `mode`, `genre` and `screening=pending` metadata. Hash the original `manifest_json` bytes and compare to the R2 `manifestSha256` metadata. Verify the photo against the recorded `sha256`. The browser estimates line bands on the upright image. The server flags an unavailable estimate or a difference greater than the larger of four lines and 15% of the expected count rounded up. The estimate is supplied by the browser and helps prioritize review. Check the written code, actual line count, exact text alignment and privacy on the stored pixels, including on unflagged pages, before calling anything CLEAN. The written code occupies a header outside the transcript. Confirm any roster matches across sign-in providers before TRAIN admission.

Photos stay in private TRAIN quarantine, including all flagged uploads. A photo must be separately cleared for downstream use or publication. Use the existing writer withdrawal receipt and operator purge path to remove quarantine photos if a writer withdraws. Leave manifest and consent records with project operators.
