/** Handwriting realism rating: the API shared by the Worker and the app (docs/runbooks/hw-rating.md). */

export type HwUnit = "glyph" | "line";
export type HwKind = "pair" | "score";

/** A pair answer names the displayed slot (0 = first shown, 1 = second) or a tie. A score answer is 1–5. */
export const HW_TIE = 2;
export const HW_SCORES = [1, 2, 3, 4, 5] as const;

export interface HwTrial {
  position: number;
  revision: number;
  kind: HwKind;
  unit: HwUnit;
  /** What the sample is meant to show (a letter or a line's text), when the session provides it. */
  prompt: string | null;
  /** Same-origin image URLs in display order: one for a score, two for a pair. */
  images: string[];
}

export interface HwQueue {
  total: number;
  completed: number;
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
}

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
