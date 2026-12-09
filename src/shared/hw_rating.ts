/** Handwriting rating: the API shared by the Worker and the app (docs/runbooks/hw-rating.md). */

export type HwType = "pair" | "line" | "sheet";

/** A pair answer names the displayed slot (0 = A, shown first; 1 = B) or about the same. */
export const HW_SAME = 2;
export const HW_SCORES = [1, 2, 3, 4, 5] as const;

export interface HwSheetGrid {
  cols: number;
  rows: number;
  cells: number;
  /** One label per cell, in cell-index order. */
  labels: string[];
  /** Where cell 0 sits: top right (rtl, row by row leftwards) or top left (ltr). */
  order: "rtl" | "ltr";
}

/** The label index of the cell at (row, col) of a sheet, counted from the top left of the image. */
export function cellIndex(grid: Pick<HwSheetGrid, "cols" | "order">, row: number, col: number): number {
  return row * grid.cols + (grid.order === "rtl" ? grid.cols - 1 - col : col);
}

export interface HwTrial {
  step: number;
  revision: number;
  type: HwType;
  /** The target text shown above the image, when the task has one. */
  text: string | null;
  /** Same-origin image URLs in display order: two for a pair (A, B), one otherwise. */
  images: string[];
  /** For a pair: side by side, or stacked when the samples are wide lines. */
  layout: "side" | "stack";
  grid: HwSheetGrid | null;
}

export interface HwQueue {
  total: number;
  completed: number;
  /** Mean seconds per answered item (not skipped), or null before the first one. */
  avg_s: number | null;
  current: HwTrial | null;
  next: HwTrial | null;
  previous: { step: number; revision: number } | null;
}

export interface HwRoundSummary {
  id: string;
  title: string;
  status: "open" | "closed";
  total: number;
  completed: number;
  /** How many items each rater has done: counts only, never answers. */
  raters: { id: string; done: number }[];
}

export interface HwHome {
  rater: boolean;
  admin: boolean;
  self: string | null;
  rounds: HwRoundSummary[];
}

export interface HwAnswer {
  revision: number;
  latency_ms: number;
  /** Pair: 0 (A), 1 (B) or HW_SAME. */
  choice?: number;
  /** Line: readable as the text. */
  readable?: boolean;
  /** Line and sheet: 1–5. */
  realism?: number;
  /** Sheet: cell indexes of wrong or unnatural letters. */
  bad_cells?: number[];
  skip?: boolean;
  /** A broken image: bad crop, empty, or not the task's text. */
  broken?: boolean;
}

export interface HwInvite {
  url: string;
  expires_at: string;
}

export interface HwRosterEntry {
  id: string;
  added_at: string;
  answers: number;
}
