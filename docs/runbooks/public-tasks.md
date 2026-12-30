# Public volunteer tasks

The Tasks tab lists quick choices before tasks that need typing. Estimates cover a short batch. The shared total counts distinct public lines with valid responses in the reading queues and the admitted print tasks. Controls, skips and private assignments are excluded. The card illustrations use retired examples or invented text. Assigned corrections and batches appear only for authorized accounts. The question mark opens the typing guide without leaving a draft. Administration and Settings are in the administrator account menu.

## Practice without an account

Migration `0073` permanently excludes five public-domain print examples from both task queues, including after a round is reopened. Do not reuse these images as checks. The original import and historical votes remain intact. Only the fixed trial can return these readings and their answers before sign-in. The trial endpoint verifies the public TRAIN admission and image hashes. Withdrawing the round disables the trial on the next load and leaves ordinary sign-in available. No trial answers, sessions or conversion statistics are collected. Live tasks still require sign-in and current adult CC0 consent.

## Admission and operation

Use a new manifest for every refill. Rounds are public by default, including owner rounds. Screen each item before admitting it. Exclude materials whose licences forbid redistribution. Remove or mask affected items and obtain approval for the exact resulting manifest. Never reuse protected asset keys. Only TRAIN is eligible. Keep DEV, TEST, sealed material and identifying details out of every public stream, including controls and owner rounds. For CC BY include the work, author, source, licence URL and modifications in the visible attribution. Keep the manifests private because they contain the control key.

1. Prepare a directory with a UTF-8 `manifest.json` and `images/<sha256>.png`. The schema is `heocr.public_tasks.v1`, with `session_id`, `split: train`, `privacy: no_identities`, source and licence in `source`, and an `items` array. Each item has a kind, origin and ordered image digests. Use two images for a pair. Supply reference and OCR readings in `prompt` and `variant` for corrections, only `prompt` for verification, and neither for transcription. Include separate, unambiguous yes/no verification controls with a `gold` answer. A screened subset of an existing rating uses the shared controls. Set its original session ID and `rating_manifest_sha256`, and supply each item's original trial `positions`. D1 verifies the session, split, trial kind and image digests at publication. Use `origin: cc_by` and an `attribution` field for CC BY items.
2. Obtain independent admission through the lead for the exact manifest and every image. The `heocr.public_round_admission.v1` record binds `session_id`, `manifest_sha256` and a map `items` keyed by image digest, with matching `sha256` and `origin` for every image. Verify both pins against the admission record. A dry run alone never authorizes publication.
3. Run the command below with the approved pins. After the reviewed Worker and migration are deployed, repeat with `--target production --yes-production --open` in place of `--dry-run` only for an authorized launch. Publication defaults on. Use `--stage` for a preflight import with visibility off. An admission pin is required for serving even if the flag is on. The uploader checks the D1 write budget and verifies each stored object by full digest before D1 activation.

```sh
npx tsx scripts/import-public-tasks.ts --bundle "$DIR" --manifest-sha256 "$MANIFEST_SHA" \
  --admission "$RECEIPT" --admission-sha256 "$RECEIPT_SHA" --dry-run
```

Migration 0056 withdraws pre-existing DEV flags and rejects reactivation. Private assignments stay separate. Check `/api/public-tasks` and `/app/#tasks` in both languages. To withdraw a round, set its `public` flag to zero in D1. Re-enable a staged round only after verifying the exact admission and bundle. Never replace items in place.

## Queue and quality

Keep four or more kinds above 200 distinct undecided items. The next draw automatically pulls from admitted reserves as items settle. An hourly low-reserve warning fires when fewer than four kinds have 250 left. Prepare the next admitted manifests at that point. Neither hidden controls nor completed work count toward the floor.

**One label per item comes first** (owner, 2026-12-25: full coverage with one labeller is enough). In every task, an item that has a label is offered to someone else only once every item of that task has one. A task is a kind across its open rounds, with the plenary lines apart; "Pick 1 of 4" and the complete-lines pages follow the same rule. A skip is not a label. The counts on the cards show what is open in the current pass. An answer to an item that was drawn before someone else labelled it is still kept. Known-answer checks are not labelling work: each one returns only after all of them were used.

**Close a finished task.** When an owner no longer needs one kind of a round, close that kind. Votes, exports, the round's other kinds and its checks stay. `--reopen` undoes it.

```sh
npx tsx scripts/close-public-task.ts --round "$ROUND" --kind "$KIND" --reason "$WHY" --target production --yes-production
```

Two identical answers close an item. A disagreement takes a third vote. Three different answers require operator review. Skips do not count. Pair votes use the original manifest order after undoing the randomized display order. A hidden verification check is interleaved once per ten draws while unseen controls remain. The operator binds only the confirmed owner pseudonym in `review_owner_accounts`. Admin privileges alone never confer owner status. Use the internal D1 view `public_task_export` for pseudonymous votes, owner tags, split, allowed use, original trial positions, the dropped flag, consensus and control matches. Exclude dropped raters and controls from downstream training. Screen free text before reuse. No export endpoint is public.

