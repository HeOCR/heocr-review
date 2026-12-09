/**
 * Handwriting rating (docs/runbooks/hw-rating.md). Off unless HW_RATING_ENABLED is "1". Raters are admins and
 * reviewers admitted by a one-time invite; nobody else learns that a round exists. Each rater gets their own random
 * order of a round's trials (hidden repeats placed apart from their originals) and answers it step by step, one D1
 * row per answer, and can go back step by step to change an answer.
 */
import { HW_SAME, HW_SCORES, type HwHome, type HwQueue, type HwTrial, type HwType } from "../shared/hw_rating";
import { TERMS_VERSION } from "../shared/terms";
import { HW_EXPORT_FILE, HW_EXPORT_SQL, buildOrder, hwExportLines, type HwExportRow } from "../tasks/hw_rating/schema";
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
/** Pairs wider than this (width / height) are lines, shown one above the other. */
const STACK_RATIO = 2.2;
const PRIVATE = { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" };

const completedSql = `SELECT COUNT(*) FROM hw_rating_answers WHERE round_id=?1 AND rater_id=?2 AND answered_at IS NOT NULL`;
const revisionSql = `SELECT revision FROM hw_rating_answers WHERE round_id=?1 AND rater_id=?2 AND step=`;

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

/** A rater who accepted the current terms. Anyone else gets the same 404 as a missing round. */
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

async function openRound(db: D1Database, id: string) {
  const row = await db.prepare("SELECT id FROM hw_rating_rounds WHERE id=?1 AND status='open'").bind(id).first<{ id: string }>();
  if (!row) throw new HttpError(404, "not_found");
}

const random = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;

/** Write the rater's order of the round the first time they open it. A concurrent second call writes nothing. */
export async function ensureOrder(db: D1Database, round: string, reviewer: string, rand: () => number = random) {
  const has = await db.prepare("SELECT 1 AS ok FROM hw_rating_order WHERE round_id=?1 AND rater_id=?2 LIMIT 1").bind(round, reviewer).first("ok");
  if (has === 1) return;
  const { results } = await db.prepare("SELECT position, task_id, repeat FROM hw_rating_trials WHERE round_id=?1")
    .bind(round).all<{ position: number; task_id: string; repeat: number }>();
  const original = new Map(results.filter((r) => !r.repeat).map((r) => [r.task_id, r.position]));
  const order = buildOrder(results.map((r) => ({ position: r.position, repeatOf: r.repeat ? original.get(r.task_id) ?? null : null })), rand);
  await db.prepare(`INSERT OR IGNORE INTO hw_rating_order (round_id, rater_id, step, position)
    SELECT ?1, ?2, CAST(key AS INTEGER) + 1, value FROM json_each(?3)
    WHERE NOT EXISTS (SELECT 1 FROM hw_rating_order WHERE round_id=?1 AND rater_id=?2)`).bind(round, reviewer, JSON.stringify(order)).run();
}

/** The display order is fixed per rater and trial, so reloads, retries and going back show the same sides. */
async function swapped(round: string, reviewer: string, position: number): Promise<number> {
  const salt = new TextEncoder().encode(JSON.stringify(["hw", round, reviewer, position]));
  return new Uint8Array(await crypto.subtle.digest("SHA-256", salt))[0]! % 2;
}

interface TrialRow {
  step: number; position: number; type: HwType; text: string | null; cells: number | null; grid_cols: number | null;
  grid_rows: number | null; labels: string | null; cell_order: "rtl" | "ltr" | null; width: number; height: number;
}

function trialView(round: string, row: TrialRow, revision: number): HwTrial {
  const base = `/api/hw-rating/r/${round}/t/${row.step}/image`;
  return {
    step: row.step, revision, type: row.type, text: row.text,
    images: row.type === "pair" ? [`${base}/0`, `${base}/1`] : [`${base}/0`],
    layout: row.width / row.height > STACK_RATIO ? "stack" : "side",
    grid: row.type === "sheet" ? { cells: row.cells!, cols: row.grid_cols!, rows: row.grid_rows!,
      labels: JSON.parse(row.labels!) as string[], order: row.cell_order ?? "rtl" } : null,
  };
}

export async function hwState(db: D1Database, round: string, reviewer: string): Promise<HwQueue> {
  const head = (await db.prepare(`WITH p AS (SELECT (SELECT trials FROM hw_rating_rounds WHERE id=?1) AS total, (${completedSql}) AS completed)
    SELECT total, completed, (${revisionSql} completed) AS previous_revision,
      COALESCE((${revisionSql} completed+1),0) AS current_revision, COALESCE((${revisionSql} completed+2),0) AS next_revision,
      (SELECT AVG(latency_ms) FROM hw_rating_answers WHERE round_id=?1 AND rater_id=?2 AND answered_at IS NOT NULL AND skipped=0) AS avg_ms
    FROM p`).bind(round, reviewer).first<{
      total: number; completed: number; previous_revision: number | null; current_revision: number; next_revision: number; avg_ms: number | null;
    }>())!;
  const { results } = await db.prepare(`SELECT o.step, t.position, t.type, t.text, t.cells, t.grid_cols, t.grid_rows, t.labels, t.cell_order,
      i.width, i.height
    FROM hw_rating_order o JOIN hw_rating_trials t ON t.round_id=o.round_id AND t.position=o.position
      JOIN hw_rating_images i ON i.round_id=t.round_id AND i.path=t.image_a
    WHERE o.round_id=?1 AND o.rater_id=?2 AND o.step IN (?3, ?4) ORDER BY o.step`)
    .bind(round, reviewer, head.completed + 1, head.completed + 2).all<TrialRow>();
  const at = (s: number) => results.find((r) => r.step === s);
  const current = at(head.completed + 1), next = at(head.completed + 2);
  return {
    total: head.total, completed: head.completed,
    avg_s: head.avg_ms === null ? null : Math.round(head.avg_ms / 100) / 10,
    current: current ? trialView(round, current, head.current_revision) : null,
    next: next ? trialView(round, next, head.next_revision) : null,
    previous: head.previous_revision === null ? null : { step: head.completed, revision: head.previous_revision },
  };
}

function revisionOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new HttpError(400, "invalid_answer");
  return value;
}

