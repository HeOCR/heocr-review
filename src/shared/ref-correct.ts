/**
 * Reference correction (docs/runbooks/ref-correct.md): one owner turns up to five readers' line-aligned outputs for a
 * private page into a reviewed reference. Shared by the import and export scripts, the Worker and the app.
 */

export const ROUND_SCHEMA = "heocr.ref_correct.round.v1";
export const READER_SCHEMA = "heocr.ref_correct.reader.v1";
export const REFERENCE_SCHEMA = "heocr.ref_correct.reference.v1";
export const MAX_READERS = 5;
export const MAX_LINES = 400;
export const MAX_TEXT = 4000;
/** Typed inside a line for a span that cannot be read. A whole unreadable line uses the line's mark instead. */
export const UNREADABLE_SPAN = "[?]";

export const ROUND_ID = /^[A-Za-z0-9._-]{1,100}$/;
export const PAGE_ID = /^[A-Za-z0-9._-]{1,60}$/;
export const READER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export type LineKind = "text" | "table";
/** agreed: at least two readers, all with the same text. numbers: their numbers, amounts or dates differ.
 * text: other differences. single: only one reader gave text, so there is nothing to compare. */
export type LineStatus = "agreed" | "numbers" | "text" | "single";
export type AnswerSource = "accepted" | "chip" | "edited" | "bulk";
export const ANSWER_SOURCES: readonly AnswerSource[] = ["accepted", "chip", "edited", "bulk"];

export interface ReaderInfo { id: string; label: string; version: string }
export type Box = [number, number, number, number];

export interface ReaderFile {
  schema: typeof READER_SCHEMA;
  page_id: string;
  image_sha256: string;
  reader: ReaderInfo;
  lines: { n: number; kind: LineKind; box: Box | null; text: string | null }[];
}

export interface RoundFile {
  schema: typeof ROUND_SCHEMA;
  round: string;
  title: string;
  pages: { page_id: string; image: string; image_sha256: string; readers: string[] }[];
}

/** One line as it is stored: every reader's text (in the page's reader order) and what the app proposes. */
export interface AnalysedLine {
  n: number;
  kind: LineKind;
  box: Box | null;
  variants: (string | null)[];
  proposed: string;
  status: LineStatus;
  /** 0–1, how far the most distant variant is from the proposal. */
  spread: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const plainText = (s: string) => !/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/.test(s);

export function validateRound(value: unknown): RoundFile {
  if (!isObject(value) || value.schema !== ROUND_SCHEMA) throw new Error(`round file must have schema ${ROUND_SCHEMA}`);
  const { round, title, pages } = value;
  if (typeof round !== "string" || !ROUND_ID.test(round)) throw new Error("round must match [A-Za-z0-9._-]{1,100}");
  if (typeof title !== "string" || !title.trim() || title.length > 200 || !plainText(title)) throw new Error("title must be 1–200 characters");
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > 500) throw new Error("pages must list 1–500 pages");
  const seen = new Set<string>();
  for (const [i, page] of pages.entries()) {
    const at = `pages[${i}]`;
    if (!isObject(page) || typeof page.page_id !== "string" || !PAGE_ID.test(page.page_id)) throw new Error(`${at}: page_id must match [A-Za-z0-9._-]{1,60}`);
    if (seen.has(page.page_id)) throw new Error(`${at}: page_id repeats`);
    seen.add(page.page_id);
    if (typeof page.image !== "string" || !page.image) throw new Error(`${at}: image path required`);
    if (typeof page.image_sha256 !== "string" || !SHA256.test(page.image_sha256)) throw new Error(`${at}: image_sha256 must be 64 hex`);
    if (!Array.isArray(page.readers) || page.readers.length < 1 || page.readers.length > MAX_READERS ||
        page.readers.some((r) => typeof r !== "string" || !r)) throw new Error(`${at}: readers must list 1–${MAX_READERS} reader files`);
  }
  return value as unknown as RoundFile;
}

