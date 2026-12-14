/**
 * Handwriting realism rating (docs/runbooks/hw-rating.md). Off unless HW_RATING_ENABLED is "1". Raters are admins and
 * reviewers admitted by an invite link (up to its number of uses); nobody else learns that a session exists. An admin
 * answers a whole session; an invited rater one batch of HW_BATCH_SIZE consecutive trials at a time, handed out by
 * coverage. Trials are answered in order, one D1 row per answer, with undo of the last answer.
 */
import { FIX_CHOICE, HW_BATCH_SIZE, HW_FIX_MAX_LENGTH, HW_FLAG_REASONS, HW_NOTE_MAX_LENGTH, HW_SCORES, HW_TIE, OCR_REVIEW_CHOICES, referenceWrongIndex, type HwBatch, type HwFlagReason, type HwHome, type HwInvite, type HwMode, type HwQueue, type HwTrial } from "../shared/hw_rating";
import { TERMS_VERSION } from "../shared/terms";
import { PAINT_MAX_BODY, paintDimensions, paintMask, readPaintStrokes } from "../shared/hw-paint";
import { readSession } from "./auth/session";
import { base64url, hex } from "./crypto";
import { getReviewer, type ReviewerRow } from "./db";
import type { Env } from "./env";
import { HttpError, assertSameOrigin, json, readJson } from "./http";
import { paintPng } from "./paint-png";
import { LIMITS, enforce } from "./ratelimit";
import { hasOpenConsent, openContributionEnabled } from "./open-contribution";
import { publicRatingKey } from "../shared/public-round";
import { HW_MAX_IMAGE_BYTES } from "../tasks/hw_rating/schema";

export interface HwCtx {
  env: Env;
  request: Request;
  url: URL;
  now: number;
}

export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
export const INVITE_DEFAULT_USES = 30;
export const INVITE_MAX_USES = 100;

/** The positions a rater works on in a session: the whole round for an admin, the current batch for anyone else. */
export interface HwRange { lo: number; hi: number; batch: number | null; paint?: true; publicMedia?: true }

/** Answers by ?2 in session ?1 between the positions bound at `lo` and `hi` (parameter names, e.g. "?3"). */
const doneSql = (lo: string, hi: string) => `(SELECT COUNT(*) FROM hw_rating_answers WHERE session_id=?1 AND rater_id=?2
  AND answered_at IS NOT NULL AND position BETWEEN ${lo} AND ${hi})`;
const revisionSql = (position: string) => `(SELECT revision FROM hw_rating_answers WHERE session_id=?1 AND rater_id=?2 AND position=${position})`;
/** Answers inside a batch row aliased `b`. */
const batchDoneSql = `(SELECT COUNT(*) FROM hw_rating_answers a WHERE a.session_id=b.session_id AND a.rater_id=b.rater_id
  AND a.answered_at IS NOT NULL AND a.position BETWEEN b.first_position AND b.last_position)`;

function enabled(env: Env) {
  if (env.HW_RATING_ENABLED !== "1") throw new HttpError(404, "not_found");
}

function admin(env: Env, id: string) {
  return (env.ADMIN_REVIEWER_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean).includes(id);
}

async function signedIn(ctx: HwCtx): Promise<ReviewerRow> {
  const id = await readSession(ctx.env, ctx.request, ctx.now);
  const reviewer = id ? await getReviewer(ctx.env.DB, id) : null;
  if (!reviewer) throw new HttpError(401, "sign_in_required");
  if (reviewer.blocked) throw new HttpError(403, "blocked");
  return reviewer;
}

async function isRater(env: Env, id: string) {
  return admin(env, id) || (await env.DB.prepare("SELECT 1 AS ok FROM hw_raters WHERE reviewer_id=?1").bind(id).first("ok")) === 1;
}

async function isDropped(env: Env, id: string) {
  return Boolean(await env.DB.prepare("SELECT 1 FROM hw_rater_drops WHERE rater_id=?1").bind(id).first());
}

/** A rater who accepted the current terms. Anyone else gets the same 404 as a missing session. */
async function rater(ctx: HwCtx, write: boolean) {
  enabled(ctx.env);
  const reviewer = await signedIn(ctx);
  const open = openContributionEnabled(ctx.env,ctx.url) && await hasOpenConsent(ctx.env.DB,reviewer.id);
  if (await isDropped(ctx.env,reviewer.id) || (!open && !await isRater(ctx.env,reviewer.id))) throw new HttpError(404, "not_found");
  if (!open && reviewer.terms_version !== TERMS_VERSION) throw new HttpError(403, "terms_required");
  if (write) assertSameOrigin(ctx.request);
  const limit = open ? (write ? LIMITS.writeMinute : LIMITS.readMinute) : (write ? LIMITS.hwWriteMinute : LIMITS.hwReadMinute);
  enforce(limit, reviewer.id, ctx.now);
  return {id:reviewer.id,open};
}

