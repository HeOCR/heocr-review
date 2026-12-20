/** Pick-one review: two readings of one line crop, choose A, Gemini or neither. One answer decides a line. */
export const PICK_CHOICES = ["A","Gemini","neither"] as const;
/** Confirm-mark rounds: one reading with its uncertain marks highlighted; "wrong" may carry the fixed line. */
export const CONFIRM_CHOICES = ["correct","wrong","unsure"] as const;
/** Type-the-line rounds: the crop and the best reading, prefilled; the person types the whole line. */
export const TYPE_CHOICES = ["submit","unreadable","not_one_line"] as const;
/** Pick 1 of 4: one of 3-4 candidate readings (o1..o4), none of them, or can't tell. Several people answer each item. */
export const CHOOSE_CHOICES = ["o1","o2","o3","o4","neither","unsure"] as const;
/** Answers that close a "choose" item: 3 per item, and up to 30 for a known-answer item (which tests the volunteers). */
export const CHOOSE_ANSWERS = 3;
export const CHOOSE_GOLD_ANSWERS = 30;
export const CHOOSE_CANDIDATE_MAX = 60;
export type PickKind = "pick"|"confirm"|"type"|"choose";
export const PICK_KINDS: readonly PickKind[] = ["pick","confirm","type","choose"];
export type PickChoice = typeof PICK_CHOICES[number] | typeof CONFIRM_CHOICES[number] | typeof TYPE_CHOICES[number] | typeof CHOOSE_CHOICES[number];
/** Niqqud and Hebrew marks offered under the typing field: phone keyboards rarely have them. */
export const NIQQUD_KEYS = ["\u05B0","\u05B1","\u05B2","\u05B3","\u05B4","\u05B5","\u05B6","\u05B7","\u05B8","\u05B9","\u05BB",
  "\u05BC","\u05C1","\u05C2","\u05BF","\u05BE","\u05F3","\u05F4"] as const;
/** The longest fixed line a "wrong" answer may carry, in code points (the readings' own limit). */
export const PICK_FIX_MAX = 2000;
/** Dash and quote marks offered as replacements for a highlighted mark on a confirm-mark line. */
export const MARK_OPTIONS = {dash:["–","—","־","-"], quote:["„","”","״","\""]} as const;
export const PICK_NOTE_MAX = 1000;
export const PICK_ROUND = /^(?!public$)[a-z0-9][a-z0-9-]{2,63}$/;
/** Lines claimed at once: a random batch from one slice, leased so nobody else sees them. */
export const PICK_BATCH = 25;
/** A batch nobody touches for this long goes back to the pool. Each request renews it. */
export const PICK_LEASE_MS = 20*60*1000;
/** Volunteers see open lines counted up to this many ("1,000+"): an exact count would read every line on each request. */
export const PICK_COUNT_CAP = 1000;
/** Public items link to their scan; only archive.org pages and Wikimedia Commons file pages are accepted. */
export const PICK_SOURCE = /^https:\/\/(?:archive\.org\/(?:download|details)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._%()-]+)*|commons\.wikimedia\.org\/wiki\/File:[A-Za-z0-9._%()',!~+:-]+)$/;
export const PICK_ITEM = /^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/;

/** `[op, aStart, aEnd, gStart, gEnd]`, code-point offsets, end-exclusive. */
export type PickSpan = ["replace"|"delete"|"insert",number,number,number,number];

export interface PickItem {
  id: string;
  a: string;
  gemini: string;
  diff: PickSpan[];
  type: string;
  category: string;
  letterPairs: string[];
  slice: number;
  /** Lines left in this reviewer's batch, this one included. */
  batchLeft: number;
  /** Lines nobody has answered or holds; for volunteers at most PICK_COUNT_CAP+1, meaning "more than the cap". */
  open: number;
  /** Owner only: lines decided in the round, by anyone, and the round's size. */
  done?: number;
  total?: number;
  answer?: {choice: PickChoice; note: string; fix?: string};
  /** "confirm": one reading (a, the same as gemini) whose diff spans are the uncertain marks.
   *  "type": a, the same as gemini, is the best reading, prefilled for typing; diff spans (if any) are its doubtful parts. */
  kind?: "confirm"|"type"|"choose";
  /** "choose": the 3-4 candidates, shown as they are, and the line they sit in (optional). The known answer never leaves the server. */
  candidates?: string[];
  context?: string;
  /** Public items: who to credit and the scan page. */
  credit?: {he: string; en: string};
  sourceUrl?: string;
  /** Show the dash rule: if the readings differ only in a dash or maqaf, Gemini's dash is right. */
  dashRule?: boolean;
}

export function pickObject(tarSha256: string) {
  return `owner-pick/v1/${tarSha256}.tar`;
}

export function isChoice(value: unknown, kind: PickKind="pick"): value is PickChoice {
  return typeof value==="string" &&
    ((kind==="confirm"?CONFIRM_CHOICES:kind==="type"?TYPE_CHOICES:kind==="choose"?CHOOSE_CHOICES:PICK_CHOICES) as readonly string[]).includes(value);
}

/** 3-4 distinct NFC candidate strings, each 1-60 code points, none with line breaks. */
export function validCandidates(value: unknown): value is string[] {
  return Array.isArray(value) && value.length>=3 && value.length<=4 &&
    value.every(c=>typeof c==="string" && c===c.normalize("NFC") && c.trim()===c && !/[\r\n]/.test(c) &&
      [...c].length>=1 && [...c].length<=CHOOSE_CANDIDATE_MAX) && new Set(value).size===value.length;
}

/** A typed line as stored: NFC (niqqud in canonical order), no invisible direction marks, one line, single spaces. */
export function cleanTyped(text: string): string {
  return text.normalize("NFC").replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,"").replace(/\s+/g," ").trim();
}

