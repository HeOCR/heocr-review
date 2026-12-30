# Open contribution

The public entry is `https://review.heocr.org/contribute`, which opens `/app/#open` when open contribution is enabled. Signed-out visitors can try five [retired examples](public-tasks.md) or go directly to sign-in. The trial runs locally after one download. It neither saves nor sends choices. The existing consent text precedes the sign-in buttons. After sign-in and any required acceptance, the app opens an available reading task. Signed-in visitors land directly on the task list. Print-and-scan upload links keep their package and language query parameters. Google and GitHub sign-in derive a pseudonym from the provider and its stable account identifier. GitHub uses OAuth authorization code with state and PKCE, requests no scopes, and uses only the numeric account ID. The Worker discards the OAuth token after reading that ID. The contribution receipt retains the pseudonym, language, exact copy hash, version and acceptance time. Adults sign in, accept the single CC0 consent screen and get any available admitted assignments. They can return at any time while a round is open. Existing private assignments and guardian pairing retain their original scope.

## Enable the app

Register the organization OAuth app with the callback `https://review.heocr.org/api/auth/github/callback`, and keep the Client ID and Secret in `~/.config/heocr/heocr-review-github.json` mode `600`. Use the keys `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. The deployment script combines the credentials with the Worker secrets for the deploy and removes the temporary file. Apply the D1 migration through `scripts/deploy.ts`.

After the lead gives the production go, run `npx tsx scripts/deploy.ts production --yes-production --open-contribution-approved-copy-sha256 <approved OPEN_CONSENT_DIGEST>`. This stores the enabled flag and exact consent pin in the production Worker secrets file for subsequent deploys. Bump `OPEN_CONSENT_VERSION` whenever the consent wording changes. Keep `RATERS_HW_ONLY=1` so the older review queues retain their restricted audience. Google is available at launch. The GitHub button appears after the credential file is present and a standard `npx tsx scripts/deploy.ts production --yes-production` succeeds. Read back `/api/config` for production, Google, open contribution and the expected GitHub status. Confirm the signed-out entry and the enabled sign-in methods with authorised accounts. The separately deployed heocr.org links point to the same public entry.

## Admit a rating or OCR-review round

Review rounds are public by default after exact admission, including owner rounds. Check pixels and context for personal details. Exclude benchmarks, sealed material, and anything whose licence forbids redistribution. Mask or skip unsafe items. Use [screened public tasks](public-tasks.md) to offer a safe subset of an existing round without exposing the originals. DEV contributions are labels only and must never be used for selection.

Give eval the existing manifest and exact digest. Ask for a UTF-8 admission record of this shape and record its separate SHA-256:

```json
{
  "schema": "heocr.public_round_admission.v1",
  "session_id": "example-train",
  "manifest_sha256": "<exact manifest SHA-256>",
  "items": {"line-01": {"sha256": "<exact image SHA-256>", "origin": "train_pd"}}
}
```

Use `synthetic`, `train_cc0`, `train_pd`, `dev_cc0`, `dev_pd`, or `cc_by`. For CC BY include visible `attribution` with the author, source, licence URL and any modifications in each applicable receipt entry. `items` must cover the whole imported manifest. After receiving eval's receipt from the lead, pass `--public-admission <file> --public-admission-sha256 <sha>` to `scripts/import-hw-rating.ts` with the ordinary bundle, manifest pin and target options. Dry-run first. Public ingest uses only the dedicated `public-contribution/rating/` namespace in TRAIN storage. It enables the per-round flag after the complete import. Use `--stage` to defer launch. Use `--private` only for an exception. The app rechecks the bytes against their pinned image hashes and has no protected-storage fallback for admitted rounds.

Start with an admitted rating, TRAIN `draft_check` for doubtful lines, or DEV `error_triage` round. Keep the comparable repeats within a batch where possible and count no more than 5% repeats per round. The export includes per-rater agreement on completed, unskipped repeats and the number of pairs behind each score. A rater's answers remain in the export with the rater's pseudonym and exclusion flag after an admin drops them. Assignment and answer endpoints use the existing per-user limits; consent and drop writes are idempotent, and there are no D1 counter writes per request. Check the available D1 budget before importing or launching a large cohort.

## Admit writing and form assignments

Stage only releasable TRAIN worksheets under `public-contribution/intake/sheets/<sha256>.pdf` in `TRAIN_CAPTURE_MEDIA`. Use the contributor v1 `handwriting` and `FORMS-INV` worksheet task shapes. Form references stay in TRAIN at `contributor-v1/form-references/<sha256>.json`. Prepare and verify the exact values first. Require eval admission of the entire plan, including every PDF and form reference, before setting its public flag and pins.

- The plan uses `schema: "heocr.open_intake.v1"`, `split: "TRAIN"`, `public: true` and `tasks: [...]`. Store it at `contributor-v1/open-intake/<sha256>.json` and set `OPEN_INTAKE_CONFIG_SHA256` to the exact hash.
- The eval receipt uses `schema: "heocr.public_intake_admission.v1"`, `manifest_sha256` for the exact plan, and `assets` mapping every worksheet and form reference hash to `synthetic`, `train_cc0` or `train_pd`. Store it at `contributor-v1/open-intake-admissions/<sha256>.json` and set `OPEN_INTAKE_ADMISSION_SHA256` to that receipt's hash.
- With `CONTRIBUTOR_APP_ENABLED=1`, the signed-in public contributor can start these assignments after the shared adult consent. Existing private contributor assignments remain separate. Uploads use the existing JPEG/PNG checks, privacy confirmation, TRAIN quarantine, and withdrawal flow. Screen and clear each captured page before any downstream or public release. Reconcile Shakedia contributors against the held-out writer roster before TRAIN admission, including anyone known to use multiple sign-in accounts.

Omit the enable flags and pins when a round has no reviewed release manifest. Close an open rating round with its normal status control and close open writing intake by removing the plan pin through the deployment script.