async function adminOnly(ctx: HwCtx, write: boolean): Promise<string> {
  enabled(ctx.env);
  const reviewer = await signedIn(ctx);
  if (!admin(ctx.env, reviewer.id)) throw new HttpError(404, "not_found");
  if (write) assertSameOrigin(ctx.request);
  enforce(write ? LIMITS.writeMinute : LIMITS.readMinute, reviewer.id, ctx.now);
  return reviewer.id;
}

async function openSession(db: D1Database, id: string) {
  const row = await db.prepare("SELECT trials, mode, paint_reviewer_id, public_admission_sha256 FROM hw_rating_sessions WHERE id=?1 AND status='open'")
    .bind(id).first<{ trials: number; mode: HwMode; paint_reviewer_id: string | null; public_admission_sha256: string | null }>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

/**
 * An admin's range is the whole open session. An invited rater's is their unfinished batch in it, else the batch they
 * finished last (so the last answer can still be undone); a session they have no batch in does not exist for them.
 */
async function rangeOf(env: Env, session: string, reviewer: string, open: boolean): Promise<HwRange> {
  const { trials, mode, paint_reviewer_id: painter, public_admission_sha256 } = await openSession(env.DB, session);
  const media = public_admission_sha256 ? {publicMedia:true as const} : {};
  if (mode === "paint") {
    if (!admin(env, reviewer) || reviewer !== painter) throw new HttpError(404, "not_found");
    return { lo: 1, hi: trials, batch: null, paint: true };
  }
  if (admin(env, reviewer)) return { lo: 1, hi: trials, batch: null, ...media };
  const row = await env.DB.prepare(`SELECT b.batch, b.first_position AS lo, b.last_position AS hi FROM hw_rating_batches b
    JOIN hw_rating_sessions s ON s.id=b.session_id AND s.status='open'
    WHERE b.session_id=?2 AND b.rater_id=?1 AND ${eligibleSql("s","?3")}
    ORDER BY (${batchDoneSql} < b.last_position - b.first_position + 1) DESC, b.assigned_at DESC, b.batch DESC LIMIT 1`)
    .bind(reviewer,session,Number(open)).first<{ batch: number; lo: number; hi: number }>();
  if (!row) throw new HttpError(404, "not_found");
  return {...row,...media};
}

/** The display order is fixed per rater and trial, so reloads, retries and undo show the same sides. */
async function swapped(session: string, reviewer: string, position: number): Promise<number> {
  const salt = new TextEncoder().encode(JSON.stringify(["hw", session, reviewer, position]));
  return new Uint8Array(await crypto.subtle.digest("SHA-256", salt))[0]! % 2;
}

interface TrialRow {
  position: number; kind: "pair" | "score"; unit: "glyph" | "line"; prompt: string | null;
  mode: HwMode; reference_text: string | null; note: string | null; fix_text: string | null; notes_enabled: number;
  paint_width: number | null; paint_height: number | null;
}

function trialView(session: string, row: TrialRow, revision: number): HwTrial {
  const base = `/api/hw-rating/s/${session}/t/${row.position}/image`;
  return {
    position: row.position, revision, kind: row.kind, unit: row.unit, prompt: row.prompt,
    ...(row.mode === "pointed" || row.mode === "error_triage" ? { review: { mode: row.mode, reference: row.reference_text, note: row.note } } : {}),
    ...(row.mode === "draft_check" || row.mode === "pointed_compare"
      ? { review: { mode: row.mode, reference: row.reference_text, note: row.note, fix: row.fix_text } } : {}),
    ...(row.mode === "paint" ? { paint: { width: row.paint_width!, height: row.paint_height!, text: row.reference_text } } : {}),
    ...(row.mode === "rating" && row.notes_enabled === 1 ? { note: row.note } : {}),
    images: row.kind === "pair" ? [`${base}/0`, `${base}/1`] : [`${base}/0`],
  };
}

export async function hwState(db: D1Database, session: string, reviewer: string, range: HwRange): Promise<HwQueue> {
  const done = doneSql("?3", "?4");
  const head = (await db.prepare(`SELECT ${done} AS completed,
      CASE WHEN ${done} > 0 THEN ${revisionSql(`?3+${done}-1`)} END AS previous_revision,
      COALESCE(${revisionSql(`?3+${done}`)},0) AS current_revision, COALESCE(${revisionSql(`?3+${done}+1`)},0) AS next_revision`)
    .bind(session, reviewer, range.lo, range.hi).first<{
      completed: number; previous_revision: number | null; current_revision: number; next_revision: number;
    }>())!;
  const first = range.lo + head.completed;
  const { results } = await db.prepare(`SELECT t.position, t.kind, t.unit, t.prompt, t.reference_text, s.mode, s.notes_enabled, a.note, a.fix_text,
      CASE WHEN s.mode='paint' THEN json_extract(i.meta_json, '$.width') END AS paint_width,
      CASE WHEN s.mode='paint' THEN json_extract(i.meta_json, '$.height') END AS paint_height
    FROM hw_rating_trials t JOIN hw_rating_sessions s ON s.id=t.session_id
    LEFT JOIN hw_rating_items i ON i.session_id=t.session_id AND i.item_id=t.item_a
    LEFT JOIN hw_rating_answers a ON a.session_id=t.session_id AND a.position=t.position AND a.rater_id=?5
    WHERE t.session_id=?1 AND t.position IN (?2, ?3) AND t.position <= ?4 ORDER BY t.position`)
    .bind(session, first, first + 1, range.hi, reviewer).all<TrialRow>();
  const at = (p: number) => results.find((r) => r.position === p);
  const current = at(first), next = at(first + 1);
  return {
    total: range.hi - range.lo + 1, completed: head.completed, batch: range.batch,
    current: current ? trialView(session, current, head.current_revision) : null,
    next: next ? trialView(session, next, head.next_revision) : null,
    previous: range.paint || head.previous_revision === null ? null : { position: first - 1, revision: head.previous_revision },
  };
}

function revisionOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new HttpError(400, "invalid_answer");
  return value;
}