## Blind letters and synthetic line ratings

Import an exactly admitted, synthetic TRAIN rating manifest using `scripts/import-hw-rating.ts`. The importer builds the stream from the same verified PNG bytes, with a single entry per image linked to all original trial positions. It verifies the uploaded bundle and both records before activation. No additional subset import is needed. A direct task manifest cannot supply a blind answer key.

The anonymous task list advertises `#task/letter` and `#task/handwriting`, with round-specific links for active sets. Each uses the existing ten-item stream and consent. A blind letter requires a chosen character or unreadable, a 1–5 realism score and optional flags. Consensus compares character choices. Each volunteer’s realism score and flags remain available to the private rating export. Skips, controls and dropped raters stay out of the primary measures. Only synthetic verification controls are eligible during these draws. A protected rating imported with `--private` never creates stream entries.


## CC0 receipts and publication

Run `npx tsx scripts/export-public-labels.ts --stream tasks --round ROUND --out NEW_FILE` or select `--stream ratings` for admitted numeric ratings. The default target is local. Only the operator can select production with `--target production --yes-production`. No export endpoint is public. Use the public script for publication, never a private analysis file.

Only admitted public TRAIN rows with a valid receipt qualify. The importer checks that no identities are present. Controls, skips and dropped raters are excluded from the task dump. Do not release DEV, TEST, protected, sealed or identifying items. A reviewer must clear free text for personal details before adding its exact `(item,rater_id,answered_at)` to `public_text_clearance`. Editing or deleting the vote invalidates that clearance. No raw notes, source images or prompts enter the public file. Keep private analysis and any author credits for the underlying sources separate.

Use only a confirmed owner binding in `review_owner_accounts`. The [dedication](../licensing/owner-cc0-dedication.md) attaches to admitted synthetic, PD and CC0 task items. For older ratings, notes and paint crops, enter the exact round manifest hash and confirmed basis (`pd`, `cc0` or `own`) into `owner_cc0_material`. The `owner_cc0_ratings` view joins those records to past and future responses. The [original owner record](../decisions/2026-11-12-cc0.md) anchors the first account. The importer registers eligible single-origin manifests. Screened subsets register only the exact source positions linked by admission. The same material table supports verified correction manifest pins and exact proposal content hashes for legacy decisions. Check `owner_cc0_corrections` and `decision_consent` for those tags. A dedication does not make a round public. The account binding stays private.

Legacy `npm run export -- --batch BATCH --public` retains the consumer schema. The accompanying ledger carries the CC0 licence and consent version. This path refuses unknown or incompatible terms and requires an operator clearance in `public_batch_clearances`. Verify the complete private snapshot is redistributable TRAIN, screen every source and response for identities, and bind the exact digest reported by the command. Never approve a batch by its name alone. Any change to its inputs requires rechecking.

## Verify or correct a line

Use session IDs starting with `plenary-lines-` for the pilot and subsequent batches of public plenary transcript corrections. The hub links to `/app/#task/correct/plenary` only while the volunteer has outstanding lines. Anonymous discovery shows the aggregate remaining count. The correction screen presents a single cropped line, its transcript and an alternative OCR reading. The volunteer can confirm the transcript, select the reading, edit either or skip. The same consensus and CC0 rules apply as for other corrections.

Use the source custodian’s screened crop archive. Check the unit tags and the page split at source, and screen the image and both suggestions for identifying details. Never include a full page. Preserve the source row mapping privately with the manifest. Each non-control entry needs `kind: correct`, `reason: label_disagrees`, `origin: train_pd`, explicit `train` values for `split`, `unit_split` and `page_split`, `pmod_holdout: false`, a `tags` array free of that tag, and both `identity_free` and `crop_only` set to true. Only separate synthetic verification controls may accompany these entries. The exact admission procedure above covers the entire bundle, controls included.

### Plenary pilot and batch A

Use the corrected transcript archive for every new selection. The original archive supplies the PNGs. Both inputs stay in private storage. With Python 3.11 or later, prepare the source in a new private work directory.

```sh
umask 077
python3 -I scripts/prepare-plenary-labels.py \
  --images "$INPUT/plenary-label-disagrees-crops.tar" \
  --marks "$INPUT/plenary-label-disagrees-crops-marks.tar" \
  --output "$WORK/crops.jsonl"
```

The script checks both archive digests and all row mappings, then writes the corrected JSONL verbatim. Use its `doc_text` as the prompt, `id` as `source_row` and `crop_sha256` to select the original PNG. Keep ־ ״ ׳ – — and any pointing exactly as supplied. Keep this source file out of public bundles. Selection, privacy screening and admission still apply.

To check an existing selection, add `--check-manifest "$DIR/manifest.json"` and use a fresh output path. The check ignores synthetic verification controls and fails on stale prompts or changed crop mappings. It leaves manifests, admissions, task IDs and votes untouched. If a pending selection differs, rebuild it from the corrected input and obtain admission for the new digest before import.
