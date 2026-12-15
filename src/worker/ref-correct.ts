/**
 * Reference correction (docs/runbooks/ref-correct.md). Off unless REF_CORRECT_ENABLED is "1". Only the restricted
 * reference reviewer, on the production origin, who is also the round's assigned owner, learns that a round exists;
 * everyone else gets 404. Page images come from the protected bucket by a key stored at import, never cached.
 */
import { ANSWER_SOURCES, MAX_TEXT, ROUND_ID, PAGE_ID, isLanguage, normalize, pageQueue, type AnswerSource, type LineKind, type RcLine, type RcPage, type RcPageSummary, type RcRound, type RcRoundSummary } from "../shared/ref-correct";
import { TERMS_VERSION } from "../shared/terms";
import type { Ctx } from "./api";
import { readSession } from "./auth/session";
import { getReviewer } from "./db";
import type { Env } from "./env";
import { HttpError, assertSameOrigin, json, readJson } from "./http";
import { LIMITS, enforce } from "./ratelimit";
import { referenceReviewerAllowed } from "./restricted_reference";

/** For /api/me: whether to show the entry. The routes check the origin and the round's owner as well. */
export function refCorrectOwner(env: Env, reviewerId: string): boolean {
  const allowed = env.RESTRICTED_REFERENCE_REVIEWER_ID ?? "";
  return env.REF_CORRECT_ENABLED === "1" && /^rv_[0-9a-f]{8}$/.test(allowed) && allowed === reviewerId;
}

async function owner(ctx: Ctx, write: boolean): Promise<string> {
  if (ctx.env.REF_CORRECT_ENABLED !== "1") throw new HttpError(404, "not_found");
  const id = await readSession(ctx.env, ctx.request, ctx.now);
  const reviewer = id ? await getReviewer(ctx.env.DB, id) : null;
  if (!reviewer) throw new HttpError(401, "sign_in_required");
  if (reviewer.blocked || !refCorrectOwner(ctx.env, reviewer.id) || !referenceReviewerAllowed(ctx.env, ctx.url, reviewer.id)) {
    throw new HttpError(404, "not_found");
  }
  if (reviewer.terms_version !== TERMS_VERSION) throw new HttpError(403, "terms_required");
  if (write) assertSameOrigin(ctx.request);
  enforce(write ? LIMITS.draftMinute : LIMITS.readMinute, reviewer.id, ctx.now);
  return reviewer.id;
}

type RoundRow = { id: string; title: string; status: "open" | "closed" };