export async function hwAnswer(db: D1Database, session: string, reviewer: string, range: HwRange, position: number,
  body: Record<string, unknown>, now: number) {
  const revision = revisionOf(body.revision);
  const { latency_ms, value, skip, flag, flag_reason, note, note_only, fix } = body;
  if (typeof latency_ms !== "number" || !Number.isSafeInteger(latency_ms) || latency_ms < 0 || latency_ms > 86_400_000 ||
    (skip !== undefined && typeof skip !== "boolean") || (flag !== undefined && typeof flag !== "boolean") ||
    (flag_reason !== undefined && (flag !== true || !HW_FLAG_REASONS.includes(flag_reason as HwFlagReason))) ||
    (note !== undefined && (typeof note !== "string" || note.length > HW_NOTE_MAX_LENGTH)) ||
    (note_only !== undefined && (note_only !== true || note === undefined || value !== undefined || skip !== undefined || flag !== undefined)) ||
    (fix !== undefined && (typeof fix !== "string" || fix.length > HW_FIX_MAX_LENGTH || typeof value !== "number"))) {
    throw new HttpError(400, "invalid_answer");
  }
  const reason = flag === true && flag_reason !== undefined ? (flag_reason as HwFlagReason) : null;
  const trial = await db.prepare(`SELECT t.kind, s.mode, s.notes_enabled FROM hw_rating_trials t
    JOIN hw_rating_sessions s ON s.id=t.session_id WHERE t.session_id=?1 AND t.position=?2`)
    .bind(session, position).first<{ kind: "pair" | "score"; mode: HwMode; notes_enabled: number }>();
  if (!trial || trial.mode === "paint") throw new HttpError(404, "not_found");
  if ((trial.mode !== "rating" && flag === true) || (trial.mode === "rating" && trial.notes_enabled !== 1 && note !== undefined) ||
    (fix !== undefined && (trial.mode === "rating" || FIX_CHOICE[trial.mode] !== value))) {
    throw new HttpError(400, "invalid_answer");
  }
  const swap = trial.kind === "pair" ? await swapped(session, reviewer, position) : 0;
  let stored: number | null = null;
  const referenceWrong = (trial.mode === "error_triage" || trial.mode === "draft_check") && value === referenceWrongIndex(trial.mode);
  const fixText = typeof fix === "string" ? fix.normalize("NFC").trim() || null : null;
  if (skip === true || note_only === true) {
    if (value !== undefined) throw new HttpError(400, "invalid_answer");
  } else if (trial.mode !== "rating") {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= OCR_REVIEW_CHOICES[trial.mode].length) {
      throw new HttpError(400, "invalid_answer");
    }
    if (!referenceWrong) stored = value;
  } else if (trial.kind === "pair") {
    if (value !== 0 && value !== 1 && value !== HW_TIE) throw new HttpError(400, "invalid_answer");
    stored = value === HW_TIE ? HW_TIE : value ^ swap;
  } else {
    if (!HW_SCORES.includes(value as 1)) throw new HttpError(400, "invalid_answer");
    stored = value as number;
  }
  // The position and revision predicates are in the write, so a retry or a stale tab cannot answer another trial.
  await db.prepare(`INSERT INTO hw_rating_answers
    (session_id,rater_id,position,revision,value,skipped,flagged,flag_reason,swapped,latency_ms,answered_at,note,reference_wrong,fix_text)
    SELECT ?1,?2,?3,?4+1,?5,?6,?7,?13,?8,?9,?10,NULLIF(?14,''),?15,?16
    WHERE ?3=?11+${doneSql("?11", "?12")} AND ?3<=?12 AND ?4=COALESCE(${revisionSql("?3")},0)
      AND EXISTS (SELECT 1 FROM hw_rating_sessions WHERE id=?1 AND status='open')
      AND NOT EXISTS (SELECT 1 FROM hw_rater_drops WHERE rater_id=?2)
    ON CONFLICT(session_id,rater_id,position) DO UPDATE SET revision=excluded.revision, value=excluded.value,
      skipped=excluded.skipped, flagged=excluded.flagged, flag_reason=excluded.flag_reason, swapped=excluded.swapped,
      latency_ms=excluded.latency_ms, answered_at=excluded.answered_at, reference_wrong=excluded.reference_wrong,
      fix_text=CASE WHEN ?17=1 THEN hw_rating_answers.fix_text ELSE excluded.fix_text END,
      note=CASE WHEN ?14 IS NULL THEN hw_rating_answers.note ELSE excluded.note END`)
    .bind(session, reviewer, position, revision, stored, skip === true ? 1 : 0, flag === true ? 1 : 0, swap,
      note_only ? null : latency_ms, note_only ? null : now, range.lo, range.hi, reason,
      typeof note === "string" ? note.trim() : null, referenceWrong ? 1 : 0, fixText, note_only === true ? 1 : 0).run();
  return hwState(db, session, reviewer, range);
}