const bad = () => new HttpError(400, "invalid_answer");
const score = (x: unknown) => { if (!HW_SCORES.includes(x as 1)) throw bad(); return x as number; };

export async function hwAnswer(db: D1Database, round: string, reviewer: string, step: number, body: Record<string, unknown>, now: number) {
  const revision = revisionOf(body.revision);
  const { latency_ms, choice, readable, realism, bad_cells, skip, broken } = body;
  if (typeof latency_ms !== "number" || !Number.isSafeInteger(latency_ms) || latency_ms < 0 || latency_ms > 86_400_000 ||
    (skip !== undefined && typeof skip !== "boolean") || (broken !== undefined && typeof broken !== "boolean")) throw bad();
  const trial = await db.prepare(`SELECT t.position, t.type, t.cells FROM hw_rating_order o
      JOIN hw_rating_trials t ON t.round_id=o.round_id AND t.position=o.position
    WHERE o.round_id=?1 AND o.rater_id=?2 AND o.step=?3`).bind(round, reviewer, step).first<{ position: number; type: HwType; cells: number | null }>();
  if (!trial) throw new HttpError(404, "not_found");
  const swap = trial.type === "pair" ? await swapped(round, reviewer, trial.position) : 0;
  const answer = { choice: null as number | null, readable: null as number | null, realism: null as number | null, bad_cells: null as string | null };
  if (skip === true || broken === true) {
    if ([choice, readable, realism, bad_cells].some((x) => x !== undefined)) throw bad();
  } else if (trial.type === "pair") {
    if (choice !== 0 && choice !== 1 && choice !== HW_SAME) throw bad();
    answer.choice = choice === HW_SAME ? HW_SAME : choice ^ swap;
  } else if (trial.type === "line") {
    if (typeof readable !== "boolean") throw bad();
    answer.readable = readable ? 1 : 0;
    answer.realism = score(realism);
  } else {
    answer.realism = score(realism);
    const cells = bad_cells ?? [];
    if (!Array.isArray(cells) || cells.length > trial.cells! || new Set(cells).size !== cells.length ||
      !cells.every((c) => Number.isInteger(c) && c >= 0 && c < trial.cells!)) throw bad();
    answer.bad_cells = JSON.stringify([...(cells as number[])].sort((a, b) => a - b));
  }
  // The step and revision predicates are in the write, so a retry or a stale tab cannot answer another trial.
  await db.prepare(`INSERT INTO hw_rating_answers (round_id,rater_id,step,position,revision,choice,readable,realism,bad_cells,
      skipped,broken,swapped,changed,latency_ms,answered_at)
    SELECT ?1,?2,?3,?4,?5+1,?6,?7,?8,?9,?10,?11,?12,0,?13,?14
    WHERE ?3=(${completedSql})+1 AND ?5=COALESCE((${revisionSql} ?3),0)
      AND EXISTS (SELECT 1 FROM hw_rating_rounds WHERE id=?1 AND status='open')
    ON CONFLICT(round_id,rater_id,step) DO UPDATE SET revision=excluded.revision, choice=excluded.choice,
      readable=excluded.readable, realism=excluded.realism, bad_cells=excluded.bad_cells, skipped=excluded.skipped,
      broken=excluded.broken, swapped=excluded.swapped, changed=hw_rating_answers.changed+1,
      latency_ms=excluded.latency_ms, answered_at=excluded.answered_at`)
    .bind(round, reviewer, step, trial.position, revision, answer.choice, answer.readable, answer.realism, answer.bad_cells,
      skip === true || broken === true ? 1 : 0, broken === true ? 1 : 0, swap, latency_ms, now).run();
  return hwState(db, round, reviewer);
}

