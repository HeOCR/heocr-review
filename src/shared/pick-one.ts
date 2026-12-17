/** Owner-only pick-one review: two readings of one private TRAIN line crop, choose A, Gemini or neither. */
export const PICK_CHOICES = ["A","Gemini","neither"] as const;
export type PickChoice = typeof PICK_CHOICES[number];
export const PICK_NOTE_MAX = 1000;
export const PICK_ROUND = /^(?!public$)[a-z0-9][a-z0-9-]{2,63}$/;
/** Votes that settle a public item when they agree. */
export const PICK_QUORUM = 2;
/** Public items link to their scan; only archive.org pages are accepted. */
export const PICK_SOURCE = /^https:\/\/archive\.org\/(?:download|details)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._%()-]+)*$/;
export type PickMode = "queue" | "all";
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
  slices: number;
  sliceDone: number;
  sliceTotal: number;
  done: number;
  total: number;
  answer?: {choice: PickChoice; note: string};
  /** Public items: who to credit and the scan page. */
  credit?: {he: string; en: string};
  sourceUrl?: string;
  /** Show the dash rule: if the readings differ only in a dash or maqaf, Gemini's dash is right. */
  dashRule?: boolean;
  /** Owner view: public votes so far, the slice's keep flag, and why the item is in the queue. */
  votes?: PickChoice[];
  kept?: boolean;
  disputed?: boolean;
  /** Public view: lines still open to this volunteer. */
  left?: number;
}

export function pickObject(tarSha256: string) {
  return `owner-pick/v1/${tarSha256}.tar`;
}

export function isChoice(value: unknown): value is PickChoice {
  return typeof value==="string" && (PICK_CHOICES as readonly string[]).includes(value);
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