async function answerPaint(ctx: HwCtx, session: string, reviewer: string, range: HwRange, position: number, body: Record<string, unknown>) {
  const { DB: db, RESTRICTED_REFERENCE_MEDIA: bucket } = ctx.env;
  const revision = revisionOf(body.revision);
  const { outcome, note, strokes: input } = body;
  if ((outcome !== "painted" && outcome !== "clean" && outcome !== "skip") ||
      (note !== undefined && (typeof note !== "string" || note.length > HW_NOTE_MAX_LENGTH)) ||
      (outcome !== "painted" && input !== undefined)) throw new HttpError(400, "invalid_answer");
  if (!bucket) throw new HttpError(503, "paint_storage_unavailable");
  const current = `?3=1+${doneSql("1", "?5")} AND ?3<=?5 AND ?4=COALESCE(${revisionSql("?3")},0)
    AND EXISTS (SELECT 1 FROM hw_rating_sessions WHERE id=?1 AND status='open' AND mode='paint' AND paint_reviewer_id=?2)`;
  const crop = await db.prepare(`SELECT json_extract(i.meta_json, '$.width') AS width, json_extract(i.meta_json, '$.height') AS height
    FROM hw_rating_trials t JOIN hw_rating_items i ON i.session_id=t.session_id AND i.item_id=t.item_a
    WHERE t.session_id=?1 AND t.position=?3 AND ${current}`)
    .bind(session, reviewer, position, revision, range.hi).first<{ width: number; height: number }>();
  if (!crop) throw new HttpError(409, "paint_stale");
  const { width, height } = crop;
  if (!paintDimensions(width, height)) throw new HttpError(500, "invalid_paint_crop");
  let stored: { key: string; sha: string; strokes: string } | null = null;
  if (outcome !== "skip") {
    const strokes = readPaintStrokes(outcome === "painted" ? input : [], width, height);
    if (!strokes) throw new HttpError(400, "invalid_answer");
    const mask = paintMask(width, height, strokes);
    if (outcome === "painted" && !mask.some(Boolean)) throw new HttpError(400, "invalid_answer");
    const bytes = await paintPng(width, height, mask);
    const sha = hex(await crypto.subtle.digest("SHA-256", bytes));
    // Each in-flight attempt owns its object. A stale write can remove its own object without racing a winner.
    const key = `hw-paint/${session}/${crypto.randomUUID()}.png`;
    await bucket.put(key, bytes, { httpMetadata: { contentType: "image/png" } });
    stored = { key, sha, strokes: JSON.stringify(strokes) };
  }
  const inserted = await db.prepare(`INSERT INTO hw_rating_answers
    (session_id,rater_id,position,revision,value,skipped,flagged,swapped,answered_at,note,paint_strokes,paint_mask_key,paint_mask_sha256)
    SELECT ?1,?2,?3,?4+1,?6,?7,0,0,?8,?9,?10,?11,?12 WHERE ${current}
    ON CONFLICT(session_id,rater_id,position) DO NOTHING`)
    .bind(session, reviewer, position, revision, range.hi, outcome === "skip" ? null : outcome === "painted" ? 1 : 0,
      outcome === "skip" ? 1 : 0, ctx.now, outcome === "skip" ? null : (typeof note === "string" ? note.trim() || null : null),
      stored?.strokes ?? null, stored?.key ?? null, stored?.sha ?? null).run();
  if (!inserted.meta.changes) {
    if (stored) await bucket.delete(stored.key);
    throw new HttpError(409, "paint_stale");
  }
  return hwState(db, session, reviewer, range);
}

