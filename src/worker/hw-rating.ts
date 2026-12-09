/**
 * Handwriting realism rating (docs/runbooks/hw-rating.md). Off unless HW_RATING_ENABLED is "1". Raters are admins and
 * reviewers admitted by a one-time invite; nobody else learns that a session exists. Each rater answers a session's
 * trials in order, one D1 row per answer, with undo of the last answer.
 */
import { HW_SCORES, HW_TIE, type HwHome, type HwQueue, type HwTrial } from "../shared/hw_rating";
import { TERMS_VERSION } from "../shared/terms";
import { HW_EXPORT_FILE, HW_EXPORT_SQL, hwExport, type HwExportRow } from "../tasks/hw_rating/schema";
import { readSession } from "./auth/session";
import { base64url, hex } from "./crypto";
import { getReviewer, type ReviewerRow } from "./db";
import type { Env } from "./env";
import { HttpError, assertSameOrigin, json, readJson } from "./http";
import { LIMITS, enforce } from "./ratelimit";

export interface HwCtx {
  env: Env;
  request: Request;
  url: URL;
  now: number;
}

export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;

const completedSql = `SELECT COUNT(*) FROM hw_rating_answers WHERE session_id=?1 AND rater_id=?2 AND answered_at IS NOT NULL`;
const revisionSql = `SELECT revision FROM hw_rating_answers WHERE session_id=?1 AND rater_id=?2 AND position=`;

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

/** A rater who accepted the current terms. Anyone else gets the same 404 as a missing session. */
async function rater(ctx: HwCtx, write: boolean): Promise<string> {
  enabled(ctx.env);
  const reviewer = await signedIn(ctx);
  if (!(await isRater(ctx.env, reviewer.id))) throw new HttpError(404, "not_found");
  if (reviewer.terms_version !== TERMS_VERSION) throw new HttpError(403, "terms_required");
  if (write) assertSameOrigin(ctx.request);
  enforce(write ? LIMITS.hwWriteMinute : LIMITS.hwReadMinute, reviewer.id, ctx.now);
  return reviewer.id;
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
  const row = await db.prepare("SELECT id FROM hw_rating_sessions WHERE id=?1 AND status='open'").bind(id).first<{ id: string }>();
  if (!row) throw new HttpError(404, "not_found");
}

/** The display order is fixed per rater and trial, so reloads, retries and undo show the same sides. */
async function swapped(session: string, reviewer: string, position: number): Promise<number> {
  const salt = new TextEncoder().encode(JSON.stringify(["hw", session, reviewer, position]));
  return new Uint8Array(await crypto.subtle.digest("SHA-256", salt))[0]! % 2;
}

interface TrialRow { position: number; kind: "pair" | "score"; unit: "glyph" | "line"; prompt: string | null }

function trialView(session: string, row: TrialRow, revision: number): HwTrial {
  const base = `/api/hw-rating/s/${session}/t/${row.position}/image`;
  return {
    position: row.position, revision, kind: row.kind, unit: row.unit, prompt: row.prompt,
    images: row.kind === "pair" ? [`${base}/0`, `${base}/1`] : [`${base}/0`],
  };
}

export async function hwState(db: D1Database, session: string, reviewer: string): Promise<HwQueue> {
  const head = (await db.prepare(`WITH p AS (SELECT (SELECT trials FROM hw_rating_sessions WHERE id=?1) AS total, (${completedSql}) AS completed)
    SELECT total, completed, (${revisionSql} completed) AS previous_revision,
      COALESCE((${revisionSql} completed+1),0) AS current_revision, COALESCE((${revisionSql} completed+2),0) AS next_revision
    FROM p`).bind(session, reviewer).first<{
      total: number; completed: number; previous_revision: number | null; current_revision: number; next_revision: number;
    }>())!;
  const { results } = await db.prepare(`SELECT position, kind, unit, prompt FROM hw_rating_trials
    WHERE session_id=?1 AND position IN (?2, ?3) ORDER BY position`).bind(session, head.completed + 1, head.completed + 2).all<TrialRow>();
  const at = (p: number) => results.find((r) => r.position === p);
  const current = at(head.completed + 1), next = at(head.completed + 2);
  return {
    total: head.total, completed: head.completed,
    current: current ? trialView(session, current, head.current_revision) : null,
    next: next ? trialView(session, next, head.next_revision) : null,
    previous: head.previous_revision === null ? null : { position: head.completed, revision: head.previous_revision },
  };
}

function revisionOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new HttpError(400, "invalid_answer");
  return value;
}

export async function hwAnswer(db: D1Database, session: string, reviewer: string, position: number, body: Record<string, unknown>, now: number) {
  const revision = revisionOf(body.revision);
  const { latency_ms, value, skip, flag } = body;
  if (typeof latency_ms !== "number" || !Number.isSafeInteger(latency_ms) || latency_ms < 0 || latency_ms > 86_400_000 ||
    (skip !== undefined && typeof skip !== "boolean") || (flag !== undefined && typeof flag !== "boolean")) {
    throw new HttpError(400, "invalid_answer");
  }
  const trial = await db.prepare("SELECT kind FROM hw_rating_trials WHERE session_id=?1 AND position=?2")
    .bind(session, position).first<{ kind: "pair" | "score" }>();
  if (!trial) throw new HttpError(404, "not_found");
  const swap = trial.kind === "pair" ? await swapped(session, reviewer, position) : 0;
  let stored: number | null = null;
  if (skip === true) {
    if (value !== undefined) throw new HttpError(400, "invalid_answer");
  } else if (trial.kind === "pair") {
    if (value !== 0 && value !== 1 && value !== HW_TIE) throw new HttpError(400, "invalid_answer");
    stored = value === HW_TIE ? HW_TIE : value ^ swap;
  } else {
    if (!HW_SCORES.includes(value as 1)) throw new HttpError(400, "invalid_answer");
    stored = value as number;
  }
  // The position and revision predicates are in the write, so a retry or a stale tab cannot answer another trial.
  await db.prepare(`INSERT INTO hw_rating_answers (session_id,rater_id,position,revision,value,skipped,flagged,swapped,latency_ms,answered_at)
    SELECT ?1,?2,?3,?4+1,?5,?6,?7,?8,?9,?10
    WHERE ?3=(${completedSql})+1 AND ?4=COALESCE((${revisionSql} ?3),0)
      AND EXISTS (SELECT 1 FROM hw_rating_sessions WHERE id=?1 AND status='open')
    ON CONFLICT(session_id,rater_id,position) DO UPDATE SET revision=excluded.revision, value=excluded.value,
      skipped=excluded.skipped, flagged=excluded.flagged, swapped=excluded.swapped, latency_ms=excluded.latency_ms,
      answered_at=excluded.answered_at`)
    .bind(session, reviewer, position, revision, stored, skip === true ? 1 : 0, flag === true ? 1 : 0, swap, latency_ms, now).run();
  return hwState(db, session, reviewer);
}

export async function hwUndo(db: D1Database, session: string, reviewer: string, position: number, body: Record<string, unknown>) {
  const revision = revisionOf(body.revision);
  await db.prepare(`UPDATE hw_rating_answers SET revision=revision+1, value=NULL, skipped=0, flagged=0, latency_ms=NULL, answered_at=NULL
    WHERE session_id=?1 AND rater_id=?2 AND position=?3 AND revision=?4 AND answered_at IS NOT NULL AND ?3=(${completedSql})
      AND EXISTS (SELECT 1 FROM hw_rating_sessions WHERE id=?1 AND status='open')`)
    .bind(session, reviewer, position, revision).run();
  return hwState(db, session, reviewer);
}

