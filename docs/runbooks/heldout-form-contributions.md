# Private form contributor round

This round collects handwriting on real blank forms for DEV and held-out evaluation. Eval owns the split, form versions and reference labels. The contributor app gives each assigned adult writer the exact blank PDF and fictional values, then stores their completed photo privately. The invented training worksheets use the regular TRAIN contributor plan.

## Prepare the round

1. Eval pins the roster, blank versions and source families separately for DEV and test. Register at least eight adult writers total, with writers in both splits and no writer in both. Compare the roster privately against all TRAIN contributor lists, including the invented Shakedia form round and any out-of-app collection. Exclude any match before assigning pages. Check template and source overlap across the two splits and TRAIN. Use fresh writer IDs and sign-in pseudonyms. Record the issuer URL, retrieval date, exact PDF SHA-256 and source-specific licence or permission for private distribution to the assigned contributors. The [data.gov.il terms](https://data.gov.il/terms-of-use) apply to datasets on that portal, so use the terms or permission for each form itself.
2. Pair each blank with its `heocr.contributor.form_reference.v1` JSON, described in [contributor-v1.md](contributor-v1.md#private-manifest). Use only supplied fictional values and avoid fields that would invite a real identifier, signature, stamp, medical detail or contact. Check the field labels against the blank and pin the JSON bytes. The participant copies those values, photographs the filled sheet and uploads it to HeOCR Review. The round consent should explain that this is an exercise and participants should never submit the worksheet to the issuing agency or add personal details.
3. Obtain approval for the exact bilingual private consent and privacy wording before activation. Review the cohort size, overlap check, rights and data handling with eval, and get the lead's production go. Keep rosters, values, sheets, captures, reference files and review notes in private custody, outside Git and public traffic.

## Configure and verify

Use the usual `heocr.contributor.v1` manifest with `policy.licence: "private_eval_only"`, the eval split digest and lead approval ID. Give each writer `ageBand: "18_plus"`, `guardianAccount: null`, a `dev` or `eval_open` split, and one or more tasks with this shape:

```json
{
  "id": "form-01",
  "kind": "form",
  "page": "PAGE-01",
  "pack": "FORMS-INV",
  "variant": "worksheet",
  "sheetSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "referenceSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

In each split's separate media bucket, put the PDF at `contributor-v1/sheets/<sheetSha256>.pdf` and the reference at `contributor-v1/form-references/<referenceSha256>.json`. Store the manifest at `contributor-v1/heldout-forms/<manifestSha256>.json` in `CONTRIBUTOR_EVAL_MEDIA`. The app rejects undersized or single-split plans, repeated writer accounts, and plans that share a writer with the active TRAIN manifest. Check eval's roster approval as well, since the app cannot identify writers from other collection channels. Leave the manifest pin unset until the launch is approved. Enable it with `CONTRIBUTOR_HELDOUT_FORMS_CONFIG_SHA256` through the production deploy script. The existing contributor sign-in uses `/app/#contributor`; share the link privately with the registered cohort only.

Rehearse with invented fixture assets in a local Worker. Confirm that an unassigned or unconsented account cannot see or download a worksheet, that each consented writer can read and upload only the assigned task, that uploads remain in the assigned bucket, and that each receipt records `private_eval_only`. Check the unaffected TRAIN worksheet and handwriting routes. After an approved production deploy, verify `/api/config` and published settings by the standard deploy runbook. The eval custodian verifies the exact production pins without using another person's account.

## Intake and close

Track only aggregate counts outside private custody: issued sheets, completed uploads, accepted pages and transcribed lines by split. Eval validates the uploaded sheet, confirms no personal details appear and verifies what was actually written against the supplied values. Treat omissions or deviations as a retake or a verified literal reference, never as the intended value. App operators hand the exact private storage pins and counts to eval, which retains the pages under restricted-eval custody and records the registration there. Do not copy captures, reference text or derivatives into a trainer or public dataset. Use the contributor withdrawal flow for any removal request. Close new enrolment and upload access by removing the plan pin after the intake window, and leave retained objects with their split custodian.

## Registered FORMS-INV real round

Read the authoritative `REGISTRATION.md` from the eval repository at its approved revision directly into the preparation command. The process expects the registration's full SHA-256 and checks each local PDF against the source family hash in its table. Download with `research-crawler/1.0` and keep the original PDF bytes and source readback in the private handoff. An archived public copy is usable when its PDF bytes match the registered family pin. Gov.il redistribution is on hold. Share the physical printouts and access to the private round only with the assigned writers.

```sh
command-reading-pinned-registration | npx tsx scripts/prepare-real-forms-round.ts \
  --registration-sha256 <approved-registration-sha256> \
  --blanks <private-blank-directory> --out <new-private-inventory-directory>
```

Name each original PDF `<two-digit-number>-<registered-family-id>.pdf`. Without `--allocation`, the command yields inventory and proposed DEV and test slots. It creates no runnable plan. Wait for eval's explicit statutory-form clearance before printing DEV copies or binding final assignments. Eval can move a family numbered 01–08 from DEV to test. Families 09–16 stay on test. Use the final eval-approved list to rebalance and cover all 16 families.

Supply `--allocation <private-approved-json>` after eval clears the identities, split, fictional values and exact bilingual private consent. The file uses schema `heocr.forms_inv.real_allocation.v1` and these fields:

| Field | Format |
| --- | --- |
| `registrationSha256`, `statutoryCheckSha256`, `leadGo` | Exact registration and statutory clearance hashes, plus the lead approval identifier |
| `testOnlyFamilies` | Array of numbers 1–8 moved to test by eval |
| `rosterCheckedAgainstTrain`, `rosterCheckedAgainstInventedForms` | Eval attestations for every writer, both true |
| `consent` | Approved `version`, `he` and `en` values |
| `writers` | Private `id`, `account`, `split` (`dev` or `eval_open`) and `families` |
| Family and physical page | Each family has a registered `number` and a `pages` array. Each physical page has a one-based PDF `number` and `fields`. |
| Field | One written line with `id`, `label`, `value` and `valueKind` (`text`, `id` or `phone`). Represent separate writing lines as separate fields. |

The builder binds the supplied values to immutable reference JSON and generates a separate printable values guide for each writer. ID fields require an invalid check digit, and phone fields use the fictional 000 prefix. The original multi-page PDF stays byte-identical. The app shows values and requests a single capture for the assigned PDF page. Use at least four distinct adult writers per split and two or three families per writer. Limit the planned lines to 250 per split. Stop when the accepted line count reaches the registered target. If a contributor deviates from the supplied reference, request a retake or exclude the capture. The supplied values are the reference source.

The `dev/` and `eval_open/` output trees map to the private DEV and eval Worker buckets, respectively. Upload their exact relative keys and verify their hashes after production approval. The manifest stays in the eval bucket. Keep its pin unset until the lead authorizes activation through the deploy script. The material in `guides/` and `eval-receipts.json` stays with eval. Eval joins the receipt index to private D1 submissions using writer and task ID, then reads the recorded object from the assigned split bucket. The private upload also records registration, family, physical page, split and reference hash in object metadata. Record pins and counts in restricted-eval. Captures, printed forms and value text stay in private custody.

Eval can generate the private custody pointers with `npx tsx scripts/export-real-forms-intake.ts --target production --yes-production --plan <eval-receipts.json> --plan-sha256 <assignment-index-sha256> --out <new-private-index.json>`. The exporter excludes withdrawn enrolments and verifies each capture's split and reference pin against the prepared assignments. Capture and reference bytes stay in their private buckets.