export async function hwUndo(db: D1Database, session: string, reviewer: string, range: HwRange, position: number,
  body: Record<string, unknown>) {
  const revision = revisionOf(body.revision);
  await db.prepare(`UPDATE hw_rating_answers SET revision=revision+1, value=NULL, skipped=0, flagged=0, flag_reason=NULL,
    latency_ms=NULL, answered_at=NULL, reference_wrong=0, fix_text=NULL
    WHERE session_id=?1 AND rater_id=?2 AND position=?3 AND revision=?4 AND answered_at IS NOT NULL
      AND ?3=?5+${doneSql("?5", "?6")}-1 AND ?3>=?5
      AND EXISTS (SELECT 1 FROM hw_rating_sessions WHERE id=?1 AND status='open')
      AND NOT EXISTS (SELECT 1 FROM hw_rater_drops WHERE rater_id=?2)`)
    .bind(session, reviewer, position, revision, range.lo, range.hi).run();
  return hwState(db, session, reviewer, range);
}

/** Only the previous, current and next trial's images are served, from the private bucket, never cached. */
export async function hwImage(env: Env, session: string, reviewer: string, range: HwRange, position: number, slot: number): Promise<Response> {
  const row = await env.DB.prepare(`SELECT t.kind, ia.r2_key AS key_a, ia.content_type AS type_a, ia.sha256 AS sha_a,
      ib.r2_key AS key_b, ib.content_type AS type_b, ib.sha256 AS sha_b
    FROM hw_rating_trials t
      JOIN hw_rating_items ia ON ia.session_id=t.session_id AND ia.item_id=t.item_a
      LEFT JOIN hw_rating_items ib ON ib.session_id=t.session_id AND ib.item_id=t.item_b
    WHERE t.session_id=?1 AND t.position=?3 AND ?3 BETWEEN ?4 AND ?5
      AND ?3 BETWEEN ?4+${doneSql("?4", "?5")}-1 AND ?4+${doneSql("?4", "?5")}+1`)
    .bind(session, reviewer, position, range.lo, range.hi).first<{ kind: string; key_a: string; type_a: string; sha_a: string;
      key_b: string | null; type_b: string | null; sha_b: string | null }>();
  if (!row || (row.kind === "score" && slot !== 0)) throw new HttpError(404, "not_found");
  const second = row.kind === "pair" && (slot === 1) !== (await swapped(session, reviewer, position) === 1);
  const key = second ? row.key_b : row.key_a;
  const contentType = second ? row.type_b : row.type_a;
  const sha = second ? row.sha_b : row.sha_a;
  if (!key || !contentType || !sha) throw new HttpError(404,"not_found");
  const bucket = range.publicMedia ? env.TRAIN_CAPTURE_MEDIA : env.RESTRICTED_REFERENCE_MEDIA;
  if (range.publicMedia && key !== publicRatingKey(session,sha,contentType)) throw new HttpError(404,"not_found");
  const object = await bucket?.get(key);
  if (!object) throw new HttpError(404, "not_found");
  let body: ReadableStream | ArrayBuffer = object.body;
  if (range.publicMedia) {
    if (object.size > HW_MAX_IMAGE_BYTES) throw new HttpError(404,"not_found");
    body = await object.arrayBuffer();
    if (hex(await crypto.subtle.digest("SHA-256",body)) !== sha) throw new HttpError(404,"not_found");
  }
  return new Response(body, { headers: {
    "content-type": contentType,
    "cache-control": "private, no-store", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
  } });
}

// ---- Routes ----