/** Only the previous, current and next trial's images are served, from the private bucket, never cached. */
export async function hwImage(env: Env, session: string, reviewer: string, position: number, slot: number): Promise<Response> {
  const row = await env.DB.prepare(`SELECT t.kind, ia.r2_key AS key_a, ia.content_type AS type_a, ib.r2_key AS key_b, ib.content_type AS type_b
    FROM hw_rating_trials t
      JOIN hw_rating_items ia ON ia.session_id=t.session_id AND ia.item_id=t.item_a
      LEFT JOIN hw_rating_items ib ON ib.session_id=t.session_id AND ib.item_id=t.item_b
    WHERE t.session_id=?1 AND t.position=?3 AND ?3 BETWEEN (${completedSql}) AND (${completedSql})+2`)
    .bind(session, reviewer, position).first<{ kind: string; key_a: string; type_a: string; key_b: string | null; type_b: string | null }>();
  if (!row || (row.kind === "score" && slot !== 0) || !env.RESTRICTED_REFERENCE_MEDIA) throw new HttpError(404, "not_found");
  const second = row.kind === "pair" && (slot === 1) !== (await swapped(session, reviewer, position) === 1);
  const object = await env.RESTRICTED_REFERENCE_MEDIA.get(second ? row.key_b! : row.key_a);
  if (!object) throw new HttpError(404, "not_found");
  return new Response(object.body, { headers: {
    "content-type": (second ? row.type_b : row.type_a) ?? "application/octet-stream",
    "cache-control": "private, no-store", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
  } });
}

// ---- Routes ----

export async function home(ctx: HwCtx): Promise<Response> {
  enabled(ctx.env);
  const reviewer = await signedIn(ctx);
  const isAdmin = admin(ctx.env, reviewer.id);
  if (!(await isRater(ctx.env, reviewer.id))) return json({ rater: false, admin: false, sessions: [] } satisfies HwHome);
  enforce(LIMITS.hwReadMinute, reviewer.id, ctx.now);
  const { results } = await ctx.env.DB.prepare(`SELECT s.id, s.title, s.status, s.trials AS total,
      (SELECT COUNT(*) FROM hw_rating_answers a WHERE a.session_id=s.id AND a.rater_id=?1 AND a.answered_at IS NOT NULL) AS completed
    FROM hw_rating_sessions s WHERE s.status='open' OR (?2=1 AND s.status='closed') ORDER BY s.imported_at DESC, s.id`)
    .bind(reviewer.id, isAdmin ? 1 : 0).all<HwHome["sessions"][number]>();
  return json({ rater: true, admin: isAdmin, sessions: results } satisfies HwHome);
}

export async function next(ctx: HwCtx, session: string): Promise<Response> {
  const reviewer = await rater(ctx, false);
  await openSession(ctx.env.DB, session);
  return json(await hwState(ctx.env.DB, session, reviewer));
}

export async function answer(ctx: HwCtx, session: string, position: number): Promise<Response> {
  const reviewer = await rater(ctx, true);
  await openSession(ctx.env.DB, session);
  return json(await hwAnswer(ctx.env.DB, session, reviewer, position, await readJson(ctx.request), ctx.now));
}

export async function undo(ctx: HwCtx, session: string, position: number): Promise<Response> {
  const reviewer = await rater(ctx, true);
  await openSession(ctx.env.DB, session);
  return json(await hwUndo(ctx.env.DB, session, reviewer, position, await readJson(ctx.request)));
}

export async function image(ctx: HwCtx, session: string, position: number, slot: number): Promise<Response> {
  const reviewer = await rater(ctx, false);
  await openSession(ctx.env.DB, session);
  return hwImage(ctx.env, session, reviewer, position, slot);
}

export async function createInvite(ctx: HwCtx): Promise<Response> {
  const by = await adminOnly(ctx, true);
  const code = base64url(crypto.getRandomValues(new Uint8Array(18)));
  const sha = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
  const expires = ctx.now + INVITE_TTL_MS;
  await ctx.env.DB.prepare("INSERT INTO hw_rating_invites (invite_sha256,created_by,created_at,expires_at) VALUES (?1,?2,?3,?4)")
    .bind(sha, by, ctx.now, expires).run();
  return json({ url: `${ctx.url.origin}/app/#hw/join/${code}`, expires_at: new Date(expires).toISOString() });
}

