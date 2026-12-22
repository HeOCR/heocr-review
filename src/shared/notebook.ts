export const NOTEBOOK_API = "/api/notebook";
export const notebookCode = /^NB-[0-9A-F]{12}$/;
export const NOTEBOOK_MAX_BYTES = 6 * 1024 * 1024;

export type Labels = { he: string; en: string };
export type GenreChoice = { id: string; title: Labels };
/** sheetsFirst: this writer still has sheets of their own waiting on the adult page. */
export interface NotebookChoices { catalogSha256: string; choices: GenreChoice[]; sheetsFirst: boolean }
export interface NotebookPrompt {
  page_id: string;
  genre: string;
  title: string;
  author: string;
  lines: string[];
  source: Record<string, unknown>;
}

export interface NotebookPage extends NotebookPrompt {
  code: string;
  catalogSha256: string;
  mode: "notebook" | "print";
}

export type NotebookFlag = "line_count_mismatch" | "line_count_unavailable";

export interface NotebookUpload {
  code: string;
  flag: NotebookFlag | null;
}

export function notebookLineFlag(expected: number, detected: number | null): NotebookFlag | null {
  if (detected === null) return "line_count_unavailable";
  return Math.abs(detected - expected) > Math.max(4, Math.ceil(expected * .15)) ? "line_count_mismatch" : null;
}

/** Approximate text bands in an upright thumbnail. Full-width dark rules are ignored. */
export function estimateNotebookLines(rgba: Uint8ClampedArray, width: number, height: number): number | null {
  if (width < 32 || height < 120 || rgba.length !== width * height * 4) return null;
  const left = Math.ceil(width * .08), right = width - left, span = right - left;
  const gap = Math.max(2, Math.floor(height / 300));
  let count = 0, start = -1, last = -1;
  for (let y = Math.floor(height * .03); y < Math.ceil(height * .97); y++) {
    let ink = 0;
    for (let x = left; x < right; x++) {
      const i = (y * width + x) * 4;
      if (rgba[i]! * 3 + rgba[i + 1]! * 6 + rgba[i + 2]! < 1450) ink++;
    }
    if (ink < span * .025 || ink > span * .68) continue;
    if (y - last > gap || start < 0) {
      if (start >= 0 && last > start) count++;
      start = y;
    }
    last = y;
  }
  if (start >= 0 && last > start) count++;
  return count || null;
}
