/** Handwriting realism rating: the API shared by the Worker and the app (docs/runbooks/hw-rating.md). */

export type HwUnit = "glyph" | "line";
export type HwKind = "pair" | "score";
export const OCR_REVIEW_MODES = ["pointed", "error_triage", "draft_check", "pointed_compare"] as const;
export type OcrReviewMode = (typeof OCR_REVIEW_MODES)[number];
export type HwMode = "rating" | "paint" | OcrReviewMode;

/** Choice order is also the stored numeric value. Keep stable for existing answers. */
export const OCR_REVIEW_CHOICES = {
  pointed: ["correct", "wrong"],
  error_triage: ["points", "final_letters", "order", "punctuation", "missing_line", "other", "reference_wrong"],
  /** The draft (the trial's reference) is right; it is wrong (an optional typed fix goes with it); HeOCR's reading is right. */
  draft_check: ["correct", "wrong", "reference_wrong"],
  /** Our pointing (the prompt) against Dicta Nakdan's pointing of the same letters (the reference). */
  pointed_compare: ["ours", "dicta", "both_wrong", "unsure"],
} as const;
export const OCR_REFERENCE_WRONG = OCR_REVIEW_CHOICES.error_triage.indexOf("reference_wrong");
/** The choice index that records "HeOCR is right, the reference (or draft) is wrong" in a mode, or -1. */
export const referenceWrongIndex = (mode: OcrReviewMode): number => (OCR_REVIEW_CHOICES[mode] as readonly string[]).indexOf("reference_wrong");
/** In a draft check, the choice a typed fix may go with. */
export const DRAFT_WRONG = OCR_REVIEW_CHOICES.draft_check.indexOf("wrong");
/** The modes that take a typed fix, and the one choice a fix may go with in each. */
export const FIX_CHOICE: Partial<Record<OcrReviewMode, number>> = {
  draft_check: DRAFT_WRONG,
  pointed_compare: OCR_REVIEW_CHOICES.pointed_compare.indexOf("both_wrong"),
};
export const HW_FIX_MAX_LENGTH = 300;
export const HW_NOTE_MAX_LENGTH = 2000;

/** A pair answer names the displayed slot (0 = first shown, 1 = second) or a tie. A score answer is 1–5. */
export const HW_TIE = 2;
export const HW_SCORES = [1, 2, 3, 4, 5] as const;

/** An invited rater gets this many consecutive trials at a time; admins rate whole rounds. */
export const HW_BATCH_SIZE = 40;

export interface HwTrial {
  position: number;
  revision: number;
  kind: HwKind;
  unit: HwUnit;
  /** What the sample is meant to show (a letter or a line's text), when the session provides it. */
  prompt: string | null;
  review?: { mode: OcrReviewMode; reference: string | null; note?: string | null; fix?: string | null };
  paint?: { width: number; height: number; text: string | null };
  /** A note on a handwriting rating trial, omitted when the round has notes disabled. */
  note?: string | null;
  /** Same-origin image URLs in display order: one for a score, two for a pair. */
  images: string[];
}

export interface HwQueue {
  /** Trials in this queue: the whole round for an admin, the batch for an invited rater. */
  total: number;
  completed: number;
  /** The batch number for an invited rater, null for an admin's whole round. */
  batch: number | null;
  current: HwTrial | null;
  next: HwTrial | null;
  previous: { position: number; revision: number } | null;
}

export interface HwSessionSummary {
  id: string;
  title: string;
  status: "open" | "closed";
  total: number;
  completed: number;
}

export interface HwHome {
  rater: boolean;
  admin: boolean;
  sessions: HwSessionSummary[];
}

export interface HwAnswer {
  revision: number;
  latency_ms: number;
  /** Pair: 0, 1 or HW_TIE. Score: 1–5. Omitted with skip. */
  value?: number;
  skip?: boolean;
  /** A broken sample: wrong letter or text, unreadable, or a bad crop. */
  flag?: boolean;
  /** Why the sample is broken, one tap after the flag. Only with flag. */
  flag_reason?: HwFlagReason;
}

/** The reasons a rater can give for a flag, in the order the app shows them (keys 1–5). */
export const HW_FLAG_REASONS = ["broken_letter", "blob", "stray_marks", "digits", "other"] as const;
export type HwFlagReason = (typeof HW_FLAG_REASONS)[number];

export interface HwInvite {
  url: string;
  expires_at: string;
  /** How many different raters the link admits. */
  max_uses: number;
}

export interface HwRosterEntry {
  id: string;
  added_at: string;
  answers: number;
}

/** POST /api/hw-rating/batch: an invited rater's current batch, or session null when nothing is left to rate. */
export interface HwBatch {
  session: string | null;
  total: number;
  completed: number;
}