/** A signed-in reviewer redeems a one-time invite. An unknown, used or expired code gets one answer. */
export async function join(ctx: HwCtx): Promise<Response> {
  enabled(ctx.env);
  const reviewer = await signedIn(ctx);
  assertSameOrigin(ctx.request);
  enforce(LIMITS.writeMinute, reviewer.id, ctx.now);
  const { code } = await readJson(ctx.request);
  if (await isRater(ctx.env, reviewer.id)) return json({ ok: true });
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{20,40}$/.test(code)) throw new HttpError(400, "invite_invalid");
  const sha = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
  const [claim] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(`UPDATE hw_rating_invites SET claimed_by=?2, claimed_at=?3
      WHERE invite_sha256=?1 AND claimed_by IS NULL AND expires_at > ?3`).bind(sha, reviewer.id, ctx.now),
    ctx.env.DB.prepare(`INSERT OR IGNORE INTO hw_raters (reviewer_id,added_at,invite_sha256)
      SELECT ?2, ?3, ?1 FROM hw_rating_invites WHERE invite_sha256=?1 AND claimed_by=?2 AND claimed_at=?3`).bind(sha, reviewer.id, ctx.now),
  ]);
  if (!claim?.meta.changes) throw new HttpError(400, "invite_invalid");
  return json({ ok: true });
}

export async function roster(ctx: HwCtx): Promise<Response> {
  await adminOnly(ctx, false);
  const { results } = await ctx.env.DB.prepare(`SELECT r.reviewer_id AS id, r.added_at,
      (SELECT COUNT(*) FROM hw_rating_answers a WHERE a.rater_id=r.reviewer_id AND a.answered_at IS NOT NULL) AS answers
    FROM hw_raters r ORDER BY r.added_at`).all<{ id: string; added_at: number; answers: number }>();
  return json({ raters: results.map((r) => ({ ...r, added_at: new Date(r.added_at).toISOString() })) });
}

/** Removing a rater keeps their answers; they can rejoin only with a new invite. */
export async function removeRater(ctx: HwCtx, id: string): Promise<Response> {
  await adminOnly(ctx, true);
  await ctx.env.DB.prepare("DELETE FROM hw_raters WHERE reviewer_id=?1").bind(id).run();
  return roster(ctx);
}

export async function setStatus(ctx: HwCtx, session: string): Promise<Response> {
  await adminOnly(ctx, true);
  const { status } = await readJson(ctx.request);
  if (status !== "open" && status !== "closed") throw new HttpError(400, "invalid_status");
  const res = await ctx.env.DB.prepare("UPDATE hw_rating_sessions SET status=?2 WHERE id=?1").bind(session, status).run();
  if (!res.meta.changes) throw new HttpError(404, "not_found");
  return json({ ok: true, status });
}

export async function exportRatings(db: D1Database, session: string, now: number) {
  const meta = await db.prepare("SELECT id, title, manifest_sha256, trials FROM hw_rating_sessions WHERE id=?1")
    .bind(session).first<{ id: string; title: string; manifest_sha256: string; trials: number }>();
  if (!meta) throw new HttpError(404, "not_found");
  const [rows, items] = await db.batch([
    db.prepare(HW_EXPORT_SQL).bind(session),
    db.prepare("SELECT item_id, unit, sha256, meta_json FROM hw_rating_items WHERE session_id=?1 ORDER BY item_id").bind(session),
  ]);
  return hwExport(meta, rows!.results as unknown as HwExportRow[],
    items!.results as unknown as { item_id: string; unit: "glyph" | "line"; sha256: string; meta_json: string }[], new Date(now).toISOString());
}

export async function exportRoute(ctx: HwCtx, session: string): Promise<Response> {
  await adminOnly(ctx, false);
  return json(await exportRatings(ctx.env.DB, session, ctx.now), 200, {
    "content-disposition": `attachment; filename="${session}-${HW_EXPORT_FILE}"`, "cache-control": "private, no-store",
  });
}