export async function home(ctx: HwCtx): Promise<Response> {
  enabled(ctx.env);
  const reviewer = await signedIn(ctx);
  const isAdmin = admin(ctx.env, reviewer.id);
  const open = openContributionEnabled(ctx.env,ctx.url) && await hasOpenConsent(ctx.env.DB,reviewer.id);
  if (await isDropped(ctx.env,reviewer.id) || (!open && !await isRater(ctx.env,reviewer.id))) {
    return json({rater:false,admin:false,sessions:[]} satisfies HwHome);
  }
  enforce(LIMITS.hwReadMinute, reviewer.id, ctx.now);
  // Invited raters never see the rounds or batches: the app asks POST /batch for their next batch instead.
  if (!isAdmin) return json({ rater: true, admin: false, sessions: [] } satisfies HwHome);
  const { results } = await ctx.env.DB.prepare(`SELECT s.id, s.title, s.status, s.trials AS total,
      (SELECT COUNT(*) FROM hw_rating_answers a WHERE a.session_id=s.id AND a.rater_id=?1 AND a.answered_at IS NOT NULL) AS completed
    FROM hw_rating_sessions s WHERE (s.status='open' OR (?2=1 AND s.status='closed'))
      AND (s.mode<>'paint' OR s.paint_reviewer_id=?1) ORDER BY s.imported_at DESC, s.id`)
    .bind(reviewer.id, isAdmin ? 1 : 0).all<HwHome["sessions"][number]>();
  return json({ rater: true, admin: isAdmin, sessions: results } satisfies HwHome);
}

export async function next(ctx: HwCtx, session: string): Promise<Response> {
  const {id,open} = await rater(ctx, false);
  return json(await hwState(ctx.env.DB, session, id, await rangeOf(ctx.env, session, id, open)));
}

export async function answer(ctx: HwCtx, session: string, position: number): Promise<Response> {
  const {id,open} = await rater(ctx, true);
  const range = await rangeOf(ctx.env, session, id, open);
  const body = await readJson(ctx.request, range.paint ? PAINT_MAX_BODY : undefined);
  return json(await (range.paint ? answerPaint(ctx, session, id, range, position, body)
    : hwAnswer(ctx.env.DB, session, id, range, position, body, ctx.now)));
}

export async function undo(ctx: HwCtx, session: string, position: number): Promise<Response> {
  const {id,open} = await rater(ctx, true);
  const range = await rangeOf(ctx.env, session, id, open);
  if (range.paint) throw new HttpError(404, "not_found");
  return json(await hwUndo(ctx.env.DB, session, id, range, position, await readJson(ctx.request)));
}

export async function image(ctx: HwCtx, session: string, position: number, slot: number): Promise<Response> {
  const {id,open} = await rater(ctx, false);
  return hwImage(ctx.env, session, id, await rangeOf(ctx.env, session, id, open), position, slot);
}

/**
 * The rounds rater ?1 may get batches of, for a round aliased `s`: their own OCR-review rounds (joined with a round
 * invite), and handwriting rating rounds unless every invite they joined with names a round.
 */
const eligibleSql = (s: string, open: string) => `(
  (${open}=1 AND ${s}.public=1 AND ${s}.public_admission_sha256 IS NOT NULL)
  OR (${s}.public_admission_sha256 IS NULL AND EXISTS (SELECT 1 FROM hw_raters r WHERE r.reviewer_id=?1) AND (
    EXISTS (SELECT 1 FROM hw_rater_rounds rr WHERE rr.reviewer_id=?1 AND rr.session_id=${s}.id)
    OR (${s}.mode='rating' AND (NOT EXISTS (SELECT 1 FROM hw_rater_rounds rr WHERE rr.reviewer_id=?1)
      OR EXISTS (SELECT 1 FROM hw_rating_invite_claims ic JOIN hw_rating_invites iv ON iv.invite_sha256=ic.invite_sha256
        WHERE ic.reviewer_id=?1 AND iv.session_id IS NULL))))))`;

/** Open sessions' batches of this rater with answers still missing. */
const unfinishedSql = (open: string) => `SELECT b.session_id, b.batch, b.first_position, b.last_position, ${batchDoneSql} AS completed
  FROM hw_rating_batches b JOIN hw_rating_sessions s ON s.id=b.session_id AND s.status='open' AND ${eligibleSql("s",open)}
  WHERE b.rater_id=?1 AND ${batchDoneSql} < b.last_position - b.first_position + 1`;

/** After this long, a batch no longer counts toward coverage unless it is finished, or half done and touched since. */
export const HW_BATCH_STALE_MS = 24 * 3600 * 1000;

/**
 * Batch rows aliased `c` that still count toward coverage at time ?3: finished, assigned in the last day, or at least
 * half answered with an answer in the last day. Any other batch is back in the pool; its answers stay.
 */
const liveBatchSql = (() => {
  const inBatch = `FROM hw_rating_answers a WHERE a.session_id=c.session_id AND a.rater_id=c.rater_id
    AND a.answered_at IS NOT NULL AND a.position BETWEEN c.first_position AND c.last_position`;
  const done = `(SELECT COUNT(*) ${inBatch})`, size = `(c.last_position - c.first_position + 1)`;
  return `(${done} >= ${size} OR c.assigned_at > ?3 - ${HW_BATCH_STALE_MS}
    OR (${done} * 2 >= ${size} AND (SELECT MAX(a.answered_at) ${inBatch}) > ?3 - ${HW_BATCH_STALE_MS}))`;
})();

