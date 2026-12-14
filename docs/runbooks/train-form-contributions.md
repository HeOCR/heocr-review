# Shakedia TRAIN form collection

The contributor app assigns one-page fictional forms to a private, pre-enrolled TRAIN roster. The writer signs in at `/app/#contributor`, completes the existing CC0 consent flow, and opens **Fill in sample forms**. The card presents a printable blank and the matching values. The writer copies only those values by hand, leaves the other fields empty, and uploads a JPEG or PNG photo or scan. The app requires the privacy confirmation and the exact reference digest. Captures enter the existing TRAIN quarantine and withdrawal flow.

## Build the starter pack

Use the renderer's original blank PDFs, blank-page field JSON, and authored values in `scan-fields.jsonl`. The preparation script reads the JSON only. It does not use the synthetic scan images or any evaluation assets. The starter pack uses layouts 1, 5 and 10 from each family. They fit on one page and need four to eight values. Signature and stamp fields stay blank. Every ID has an intentionally invalid check digit, and any phone value uses the fictional `000` prefix.

From a Python environment with `pypdf==6.6.2`, run:

```sh
python3 scripts/prepare-invented-forms.py "$FORMS_INV_OUTPUT" "$FORMS_INV_MANIFEST_SHA256" "$PRIVATE_STAGING_DIR"
```

The source manifest digest pins the blank packs, their field metadata, and the filled field JSON. The script verifies the page, wording and geometry match and writes one PDF and one reference JSON per selected leaf. `pack.json` records the immutable task entries, source page positions and asset digests. It also distinguishes the CC0 form and field content from the embedded font notices. Preserve the notices with the pack.

## Assign and activate

1. Compare writer identities privately against the registered FORMS-INV DEV and test pools before issuing assignments. Use pseudonyms and the existing organiser-verified guardian assignment or adult consent process for the named cohort. A writer can have a Shakedia assignment or a held-out assignment. The app rejects a TRAIN form plan that shares a writer account or writer ID with the active held-out plan. Keep the independent identity check for people using different accounts or collected outside the app.
2. After the exact wording is cleared for contributor use, upload `contributor-v1/sheets/` and `contributor-v1/form-references/` into the private TRAIN bucket under those same keys. Read the bytes back by SHA-256. Keep `pack.json` with the intake record; use its `entries[].task` values directly for assignments.
3. Prepare a `heocr.contributor.v1` manifest using the [contributor consent format](contributor-v1.md#private-manifest), the approved current CC0 copy, and the cleared TRAIN participants. Each writer's `tasks` contains their assigned `FORMS-INV` entries. Store the manifest in TRAIN R2 at `contributor-v1/train-forms/<sha256>.json` and verify its bytes. It is independent of the active handwriting signup pin and the private held-out form pin.
4. On the lead's production go, enable `CONTRIBUTOR_TRAIN_FORMS_CONFIG_SHA256` and `CONTRIBUTOR_APP_ENABLED=1` using the standard deploy script. Read back `/api/config`. Have an assigned volunteer confirm they see only their assigned blanks and values. An unset TRAIN form pin leaves the collection closed.

## Screen and hand off

Use the assigned values as the field references. Screen each upload privately for incidental personal details, the correct sheet and legible exact copying, with retakes for deviations. There is no annotation queue. Keep only consented, screened captures with the worksheet, reference and capture digests. Pass the approved copies through the existing TRAIN CLEAN intake and honor withdrawal requests before handing off an eligible capture. Keep captures private until the separate release decision.