export function validateReader(value: unknown, pageId: string, imageSha: string): ReaderFile {
  if (!isObject(value) || value.schema !== READER_SCHEMA) throw new Error(`reader file must have schema ${READER_SCHEMA}`);
  if (value.page_id !== pageId) throw new Error(`reader file is for page ${String(value.page_id)}, not ${pageId}`);
  if (value.image_sha256 !== imageSha) throw new Error(`reader file for ${pageId} read a different image`);
  const reader = value.reader;
  if (!isObject(reader) || typeof reader.id !== "string" || !READER_ID.test(reader.id) ||
      typeof reader.label !== "string" || !reader.label.trim() || reader.label.length > 40 ||
      typeof reader.version !== "string" || reader.version.length > 80) {
    throw new Error(`${pageId}: reader needs an id ([a-z0-9-], ≤40), a label (≤40) and a version (≤80)`);
  }
  const lines = value.lines;
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > MAX_LINES) throw new Error(`${pageId}/${reader.id}: lines must hold 1–${MAX_LINES} lines`);
  for (const [i, line] of lines.entries()) {
    const at = `${pageId}/${reader.id} line ${i + 1}`;
    if (!isObject(line) || line.n !== i + 1) throw new Error(`${at}: n must count 1, 2, 3… in reading order`);
    if (line.kind !== "text" && line.kind !== "table") throw new Error(`${at}: kind must be text or table`);
    const box = line.box;
    if (box !== null && (!Array.isArray(box) || box.length !== 4 || box.some((v) => typeof v !== "number" || !Number.isFinite(v) || v < 0) ||
        (box[2] as number) <= (box[0] as number) || (box[3] as number) <= (box[1] as number))) {
      throw new Error(`${at}: box must be null or [x0, y0, x1, y1] in image pixels`);
    }
    if (line.text !== null && (typeof line.text !== "string" || !line.text.trim() || line.text.length > MAX_TEXT || line.text.includes("\n") || !plainText(line.text))) {
      throw new Error(`${at}: text must be null (nothing read) or one non-empty line of at most ${MAX_TEXT} characters`);
    }
  }
  return value as unknown as ReaderFile;
}

/** NFC, single spaces, and table cells joined by " | ". */
export function normalize(text: string, kind: LineKind = "text"): string {
  const flat = text.normalize("NFC").replace(/\s+/gu, " ").trim();
  return kind === "table" ? flat.split("|").map((cell) => cell.trim()).join(" | ") : flat;
}

/** Numbers, amounts and dates as printed (digits with their inner separators), in order. */
export function numberTokens(text: string): string[] {
  return text.normalize("NFKC").match(/\d+(?:[.,/:-]\d+)*/gu) ?? [];
}