/** Go back one step: the last answer is cleared and its trial shown again; answering it again counts as a change. */
export async function hwUndo(db: D1Database, round: string, reviewer: string, step: number, body: Record<string, unknown>) {
  const revision = revisionOf(body.revision);
  await db.prepare(`UPDATE hw_rating_answers SET revision=revision+1, choice=NULL, readable=NULL, realism=NULL, bad_cells=NULL,
      skipped=0, broken=0, latency_ms=NULL, answered_at=NULL
    WHERE round_id=?1 AND rater_id=?2 AND step=?3 AND revision=?4 AND answered_at IS NOT NULL AND ?3=(${completedSql})
      AND EXISTS (SELECT 1 FROM hw_rating_rounds WHERE id=?1 AND status='open')`)
    .bind(round, reviewer, step, revision).run();
  return hwState(db, round, reviewer);
}

/** Only the previous, current and next step's images are served, from the private bucket, never cached or indexed. */
export async function hwImage(env: Env, round: string, reviewer: string, step: number, slot: number): Promise<Response> {
  const row = await env.DB.prepare(`SELECT t.position, t.type, ia.r2_key AS key_a, ia.content_type AS type_a, ib.r2_key AS key_b, ib.content_type AS type_b
    FROM hw_rating_order o JOIN hw_rating_trials t ON t.round_id=o.round_id AND t.position=o.position
      JOIN hw_rating_images ia ON ia.round_id=t.round_id AND ia.path=t.image_a
      LEFT JOIN hw_rating_images ib ON ib.round_id=t.round_id AND ib.path=t.image_b
    WHERE o.round_id=?1 AND o.rater_id=?2 AND o.step=?3 AND ?3 BETWEEN (${completedSql}) AND (${completedSql})+2`)
    .bind(round, reviewer, step).first<{ position: number; type: HwType; key_a: string; type_a: string; key_b: string | null; type_b: string | null }>();
  if (!row || (row.type !== "pair" && slot !== 0) || !env.RESTRICTED_REFERENCE_MEDIA) throw new HttpError(404, "not_found");
  const second = row.type === "pair" && (slot === 1) !== (await swapped(round, reviewer, row.position) === 1);
  const object = await env.RESTRICTED_REFERENCE_MEDIA.get(second ? row.key_b! : row.key_a);
  if (!object) throw new HttpError(404, "not_found");
  return new Response(object.body, { headers: {
    ...PRIVATE, "content-type": (second ? row.type_b : row.type_a) ?? "application/octet-stream",
    "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
  } });
}

// ---- Routes ----