async function ownRound(ctx: Ctx, roundId: string, reviewerId: string): Promise<RoundRow> {
  if (!ROUND_ID.test(roundId)) throw new HttpError(404, "not_found");
  const row = await ctx.env.DB.prepare("SELECT id,title,status FROM ref_correct_rounds WHERE id=?1 AND reviewer_id=?2")
    .bind(roundId, reviewerId).first<RoundRow>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

const DONE = "a.n IS NOT NULL OR l.language IS NOT NULL OR p.language IS NOT NULL OR l.not_on_page = 1";

async function summaries(db: D1Database, roundId: string): Promise<RcPageSummary[]> {
  // A line is done when it has an answer or is marked Arabic, itself or by its page.
  const { results } = await db.prepare(`SELECT p.page_id AS pageId, p.position, p.language, COUNT(l.n) AS lines,
      SUM(CASE WHEN ${DONE} THEN 1 ELSE 0 END) AS reviewed,
      SUM(l.status='numbers') AS numberMismatches, SUM(l.status='text') AS textMismatches, SUM(l.status='agreed') AS agreed,
      SUM(CASE WHEN l.status='agreed' AND NOT (${DONE}) THEN 1 ELSE 0 END) AS agreedOpen,
      SUM(CASE WHEN l.language IS NOT NULL THEN 1 ELSE 0 END) AS arabicLines,
      SUM(l.not_on_page) AS notOnPageLines
    FROM ref_correct_pages p
      JOIN ref_correct_lines l ON l.round_id=p.round_id AND l.page_id=p.page_id
      LEFT JOIN ref_correct_answers a ON a.round_id=l.round_id AND a.page_id=l.page_id AND a.n=l.n
    WHERE p.round_id=?1 GROUP BY p.page_id, p.position, p.language ORDER BY p.position`).bind(roundId).all<RcPageSummary>();
  return pageQueue(results);
}

export async function home(ctx: Ctx): Promise<Response> {
  const reviewerId = await owner(ctx, false);
  const { results } = await ctx.env.DB.prepare(`SELECT r.id, r.title, r.status,
      (SELECT COUNT(*) FROM ref_correct_pages p WHERE p.round_id=r.id) AS pages,
      (SELECT COUNT(*) FROM ref_correct_lines l WHERE l.round_id=r.id) AS lines,
      (SELECT COUNT(*) FROM ref_correct_lines l
        JOIN ref_correct_pages p ON p.round_id=l.round_id AND p.page_id=l.page_id
        LEFT JOIN ref_correct_answers a ON a.round_id=l.round_id AND a.page_id=l.page_id AND a.n=l.n
        WHERE l.round_id=r.id AND (${DONE})) AS reviewed
    FROM ref_correct_rounds r WHERE r.reviewer_id=?1 ORDER BY r.imported_at DESC, r.id`).bind(reviewerId).all<RcRoundSummary>();
  return json({ rounds: results });
}

export async function round(ctx: Ctx, roundId: string): Promise<Response> {
  const reviewerId = await owner(ctx, false);
  const row = await ownRound(ctx, roundId, reviewerId);
  const pages = await summaries(ctx.env.DB, row.id);
  const sum = (key: "lines" | "reviewed") => pages.reduce((total, p) => total + p[key], 0);
  return json({ round: { ...row, pages: pages.length, lines: sum("lines"), reviewed: sum("reviewed") }, pages } satisfies RcRound);
}

type PageRow = { page_id: string; width: number; height: number; image_sha256: string; readers_json: string; language: "ara" | null };
type LineRow = {
  n: number; kind: LineKind; box_json: string | null; variants_json: string; proposed: string; status: RcLine["status"]; spread: number;
  text: string | null; unreadable: number | null; source: AnswerSource | null; revision: number | null; language: "ara" | null;
  not_on_page: number;
};

export async function page(ctx: Ctx, roundId: string, pageId: string): Promise<Response> {
  const reviewerId = await owner(ctx, false);
  const row = await ownRound(ctx, roundId, reviewerId);
  if (!PAGE_ID.test(pageId)) throw new HttpError(404, "not_found");
  const db = ctx.env.DB;
  const found = await db.prepare(`SELECT page_id,width,height,image_sha256,readers_json,language FROM ref_correct_pages
    WHERE round_id=?1 AND page_id=?2`).bind(row.id, pageId).first<PageRow>();
  if (!found) throw new HttpError(404, "not_found");
  const { results } = await db.prepare(`SELECT l.n,l.kind,l.box_json,l.variants_json,l.proposed,l.status,l.spread,l.language,l.not_on_page,
      a.text,a.unreadable,a.source,a.revision
    FROM ref_correct_lines l LEFT JOIN ref_correct_answers a ON a.round_id=l.round_id AND a.page_id=l.page_id AND a.n=l.n
    WHERE l.round_id=?1 AND l.page_id=?2 ORDER BY l.n`).bind(row.id, pageId).all<LineRow>();
  const next = (await summaries(db, row.id)).find((p) => p.pageId !== pageId && p.reviewed < p.lines)?.pageId ?? null;
  const body: RcPage = {
    round: row,
    page: { pageId, width: found.width, height: found.height, imageSha256: found.image_sha256, readers: JSON.parse(found.readers_json), language: found.language },
    lines: results.map((l) => ({
      n: l.n, kind: l.kind, box: l.box_json ? JSON.parse(l.box_json) : null, variants: JSON.parse(l.variants_json),
      proposed: l.proposed, status: l.status, spread: l.spread,
      answer: l.source === null ? null : { text: l.text!, unreadable: l.unreadable === 1, source: l.source, revision: l.revision! },
      language: l.language, notOnPage: l.not_on_page === 1,
    })),
    next,
  };
  return json(body);
}

export async function image(ctx: Ctx, roundId: string, pageId: string): Promise<Response> {
  const reviewerId = await owner(ctx, false);
  const row = await ownRound(ctx, roundId, reviewerId);
  if (!PAGE_ID.test(pageId) || !ctx.env.RESTRICTED_REFERENCE_MEDIA) throw new HttpError(404, "not_found");
  const found = await ctx.env.DB.prepare("SELECT image_key,image_type FROM ref_correct_pages WHERE round_id=?1 AND page_id=?2")
    .bind(row.id, pageId).first<{ image_key: string; image_type: string }>();
  const object = found ? await ctx.env.RESTRICTED_REFERENCE_MEDIA.get(found.image_key) : null;
  if (!found || !object) throw new HttpError(404, "not_found");
  return new Response(object.body, { headers: {
    "content-type": found.image_type,
    "cache-control": "private, no-store",
    "cdn-cache-control": "no-store",
    "cloudflare-cdn-cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
  } });
}

/** Each typed line is normalized like the readers' text; blank lines between them are dropped. */
export function cleanAnswer(text: string, kind: LineKind): string {
  return text.replace(/\r\n?/g, "\n").split("\n").map((line) => normalize(line, kind)).filter(Boolean).join("\n");
}

/** Autosave of one line. revision 0 creates the answer; otherwise it must be the saved revision (409 if it moved on). */
export async function save(ctx: Ctx, roundId: string, pageId: string, n: number): Promise<Response> {
  const reviewerId = await owner(ctx, true);
  const row = await ownRound(ctx, roundId, reviewerId);
  if (row.status !== "open") throw new HttpError(409, "round_closed");
  if (!PAGE_ID.test(pageId) || !Number.isSafeInteger(n) || n < 1) throw new HttpError(404, "not_found");
  const body = await readJson(ctx.request);
  const { text, unreadable, source, revision } = body;
  if (typeof text !== "string" || text.length > MAX_TEXT || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/.test(text) ||
      typeof unreadable !== "boolean" || typeof source !== "string" || !ANSWER_SOURCES.includes(source as AnswerSource) || source === "bulk" ||
      typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    throw new HttpError(400, "invalid_answer");
  }
  const db = ctx.env.DB;
  const line = await db.prepare("SELECT kind FROM ref_correct_lines WHERE round_id=?1 AND page_id=?2 AND n=?3")
    .bind(row.id, pageId, n).first<{ kind: LineKind }>();
  if (!line) throw new HttpError(404, "not_found");
  const clean = cleanAnswer(text, line.kind);
  const result = revision === 0
    ? await db.prepare(`INSERT INTO ref_correct_answers (round_id,page_id,n,text,unreadable,source,revision,saved_at,consent_version)
        SELECT ?1,?2,?3,?4,?5,?6,1,?7,'${TERMS_VERSION}' WHERE NOT EXISTS
          (SELECT 1 FROM ref_correct_answers WHERE round_id=?1 AND page_id=?2 AND n=?3)`)
      .bind(row.id, pageId, n, clean, unreadable ? 1 : 0, source, ctx.now).run()
    : await db.prepare(`UPDATE ref_correct_answers SET text=?4,unreadable=?5,source=?6,revision=revision+1,saved_at=?7,consent_version='${TERMS_VERSION}'
        WHERE round_id=?1 AND page_id=?2 AND n=?3 AND revision=?8`)
      .bind(row.id, pageId, n, clean, unreadable ? 1 : 0, source, ctx.now, revision).run();
  if (result.meta.changes !== 1) throw new HttpError(409, "stale_answer");
  return json({ revision: revision + 1, text: clean });
}

/** Accepts every line of the page on which all readers agree and that has no answer yet. */
export async function acceptAgreed(ctx: Ctx, roundId: string, pageId: string): Promise<Response> {
  const reviewerId = await owner(ctx, true);
  const row = await ownRound(ctx, roundId, reviewerId);
  if (row.status !== "open") throw new HttpError(409, "round_closed");
  if (!PAGE_ID.test(pageId)) throw new HttpError(404, "not_found");
  const result = await ctx.env.DB.prepare(`INSERT INTO ref_correct_answers (round_id,page_id,n,text,unreadable,source,revision,saved_at,consent_version)
    SELECT l.round_id,l.page_id,l.n,l.proposed,0,'bulk',1,?3,'${TERMS_VERSION}' FROM ref_correct_lines l
    WHERE l.round_id=?1 AND l.page_id=?2 AND l.status='agreed' AND l.language IS NULL AND l.not_on_page = 0
      AND NOT EXISTS (SELECT 1 FROM ref_correct_pages p WHERE p.round_id=l.round_id AND p.page_id=l.page_id AND p.language IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM ref_correct_answers a WHERE a.round_id=l.round_id AND a.page_id=l.page_id AND a.n=l.n)`)
    .bind(row.id, pageId, ctx.now).run();
  return json({ accepted: result.meta.changes });
}

async function languageBody(ctx: Ctx): Promise<"ara" | null> {
  const { language } = await readJson(ctx.request);
  if (!isLanguage(language)) throw new HttpError(400, "invalid_language");
  return language;
}

/** Marks the whole page as Arabic ("ara") or back to Hebrew (null). Saved answers stay as they are. */
export async function pageLanguage(ctx: Ctx, roundId: string, pageId: string): Promise<Response> {
  const reviewerId = await owner(ctx, true);
  const row = await ownRound(ctx, roundId, reviewerId);
  if (row.status !== "open") throw new HttpError(409, "round_closed");
  if (!PAGE_ID.test(pageId)) throw new HttpError(404, "not_found");
  const language = await languageBody(ctx);
  const result = await ctx.env.DB.prepare(`UPDATE ref_correct_pages SET language=?3, language_at=?4, language_consent_version='${TERMS_VERSION}' WHERE round_id=?1 AND page_id=?2`)
    .bind(row.id, pageId, language, ctx.now).run();
  if (result.meta.changes !== 1) throw new HttpError(404, "not_found");
  return json({ language });
}

/** Marks one line as Arabic ("ara") or back to Hebrew (null), for pages that mix both. Its answer stays as it is. */
export async function lineLanguage(ctx: Ctx, roundId: string, pageId: string, n: number): Promise<Response> {
  const reviewerId = await owner(ctx, true);
  const row = await ownRound(ctx, roundId, reviewerId);
  if (row.status !== "open") throw new HttpError(409, "round_closed");
  if (!PAGE_ID.test(pageId) || !Number.isSafeInteger(n) || n < 1) throw new HttpError(404, "not_found");
  const language = await languageBody(ctx);
  const result = await ctx.env.DB.prepare(`UPDATE ref_correct_lines SET language=?4, language_at=?5, language_consent_version='${TERMS_VERSION}' WHERE round_id=?1 AND page_id=?2 AND n=?3`)
    .bind(row.id, pageId, n, language, ctx.now).run();
  if (result.meta.changes !== 1) throw new HttpError(404, "not_found");
  return json({ language });
}

/** Marks one line as not on the page (the readers invented it), or back. Its saved answer stays as it is. */
export async function notOnPage(ctx: Ctx, roundId: string, pageId: string, n: number): Promise<Response> {
  const reviewerId = await owner(ctx, true);
  const row = await ownRound(ctx, roundId, reviewerId);
  if (row.status !== "open") throw new HttpError(409, "round_closed");
  if (!PAGE_ID.test(pageId) || !Number.isSafeInteger(n) || n < 1) throw new HttpError(404, "not_found");
  const { notOnPage: value } = await readJson(ctx.request);
  if (typeof value !== "boolean") throw new HttpError(400, "invalid_not_on_page");
  const result = await ctx.env.DB.prepare(`UPDATE ref_correct_lines SET not_on_page=?4, not_on_page_at=?5, mark_consent_version='${TERMS_VERSION}' WHERE round_id=?1 AND page_id=?2 AND n=?3`)
    .bind(row.id, pageId, n, value ? 1 : 0, ctx.now).run();
  if (result.meta.changes !== 1) throw new HttpError(404, "not_found");
  return json({ notOnPage: value });
}