/** Type-the-line spans: one reading, same offsets on both sides; none at all is fine. */
export function validTyped(diff: unknown, text: string, other: string): diff is PickSpan[] {
  return text===other && validSpans(diff,text,text) && diff.every(([op,a0,a1,g0,g1])=>op==="replace" && a0===g0 && a1===g1);
}

/** Which replacements a highlighted mark gets: dashes for a dash, quotes for a quote, none otherwise. */
export function markOptions(mark: string): readonly string[] {
  if ((MARK_OPTIONS.dash as readonly string[]).includes(mark) || /^[\u2010-\u2015\u2212]$/.test(mark)) return MARK_OPTIONS.dash;
  if ((MARK_OPTIONS.quote as readonly string[]).includes(mark) || /^['\u2018-\u201f\u05f3\u00ab\u00bb]$/.test(mark)) return MARK_OPTIONS.quote;
  return [];
}

/** Confirm-mark spans: same offsets on both sides (one reading), non-empty, and never covering a letter or digit. */
export function validConfirm(diff: unknown, text: string, other: string): diff is PickSpan[] {
  if (text!==other || !validSpans(diff,text,text) || !diff.length) return false;
  const chars=[...text];
  return diff.every(([op,a0,a1,g0,g1])=>op==="replace" && a0===g0 && a1===g1 && a1-a0<=3 &&
    chars.slice(a0,a1).every(c=>!/[\p{L}\p{N}\s]/u.test(c)));
}

/** Spans must lie inside both strings and be ordered; anything else is rejected at import. */
export function validSpans(diff: unknown, a: string, gemini: string): diff is PickSpan[] {
  if (!Array.isArray(diff) || diff.length>500) return false;
  const la=[...a].length, lg=[...gemini].length;
  let lastA=0, lastG=0;
  for (const span of diff) {
    if (!Array.isArray(span) || span.length!==5) return false;
    const [op,a0,a1,g0,g1]=span as unknown[];
    if (op!=="replace" && op!=="delete" && op!=="insert") return false;
    if (![a0,a1,g0,g1].every(n=>Number.isSafeInteger(n) && (n as number)>=0)) return false;
    const s=a0 as number,e=a1 as number,t=g0 as number,u=g1 as number;
    if (s<lastA || t<lastG || e<s || u<t || e>la || u>lg) return false;
    if (op==="delete" ? u!==t || e===s : op==="insert" ? e!==s || u===t : e===s || u===t) return false;
    lastA=e; lastG=u;
  }
  return true;
}

/** Split a display string into plain and highlighted parts by code point. */
export function marked(text: string, spans: Array<[number,number]>): Array<{text:string; diff:boolean}> {
  const chars=[...text], out: Array<{text:string; diff:boolean}>=[];
  let at=0;
  for (const [s,e] of spans) {
    if (s>at) out.push({text:chars.slice(at,s).join(""),diff:false});
    if (e>s) out.push({text:chars.slice(s,e).join(""),diff:true});
    at=Math.max(at,e);
  }
  if (at<chars.length) out.push({text:chars.slice(at).join(""),diff:false});
  return out;
}