export async function home(ctx: HwCtx): Promise<Response> {
  enabled(ctx.env);
  const reviewer = await signedIn(ctx);
  const isAdmin = admin(ctx.env, reviewer.id);
  if (!(await isRater(ctx.env, reviewer.id))) return json({ rater: false, admin: false, self: null, rounds: [] } satisfies HwHome);
  enforce(LIMITS.hwReadMinute, reviewer.id, ctx.now);
  const [rounds, done] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(`SELECT id, title, status, trials AS total FROM hw_rating_rounds
      WHERE status='open' OR (?1=1 AND status='closed') ORDER BY imported_at DESC, id`).bind(isAdmin ? 1 : 0),
    ctx.env.DB.prepare(`SELECT a.round_id, a.rater_id AS id, COUNT(*) AS done FROM hw_rating_answers a
      JOIN hw_rating_rounds r ON r.id=a.round_id AND (r.status='open' OR (?1=1 AND r.status='closed'))
      WHERE a.answered_at IS NOT NULL GROUP BY a.round_id, a.rater_id ORDER BY a.rater_id`).bind(isAdmin ? 1 : 0),
  ]);
  const counts = done!.results as { round_id: string; id: string; done: number }[];
  const list = (rounds!.results as { id: string; title: string; status: "open" | "closed"; total: number }[]).map((r) => {
    const raters = counts.filter((c) => c.round_id === r.id).map(({ id, done: n }) => ({ id, done: n }));
    return { ...r, completed: raters.find((c) => c.id === reviewer.id)?.done ?? 0, raters };
  });
  return json({ rater: true, admin: isAdmin, self: reviewer.id, rounds: list } satisfies HwHome);
}

export async function next(ctx: HwCtx, round: string): Promise<Response> {
  const reviewer = await rater(ctx, false);
  await openRound(ctx.env.DB, round);
  await ensureOrder(ctx.env.DB, round, reviewer);
  return json(await hwState(ctx.env.DB, round, reviewer));
}

export async function answer(ctx: HwCtx, round: string, step: number): Promise<Response> {
  const reviewer = await rater(ctx, true);
  await openRound(ctx.env.DB, round);
  return json(await hwAnswer(ctx.env.DB, round, reviewer, step, await readJson(ctx.request), ctx.now));
}

export async function undo(ctx: HwCtx, round: string, step: number): Promise<Response> {
  const reviewer = await rater(ctx, true);
  await openRound(ctx.env.DB, round);
  return json(await hwUndo(ctx.env.DB, round, reviewer, step, await readJson(ctx.request)));
}

export async function image(ctx: HwCtx, round: string, step: number, slot: number): Promise<Response> {
  const reviewer = await rater(ctx, false);
  await openRound(ctx.env.DB, round);
  return hwImage(ctx.env, round, reviewer, step, slot);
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

export async function setStatus(ctx: HwCtx, round: string): Promise<Response> {
  await adminOnly(ctx, true);
  const { status } = await readJson(ctx.request);
  if (status !== "open" && status !== "closed") throw new HttpError(400, "invalid_status");
  const res = await ctx.env.DB.prepare("UPDATE hw_rating_rounds SET status=?2 WHERE id=?1").bind(round, status).run();
  if (!res.meta.changes) throw new HttpError(404, "not_found");
  return json({ ok: true, status });
}

export async function exportLines(db: D1Database, round: string): Promise<string[]> {
  const meta = await db.prepare("SELECT id, round_sha256, manifest_sha256 FROM hw_rating_rounds WHERE id=?1")
    .bind(round).first<{ id: string; round_sha256: string; manifest_sha256: string | null }>();
  if (!meta) throw new HttpError(404, "not_found");
  const { results } = await db.prepare(HW_EXPORT_SQL).bind(round).all<HwExportRow>();
  return hwExportLines(meta, results);
}

export async function exportRoute(ctx: HwCtx, round: string): Promise<Response> {
  await adminOnly(ctx, false);
  const lines = await exportLines(ctx.env.DB, round);
  return new Response(lines.map((l) => l + "\n").join(""), { headers: {
    ...PRIVATE, "content-type": "application/x-ndjson; charset=utf-8",
    "content-disposition": `attachment; filename="${round}-${HW_EXPORT_FILE}"`,
  } });
}
