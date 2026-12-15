export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** The separately provisioned bucket has no public URL or custom domain. */
  RESTRICTED_REFERENCE_MEDIA?: R2Bucket;
  /** Secret: exact reviewer pseudonym for the private reference queue. */
  RESTRICTED_REFERENCE_REVIEWER_ID?: string;
  /** "1" turns on reference correction (docs/runbooks/ref-correct.md), for RESTRICTED_REFERENCE_REVIEWER_ID only. */
  REF_CORRECT_ENABLED?: string;
  /** "1" turns on the private handwriting rating (docs/runbooks/hw-rating.md). Images live in RESTRICTED_REFERENCE_MEDIA. */
  HW_RATING_ENABLED?: string;
  OPEN_CONTRIBUTION_ENABLED?: string;
  OPEN_INTAKE_CONFIG_SHA256?: string;
  OPEN_INTAKE_ADMISSION_SHA256?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_CLIENT_SECRET_SHA256?: string;
  NOTEBOOK_CATALOG_SHA256?: string;
  NOTEBOOK_ADMISSION_SHA256?: string;
  /** "1": non-admins get only the handwriting rating; every other task is hidden and refused (admins.ts hwOnly). */
  RATERS_HW_ONLY?: string;
  /** Set only after lead approval and private eval registration. */
  REGISTERED_CAPTURE_ENABLED?: string;
  REGISTERED_CAPTURE_ROSTER_SHA256?: string;
  /** Private TRAIN capture storage. Never bind this to the restricted eval bucket. */
  TRAIN_CAPTURE_MEDIA?: R2Bucket;
  /** Closed held-out handwriting (HW-1 TEST): every /contribute upload of a W- package goes here, never to training.
   * The Worker writes here and lists metadata for the operator; it never reads or serves a file. */
  SEALED_HANDWRITING_MEDIA?: R2Bucket;
  /** PH1 collection uses a private R2 prefix and a dedicated, export-only verifier. */
  PH1_CAPTURE_ENABLED?: string;
  PH1_EVENT_CODE_SHA256?: string;
  PH1_CONSENT?: string;
  PH1_OPERATOR_SHA256?: string;
  PH2_CAPTURE_ENABLED?: string;
  PH2_EVENT_CODE_SHA256?: string;
  PH2_OPERATOR_SHA256?: string;
  /** JSON: event, opens_at, closes_at, cap and the approved consent {version, text:{he,en}}. */
  PH2_CONFIG?: string;
  /** The public contribution event (/contribute): JSON event, daily_cap, per_code_daily, consent {version, text}, adult {he, en}. */
  CONTRIB_CONFIG?: string;
  /** SHA-256 of the admitted public print pack registry in private TRAIN storage. */
  CONTRIB_PACKS_SHA256?: string;
  /** "1" opens /contribute to everyone. Without it only a visitor with the preview key gets in. */
  CONTRIB_ENABLED?: string;
  CONTRIB_PREVIEW_SHA256?: string;
  CONTRIB_OPERATOR_SHA256?: string;
  /** Optional: Cloudflare's rate limiting binding, per client address, on top of the isolate's own counts. */
  CONTRIB_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  /** Public adult handwriting cohort (amendments 10 and 10B). Both flags are unset by default. */
  PUBLIC_HW_ENABLED?: string;
  PUBLIC_HW_ISSUING?: string;
  PUBLIC_HW_KEY?: string;
  PUBLIC_HW_PRIMARY_SHA256?: string;
  PUBLIC_HW_AUDIT_SHA256?: string;
  PUBLIC_HW_INTAKE_SHA256?: string;
  PUBLIC_HW_COVERS?: R2Bucket;
  PUBLIC_HW_STAGING?: R2Bucket;
  CONTRIBUTOR_APP_ENABLED?: string;
  CONTRIBUTOR_CONFIG_SHA256?: string;
  CONTRIBUTOR_HANDWRITING_CONFIG_SHA256?: string;
  /** Pinned private forms plan in CONTRIBUTOR_EVAL_MEDIA. Absent = no held-out form intake. */
  CONTRIBUTOR_HELDOUT_FORMS_CONFIG_SHA256?: string;
  /** Pinned Shakedia TRAIN forms plan in TRAIN_CAPTURE_MEDIA. Absent = no Shakedia form intake. */
  CONTRIBUTOR_TRAIN_FORMS_CONFIG_SHA256?: string;
  /** Pinned family-staff plan (allocation amendment 6), stored in CONTRIBUTOR_DEV_MEDIA. Absent = that cohort is off. */
  CONTRIBUTOR_FAMILY_STAFF_CONFIG_SHA256?: string;
  CONTRIBUTOR_ROSTER_REVIEWER_ID?: string;
  /** Secret: SHA-256 verifier for the dedicated roster bearer. */
  CONTRIBUTOR_ROSTER_TOKEN_SHA256?: string;
  /** Optional and separately provisioned for non-TRAIN writer assignments. */
  CONTRIBUTOR_DEV_MEDIA?: R2Bucket;
  CONTRIBUTOR_EVAL_MEDIA?: R2Bucket;
  TRAIN_CAPTURE_ENABLED?: string;
  TRAIN_CAPTURE_ROSTER_SHA256?: string;
  FM01_CAPTURE_ENABLED?: string;
  FM01_CAPTURE_ROSTER_SHA256?: string;
  FM01_G_CAPTURE_ENABLED?: string;
  FM01_G_CAPTURE_ROSTER_SHA256?: string;
  /** "production" | "development". Only "development" (from .dev.vars) can enable the dev sign-in. */
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID?: string;
  /** Secret: signs session cookies. Rotating it signs everyone out. */
  SESSION_SECRET?: string;
  /** HMAC key for handwriting payment codes (amendment 3b); never logged or exported. Unset = no payment codes. */
  CONTRIBUTOR_PAYMENT_CODE_SECRET?: string;
  /** Secret: keys the reviewer pseudonym. Never rotate it, or every reviewer gets a new id. */
  REVIEWER_ID_SECRET?: string;
  /** Secret or var: comma-separated reviewer ids (rv_...) that may see progress and export. */
  ADMIN_REVIEWER_IDS?: string;
  /**
   * "1" switches on volunteer line review (task type line_consensus). Production sets it at the launch
   * (docs/runbooks/volunteer-launch.md); a local Worker sets it in .dev.vars.
   */
  CONSENSUS_ENABLED?: string;
  /** Enables the admin-only synthetic realism queue. */
  SYNTH_REALISM_ENABLED?: string;
  /** Explicit activation of private pairwise realism ranking. */
  REALISM_RANKING_ENABLED?: string;
  PAGE_SWEEP_ENABLED?: string;
  /** JSON map of private issuer draft batch IDs to ratified projection SHA-256 pins. */
  RATIFIED_ISSUER_SWEEP_PINS?: string;
  /** Dedicated intake bindings. Production configuration is provisioned only at approved launch. */
  HANDWRITING_INTAKE_ENABLED?: string;
  HANDWRITING_DB?: D1Database;
  HANDWRITING_MEDIA?: R2Bucket;
  HANDWRITING_CONTROL?: R2Bucket;
  HANDWRITING_KEY?: string;
  /** .dev.vars only. */
  DEV_AUTH_BYPASS?: string;
}