function distance(a: string, b: string): number {
  const x = Array.from(a), y = Array.from(b);
  if (!x.length || !y.length) return Math.max(x.length, y.length);
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const row = [i];
    for (let j = 1; j <= y.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[y.length]!;
}

/** The proposal is the text most readers gave; a tie goes to the reader listed first. */
export function analyseLine(n: number, kind: LineKind, box: Box | null, texts: (string | null)[]): AnalysedLine {
  const variants = texts.map((text) => (text === null ? null : normalize(text, kind)));
  const given = variants.filter((v): v is string => v !== null);
  const counts = new Map<string, number>();
  for (const v of given) counts.set(v, (counts.get(v) ?? 0) + 1);
  let proposed = "";
  let best = 0;
  for (const v of given) {
    const c = counts.get(v)!;
    if (c > best) [proposed, best] = [v, c];
  }
  const spread = given.length ? Math.max(0, ...variants.map((v) => {
    const other = v ?? "";
    return distance(proposed, other) / Math.max(1, Array.from(proposed).length, Array.from(other).length);
  })) : 0;
  let status: LineStatus;
  if (variants.length <= 1 || !given.length) status = "single";
  else if (counts.size === 1 && given.length === variants.length) status = "agreed";
  else if (new Set(variants.map((v) => numberTokens(v ?? "").join(" "))).size > 1) status = "numbers";
  else status = given.length === 1 ? "single" : "text";
  return { n, kind, box, variants, proposed, status, spread: Math.round(spread * 1000) / 1000 };
}

/** Lines of one page from its reader files, which must agree on the line count and kinds. */
export function analysePage(readers: ReaderFile[]): { readers: ReaderInfo[]; lines: AnalysedLine[] } {
  const [anchor] = readers;
  if (!anchor) throw new Error("a page needs at least one reader");
  const ids = new Set<string>();
  for (const r of readers) {
    if (ids.has(r.reader.id)) throw new Error(`${anchor.page_id}: reader ${r.reader.id} appears twice`);
    ids.add(r.reader.id);
    if (r.lines.length !== anchor.lines.length || r.lines.some((l, i) => l.kind !== anchor.lines[i]!.kind)) {
      throw new Error(`${anchor.page_id}: ${r.reader.id} is not line-aligned with ${anchor.reader.id} (line count or kinds differ)`);
    }
  }
  const lines = anchor.lines.map((line, i) =>
    analyseLine(line.n, line.kind, line.box, readers.map((r) => r.lines[i]!.text)));
  return { readers: readers.map((r) => ({ id: r.reader.id, label: r.reader.label, version: r.reader.version })), lines };
}

/** A page or line marked as Arabic needs no Hebrew answer and stays out of the Hebrew reference. */
export type Language = "ara";
export const isLanguage = (value: unknown): value is Language | null => value === null || value === "ara";

/** The order to work in: lines whose numbers disagree, then other disagreements, then lone readings, then agreement. */
export const STATUS_RANK: Record<LineStatus, number> = { numbers: 0, text: 1, single: 2, agreed: 3 };

// ---- API shapes ----

export interface RcAnswer { text: string; unreadable: boolean; source: AnswerSource; revision: number }
export interface RcLine extends AnalysedLine {
  answer: RcAnswer | null; language: Language | null;
  /** The readers invented this line: it is not on the page. Done, and adds no text; a saved answer is kept but ignored. */
  notOnPage: boolean;
}
export interface RcRoundSummary { id: string; title: string; status: "open" | "closed"; pages: number; lines: number; reviewed: number }
export interface RcPageSummary {
  pageId: string; position: number; lines: number; reviewed: number;
  numberMismatches: number; textMismatches: number; agreed: number; agreedOpen: number;
  /** "ara" when the whole page is marked as Arabic; then every line counts as done. */
  language: Language | null; arabicLines: number; notOnPageLines: number;
}
export interface RcRound { round: RcRoundSummary; pages: RcPageSummary[] }
export interface RcPage {
  round: { id: string; title: string; status: "open" | "closed" };
  page: { pageId: string; width: number; height: number; imageSha256: string; readers: ReaderInfo[]; language: Language | null };
  lines: RcLine[];
  next: string | null;
}

/** Pages with lines left come first (a line is done when answered or marked Arabic), the most number, amount and date disagreements first. */
export function pageQueue(pages: RcPageSummary[]): RcPageSummary[] {
  return [...pages].sort((a, b) =>
    Number(a.reviewed === a.lines) - Number(b.reviewed === b.lines) ||
    b.numberMismatches - a.numberMismatches || b.textMismatches - a.textMismatches || a.position - b.position);
}

// ---- Export ----

export interface ExportPage {
  round_id: string; page_id: string; image_sha256: string; width: number; height: number; readers_json: string;
  language?: string | null;
}
export interface ExportLine {
  page_id: string; n: number; kind: LineKind; box_json: string | null; status: LineStatus;
  text: string | null; unreadable: number | null; source: AnswerSource | null; saved_at: number | null;
  language?: string | null; not_on_page?: number | null;
}

/**
 * A reviewed reference for one page. Unreviewed lines keep text null; an empty answer removes the line from `text`.
 * Lines marked Arabic (or on a page marked Arabic) are kept in `lines` with language "ara" and left out of `text`; a
 * page marked Arabic has language "ara", hebrew_reference false and text null. Lines marked not on the page are kept
 * with not_on_page true and their saved text, and add nothing to `text`.
 */
export function referenceFile(page: ExportPage, lines: ExportLine[], exportedAt: string) {
  const arabicPage = page.language === "ara";
  const own = lines.filter((l) => l.page_id === page.page_id).sort((a, b) => a.n - b.n);
  const arabic = (l: ExportLine) => arabicPage || l.language === "ara";
  const reviewed = own.filter((l) => l.source !== null);
  const count = (source: AnswerSource) => reviewed.filter((l) => l.source === source).length;
  const absent = (l: ExportLine) => l.not_on_page === 1;
  const hebrew = reviewed.filter((l) => !arabic(l) && !absent(l));
  const kept = hebrew.filter((l) => l.unreadable === 1 || (l.text ?? "").trim() !== "");
  return {
    schema: REFERENCE_SCHEMA,
    round: page.round_id,
    page_id: page.page_id,
    image_sha256: page.image_sha256,
    width: page.width,
    height: page.height,
    reviewer: "owner",
    readers: JSON.parse(page.readers_json) as ReaderInfo[],
    language: arabicPage ? "ara" : "heb",
    hebrew_reference: !arabicPage,
    complete: own.length > 0 && own.every((l) => l.source !== null || arabic(l) || absent(l)),
    exported_at: exportedAt,
    last_saved_at: reviewed.length ? new Date(Math.max(...reviewed.map((l) => l.saved_at ?? 0))).toISOString() : null,
    coverage: {
      lines: own.length, reviewed: reviewed.length, edited: count("edited"), chip: count("chip"), accepted: count("accepted"),
      bulk: count("bulk"), unreadable: hebrew.filter((l) => l.unreadable === 1).length, removed: hebrew.length - kept.length,
      arabic: own.filter(arabic).length, not_on_page: own.filter(absent).length,
      disagreed: own.filter((l) => l.status === "numbers" || l.status === "text").length,
    },
    lines: own.map((l) => ({
      n: l.n, kind: l.kind, box: l.box_json ? (JSON.parse(l.box_json) as Box) : null, status: l.status,
      text: l.source === null ? null : l.text, unreadable: l.unreadable === 1, source: l.source,
      language: arabic(l) ? "ara" : null, not_on_page: absent(l),
    })),
    text: arabicPage ? null : kept.map((l) => (l.unreadable === 1 ? UNREADABLE_SPAN : l.text!)).join("\n"),
  };
}