/**
 * An invited rater's current batch: the unfinished one, else a new one. A new batch is the one fewest raters are
 * covering (liveBatchSql), so every trial gets a rating before any gets a second; ties go to the newest open round,
 * then the earliest batch. A rater never gets the same batch twice. One statement, so a double click cannot hand out two.
 */
export async function hwAssign(db: D1Database, reviewer: string, now: number, open: boolean): Promise<HwBatch> {
  await db.prepare(`WITH RECURSIVE n(k) AS (SELECT 1 UNION ALL SELECT k+1 FROM n WHERE k < 1000),
    cand AS (SELECT o.id AS session_id, n.k AS batch, (n.k-1)*?2+1 AS first_position, MIN(n.k*?2, o.trials) AS last_position,
        o.imported_at, (SELECT COUNT(*) FROM hw_rating_batches c WHERE c.session_id=o.id AND c.batch=n.k AND ${liveBatchSql}
          AND NOT EXISTS (SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=c.rater_id)) AS coverage
      FROM hw_rating_sessions o JOIN n ON (n.k-1)*?2 < o.trials
      WHERE o.status='open' AND o.mode<>'paint' AND ${eligibleSql("o","?4")} AND NOT EXISTS (SELECT 1 FROM hw_rating_batches x WHERE x.session_id=o.id AND x.rater_id=?1 AND x.batch=n.k))
    INSERT INTO hw_rating_batches (session_id, rater_id, batch, first_position, last_position, assigned_at)
    SELECT session_id, ?1, batch, first_position, last_position, ?3 FROM cand
    WHERE NOT EXISTS (${unfinishedSql("?4")}) AND NOT EXISTS (SELECT 1 FROM hw_rater_drops WHERE rater_id=?1)
    ORDER BY coverage, imported_at DESC, session_id, batch LIMIT 1`).bind(reviewer, HW_BATCH_SIZE, now,Number(open)).run();
  const row = await db.prepare(`${unfinishedSql("?2")} ORDER BY b.assigned_at DESC, b.batch DESC LIMIT 1`).bind(reviewer,Number(open))
    .first<{ session_id: string; batch: number; first_position: number; last_position: number; completed: number }>();
  return row ? { session: row.session_id, total: row.last_position - row.first_position + 1, completed: row.completed } : { session: null, total: 0, completed: 0 };
}

export async function batch(ctx: HwCtx): Promise<Response> {
  const {id,open} = await rater(ctx, true);
  if (admin(ctx.env, id)) throw new HttpError(404, "not_found");
  return json(await hwAssign(ctx.env.DB, id, ctx.now, open));
}

export async function createInvite(ctx: HwCtx): Promise<Response> {
  const by = await adminOnly(ctx, true);
  const body = await readJson(ctx.request);
  const uses = body.max_uses ?? INVITE_DEFAULT_USES;
  if (typeof uses !== "number" || !Number.isSafeInteger(uses) || uses < 1 || uses > INVITE_MAX_USES) throw new HttpError(400, "invalid_uses");
  // An invite for one OCR-review round (its own volunteer cohort), or a general handwriting invite.
  const round = body.session ?? null;
  if (round !== null && (typeof round !== "string" || !(await ctx.env.DB.prepare(
    "SELECT 1 AS ok FROM hw_rating_sessions WHERE id=?1 AND mode NOT IN ('rating','paint')").bind(round).first("ok")))) {
    throw new HttpError(400, "invalid_session");
  }
  const code = base64url(crypto.getRandomValues(new Uint8Array(18)));
  const sha = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
  const expires = ctx.now + INVITE_TTL_MS;
  await ctx.env.DB.prepare(`INSERT INTO hw_rating_invites (invite_sha256,created_by,created_at,expires_at,max_uses,session_id)
    VALUES (?1,?2,?3,?4,?5,?6)`).bind(sha, by, ctx.now, expires, uses, round).run();
  return json({ url: `${ctx.url.origin}/app/#hw/join/${code}`, expires_at: new Date(expires).toISOString(), max_uses: uses } satisfies HwInvite);
}

/** A signed-in reviewer redeems an invite, once per reviewer. An unknown, used-up or expired code gets one answer. */
export async function join(ctx: HwCtx): Promise<Response> {
  enabled(ctx.env);
  const reviewer = await signedIn(ctx);
  assertSameOrigin(ctx.request);
  if (await isDropped(ctx.env,reviewer.id)) throw new HttpError(404,"not_found");
  enforce(LIMITS.writeMinute, reviewer.id, ctx.now);
  const { code } = await readJson(ctx.request);
  const already = await isRater(ctx.env, reviewer.id);
  if (already && (typeof code !== "string" || !/^[A-Za-z0-9_-]{20,40}$/.test(code))) return json({ ok: true });
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{20,40}$/.test(code)) throw new HttpError(400, "invite_invalid");
  const sha = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
  // A rater already on the roster uses an invite only to join one more round; a general invite adds nothing for them.
  if (already && !(await ctx.env.DB.prepare("SELECT 1 AS ok FROM hw_rating_invites WHERE invite_sha256=?1 AND session_id IS NOT NULL")
    .bind(sha).first("ok"))) return json({ ok: true });
  // One batch (a transaction): the claim row is written only while uses remain, and the count and roster follow it.
  const claimed = `EXISTS (SELECT 1 FROM hw_rating_invite_claims WHERE invite_sha256=?1 AND reviewer_id=?2 AND claimed_at=?3)`;
  const [claim] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(`INSERT INTO hw_rating_invite_claims (invite_sha256,reviewer_id,claimed_at)
      SELECT ?1, ?2, ?3 FROM hw_rating_invites WHERE invite_sha256=?1 AND uses < max_uses AND expires_at > ?3
        AND NOT EXISTS (SELECT 1 FROM hw_rating_invite_claims WHERE invite_sha256=?1 AND reviewer_id=?2)`).bind(sha, reviewer.id, ctx.now),
    ctx.env.DB.prepare(`UPDATE hw_rating_invites SET claimed_by=?2, claimed_at=?3,
        uses=(SELECT COUNT(*) FROM hw_rating_invite_claims WHERE invite_sha256=?1)
      WHERE invite_sha256=?1 AND ${claimed}`).bind(sha, reviewer.id, ctx.now),
    ctx.env.DB.prepare(`INSERT OR IGNORE INTO hw_raters (reviewer_id,added_at,invite_sha256)
      SELECT ?2, ?3, ?1 WHERE ${claimed}`).bind(sha, reviewer.id, ctx.now),
    ctx.env.DB.prepare(`INSERT OR IGNORE INTO hw_rater_rounds (reviewer_id,session_id,added_at)
      SELECT ?2, session_id, ?3 FROM hw_rating_invites WHERE invite_sha256=?1 AND session_id IS NOT NULL AND ${claimed}`)
      .bind(sha, reviewer.id, ctx.now),
  ]);
  if (!claim?.meta.changes && !(await isRater(ctx.env, reviewer.id))) throw new HttpError(400, "invite_invalid");
  return json({ ok: true });
}

export async function roster(ctx: HwCtx): Promise<Response> {
  await adminOnly(ctx, false);
  const { results } = await ctx.env.DB.prepare(`SELECT r.reviewer_id AS id, r.added_at,
      (SELECT COUNT(*) FROM hw_rating_answers a WHERE a.rater_id=r.reviewer_id AND a.answered_at IS NOT NULL) AS answers
    FROM (SELECT reviewer_id,MIN(added_at) AS added_at FROM (
      SELECT reviewer_id,added_at FROM hw_raters UNION ALL
      SELECT reviewer_id,accepted_at FROM open_contribution_consents
    ) GROUP BY reviewer_id) r WHERE NOT EXISTS (SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=r.reviewer_id)
    ORDER BY r.added_at`).all<{ id: string; added_at: number; answers: number }>();
  return json({ raters: results.map((r) => ({ ...r, added_at: new Date(r.added_at).toISOString() })) });
}

/** Removing a rater keeps their answers; they can rejoin only with an invite they have not used. */
export async function removeRater(ctx: HwCtx, id: string): Promise<Response> {
  await adminOnly(ctx, true);
  if (admin(ctx.env,id)) throw new HttpError(404,"not_found");
  if (openContributionEnabled(ctx.env,ctx.url)) {
    await ctx.env.DB.prepare("INSERT INTO hw_rater_drops (rater_id,dropped_at) VALUES (?1,?2) ON CONFLICT DO NOTHING").bind(id,ctx.now).run();
  } else await ctx.env.DB.prepare("DELETE FROM hw_raters WHERE reviewer_id=?1").bind(id).run();
  return roster(ctx);
}

export async function setStatus(ctx: HwCtx, session: string): Promise<Response> {
  const reviewer = await adminOnly(ctx, true);
  const { status } = await readJson(ctx.request);
  if (status !== "open" && status !== "closed") throw new HttpError(400, "invalid_status");
  const res = await ctx.env.DB.prepare("UPDATE hw_rating_sessions SET status=?2 WHERE id=?1 AND (mode<>'paint' OR paint_reviewer_id=?3)")
    .bind(session, status, reviewer).run();
  if (!res.meta.changes) throw new HttpError(404, "not_found");
  return json({ ok: true, status });
}
