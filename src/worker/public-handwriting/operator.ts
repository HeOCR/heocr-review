import type { Ctx } from "../api";
import { hash } from "../contributor/config";
import { json, readBytes, readJson } from "../http";
import { sanitizePhoto } from "../ph1/photo";
import { UnsupportedPhoto } from "../ph1/exif";
import { ASSENT_SHA, LINE_SHA, METHOD, SHEETS, cleanKey, codeFor, coverKey, linesKey, sheetKey, sheetSlot } from "../../shared/public-handwriting";
import type { Storage } from "./contribution";
import { COVER_MAX_AGE, DAY, digest, fail, headers, photoLimit, type Role } from "./policy";

const reasons = new Set(["missing_line", "unreadable", "wrong_code", "wrong_wording", "not_handwritten",
  "wrong_cover", "recurring_hand", "unclear"]);
const expired = `EXISTS (SELECT 1 FROM public_hw_slots s WHERE s.n=public_hw_codes.n
  AND s.started_at<=?)`;

async function remove(bucket: R2Bucket, ...keys: string[]) {
  await bucket.delete(keys);
  for (const key of keys) if (await bucket.head(key)) return fail(503, "deletion_unverified");
}

export async function finishDeletion(db: D1Database, storage: Storage, n: number, now: number) {
  const row = await db.prepare("SELECT delete_pending FROM public_hw_codes WHERE n=?").bind(n)
    .first<{ delete_pending: string | null }>();
  const pending = row?.delete_pending;
  if (!pending) return;
  const code = codeFor(n);
  await remove(storage.covers, coverKey(code));
  // Every possible sheet of the code, so a multi-sheet code leaves nothing behind.
  if (pending !== "accepted" && pending !== "held") {
    await remove(storage.staging, ...SHEETS.flatMap((sheet) => [sheetKey(code, sheet), cleanKey(code, sheet)]));
  }
  await db.prepare(`UPDATE public_hw_codes SET outcome=?,delete_pending=NULL,cover_deleted_at=?
    WHERE n=? AND delete_pending=?`).bind(pending, now, n, pending).run();
}

export async function sweep(db: D1Database, storage: Storage, now: number) {
  // The cover-only bucket also needs a lifecycle rule independent of the Worker.
  // Fail closed when a required second read never arrived. No consent decision is invented for expiry.
  await db.prepare(`UPDATE public_hw_codes SET delete_pending=CASE WHEN received_at IS NULL THEN 'rejected' ELSE 'held' END
    WHERE outcome IS NULL AND delete_pending IS NULL AND ${expired}`).bind(now - COVER_MAX_AGE).run();
  const pending = await db.prepare(`SELECT n FROM public_hw_codes WHERE delete_pending IS NOT NULL
    ORDER BY n LIMIT 8`).all<{ n: number }>();
  const results = await Promise.allSettled(pending.results.map(({ n }) => finishDeletion(db, storage, n, now)));
  await db.prepare("DELETE FROM public_hw_daily WHERE day<?").bind(new Date(now).toISOString().slice(0, 10)).run();
  if (results.some((result) => result.status === "rejected")) throw new Error("public handwriting deletion needs retry");
}

function pendingSql(who: "primary" | "audit") {
  const undecided = who === "audit" ? "audit_seq IS NOT NULL AND audit_decision IS NULL" : "primary_decision IS NULL";
  return `received_at IS NOT NULL AND outcome IS NULL AND delete_pending IS NULL AND ${undecided}
    AND NOT ${expired}`;
}

export async function queue(ctx: Ctx, who: "primary" | "audit") {
  const { results } = await ctx.env.DB.prepare(`SELECT n FROM public_hw_codes
    WHERE ${pendingSql(who)} ORDER BY received_seq LIMIT 25`).bind(ctx.now - COVER_MAX_AGE).all<{ n: number }>();
  // Identical shape for both roles. The second agent never sees the first decision or reason.
  return json({ covers: results.map(({ n }) => codeFor(n)) }, 200, headers);
}

async function photo(bucket: R2Bucket, key: string) {
  const item = await bucket.get(key);
  const type = item?.httpMetadata?.contentType ?? "";
  if (!item || !["image/png", "image/jpeg", "image/heic"].includes(type)) return fail(404, "not_found");
  return new Response(item.body, { headers: { ...headers, "content-type": type } });
}

export async function openCover(ctx: Ctx, storage: Storage, who: "primary" | "audit", n: number) {
  const row = await ctx.env.DB.prepare(`SELECT n FROM public_hw_codes WHERE n=? AND ${pendingSql(who)}`)
    .bind(n, ctx.now - COVER_MAX_AGE).first();
  if (!row) return fail(404, "not_found");
  return photo(storage.covers, coverKey(codeFor(n)));
}

export async function decide(ctx: Ctx, storage: Storage, who: "primary" | "audit", n: number) {
  const { decision, reason } = await readJson(ctx.request, 512);
  if ((decision !== "accept" && decision !== "reject") ||
      (decision === "accept" ? reason !== undefined : typeof reason !== "string" || !reasons.has(reason))) {
    return fail(400, "invalid_decision");
  }
  const db = ctx.env.DB;
  const decisionCol = who === "audit" ? "audit_decision" : "primary_decision";
  const reasonCol = who === "audit" ? "audit_reason" : "reject_reason";
  const [saved] = await db.batch([
    db.prepare(`UPDATE public_hw_codes SET ${decisionCol}=?,${reasonCol}=?
      WHERE n=? AND ${pendingSql(who)} RETURNING n`)
      .bind(decision, typeof reason === "string" ? reason : null, n, ctx.now - COVER_MAX_AGE),
    db.prepare(`UPDATE public_hw_codes SET delete_pending=CASE
        WHEN replacement=1 OR (audit_seq IS NOT NULL AND primary_decision<>audit_decision) THEN 'held'
        WHEN primary_decision='accept' THEN 'accepted'
        ELSE 'rejected' END
      WHERE n=? AND outcome IS NULL AND delete_pending IS NULL AND primary_decision IS NOT NULL
        AND (audit_seq IS NULL OR audit_decision IS NOT NULL)`).bind(n),
  ]);
  if (!saved?.results.length) {
    const recorded = await db.prepare(`SELECT n FROM public_hw_codes
      WHERE n=? AND ${decisionCol}=? AND ${reasonCol} IS ?`)
      .bind(n, decision, typeof reason === "string" ? reason : null).first();
    if (!recorded) return fail(409, "not_pending");
  }
  await finishDeletion(db, storage, n, ctx.now);
  // Keep the duplicate result blind even when this action completes the pair.
  return json({ recorded: true }, 200, headers);
}

export async function stats(ctx: Ctx) {
  const from = ctx.url.searchParams.get("from") ?? "";
  const start = Date.parse(`${from}T00:00:00Z`);
  if (!/^\d{4}-\d\d-\d\d$/.test(from) || Number.isNaN(start) || new Date(start).toISOString().slice(0, 10) !== from) {
    return fail(400, "invalid_week");
  }
  const { results } = await ctx.env.DB.prepare(`SELECT outcome, reject_reason,
    audit_decision IS NOT NULL AND primary_decision IS NOT NULL AS paired,
    audit_decision<>primary_decision AS disagreed, COUNT(*) AS count
    FROM public_hw_codes WHERE received_at>=? AND received_at<?
    GROUP BY outcome, reject_reason, paired, disagreed`).bind(start, start + 7 * DAY)
    .all<{ outcome: string | null; reject_reason: string | null; paired: number; disagreed: number | null; count: number }>();
  const rejected: Record<string, number> = {};
  let received = 0, accepted = 0, pairs = 0, disagreements = 0;
  for (const row of results) {
    received += row.count;
    if (row.outcome === "accepted" || row.outcome === "quality_dropped") accepted += row.count;
    if (row.outcome === "rejected" && row.reject_reason) rejected[row.reject_reason] = row.count + (rejected[row.reject_reason] ?? 0);
    if (row.paired) pairs += row.count;
    if (row.disagreed) disagreements += row.count;
  }
  return json({ from, received, accepted, rejected, duplicate_pairs: pairs, disagreements }, 200, headers);
}

async function accepted(ctx: Ctx, n: number) {
  const row = await ctx.env.DB.prepare(`SELECT split, pdf_sha, lines_sha, received_at, clean_sha, sheets
    FROM public_hw_codes WHERE n=? AND outcome='accepted' AND delete_pending IS NULL AND cover_deleted_at IS NOT NULL`)
    .bind(n).first<{split: string; pdf_sha: string; lines_sha: string; received_at: number; clean_sha: string | null; sheets: number}>();
  return row ?? fail(404, "not_found");
}

/** A sheet's clean crop hash: sheet 1 on the code row (as before), sheets 2-5 on their slot rows. */
async function cleanShaOf(ctx: Ctx, n: number, sheet: number, codeSha: string | null) {
  if (sheet === 1) return codeSha;
  return ctx.env.DB.prepare("SELECT clean_sha FROM public_hw_slots WHERE n=? AND slot=?").bind(n, sheetSlot(sheet))
    .first<string | null>("clean_sha");
}

export async function intake(ctx: Ctx, storage: Storage, n: number, action: string, sheet = 1) {
  const code = codeFor(n);
  if (action === "withdraw" && ctx.request.method === "POST") {
    const row = await ctx.env.DB.prepare(`UPDATE public_hw_codes SET delete_pending='withdrawn'
      WHERE n=? AND issued_at IS NOT NULL AND outcome IS NOT 'withdrawn' RETURNING n`).bind(n).first();
    if (row) await finishDeletion(ctx.env.DB, storage, n, ctx.now);
    return json({ withdrawn: true }, 200, headers);
  }
  if (action === "discard" && ctx.request.method === "POST") {
    const dropped = await ctx.env.DB.prepare(`UPDATE public_hw_codes SET delete_pending='quality_dropped'
      WHERE n=? AND outcome='accepted' AND delete_pending IS NULL RETURNING n`).bind(n).first();
    if (!dropped) {
      const recorded = await ctx.env.DB.prepare(`SELECT n FROM public_hw_codes WHERE n=?
        AND (outcome='quality_dropped' OR delete_pending='quality_dropped')`).bind(n).first();
      if (!recorded) return fail(404, "not_found");
    }
    await finishDeletion(ctx.env.DB, storage, n, ctx.now);
    return json({ discarded: true }, 200, headers);
  }
  const row = await accepted(ctx, n);
  if (sheet > row.sheets) return fail(404, "not_found");
  if (ctx.request.method === "GET" && action === "sheet") return photo(storage.staging, sheetKey(code, sheet));
  if (ctx.request.method === "GET" && action === "clean") {
    if (!await cleanShaOf(ctx, n, sheet, row.clean_sha)) return fail(404, "not_found");
    return photo(storage.staging, cleanKey(code, sheet));
  }
  if (ctx.request.method === "GET" && action === "record") {
    const prompts = await storage.staging.get(linesKey(code));
    if (!prompts || prompts.size > 65536) return fail(503, "prompts_unavailable");
    const body = await prompts.text();
    if (await hash(body) !== row.lines_sha) return fail(503, "prompts_unavailable");
    const { clean_sha, ...record } = row;
    // Lines are in sheet order, ten per sheet; sheet_clean_sha256[k-1] is sheet k's crop (null until it is cleaned).
    const crops = await Promise.all(SHEETS.filter((k) => k <= row.sheets).map((k) => cleanShaOf(ctx, n, k, clean_sha)));
    return json({ code, ...record, clean_sha256: clean_sha, sheet_clean_sha256: crops, lines: JSON.parse(body) as string[],
      consent: { text_sha256: ASSENT_SHA, template_sha256: LINE_SHA, method: METHOD, decision: "accept",
        received_date: new Date(row.received_at).toISOString().slice(0, 10) } }, 200, headers);
  }
  if (ctx.request.method === "PUT" && action === "clean") {
    if (ctx.request.headers.get("content-type") !== "application/octet-stream") return fail(415, "bad_photo");
    let file: ReturnType<typeof sanitizePhoto>;
    try {
      file = sanitizePhoto(await readBytes(ctx.request, photoLimit, "bad_photo"), true);
    } catch (error) {
      if (error instanceof UnsupportedPhoto) return fail(415, "bad_photo");
      throw error;
    }
    if (file.mime !== "image/png" && file.mime !== "image/jpeg") return fail(415, "bad_photo");
    const sha = await hash(file.bytes as Uint8Array<ArrayBuffer>);
    const key = cleanKey(code, sheet);
    const raw = await storage.staging.head(sheetKey(code, sheet));
    if (!raw && !await storage.staging.head(key)) return fail(404, "not_found");
    const sourceSha = raw?.customMetadata?.sha;
    if (sourceSha === sha) return fail(409, "crop_unchanged");
    const put = await storage.staging.put(key, file.bytes, {
      onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: file.mime, cacheControl: "private, no-store" },
      customMetadata: { sha },
    });
    const saved = await storage.staging.head(key);
    if (saved?.customMetadata?.sha !== sha || !digest.test(sha)) return fail(409, "crop_conflict");
    try {
      await accepted(ctx, n);
    } catch (error) {
      if (put) await remove(storage.staging, key);
      throw error;
    }
    await remove(storage.staging, sheetKey(code, sheet));
    const finalized = sheet === 1
      ? await ctx.env.DB.prepare(`UPDATE public_hw_codes SET clean_sha=?
        WHERE n=? AND outcome='accepted' AND delete_pending IS NULL RETURNING n`).bind(sha, n).first()
      : await ctx.env.DB.prepare(`UPDATE public_hw_slots SET clean_sha=? WHERE n=? AND slot=? AND EXISTS (
        SELECT 1 FROM public_hw_codes WHERE n=? AND outcome='accepted' AND delete_pending IS NULL) RETURNING n`)
        .bind(sha, n, sheetSlot(sheet), n).first();
    if (!finalized) {
      if (put) await remove(storage.staging, key);
      return fail(409, "not_pending");
    }
    return json({ sha256: sha }, 200, headers);
  }
  return fail(404, "not_found");
}

async function devExclusions(ctx: Ctx) {
  const after = Number(ctx.url.searchParams.get("after") ?? "0");
  if (!Number.isSafeInteger(after) || after < 0) return fail(400, "invalid_cursor");
  const { results } = await ctx.env.DB.prepare(`SELECT c.n,c.clean_sha,s.sha AS upload_sha
    FROM public_hw_codes c LEFT JOIN public_hw_slots s ON s.n=c.n AND s.slot='sheet' AND s.finished_at IS NOT NULL
    WHERE c.n>? AND c.split='dev' AND c.issued_at IS NOT NULL ORDER BY c.n LIMIT 100`)
    .bind(after).all<{ n: number; clean_sha: string | null; upload_sha: string | null }>();
  // Sheets 2-5 of a multi-sheet DEV code, so every uploaded or cropped sheet of it can be excluded.
  const extra = results.length ? (await ctx.env.DB.prepare(`SELECT n, slot, sha, clean_sha FROM public_hw_slots
    WHERE n BETWEEN ? AND ? AND slot LIKE 'sheet_' AND finished_at IS NOT NULL ORDER BY n, slot`)
    .bind(results[0]!.n, results.at(-1)!.n).all<{ n: number; slot: string; sha: string; clean_sha: string | null }>()).results : [];
  return json({ rows: results.map(row => ({
    code: codeFor(row.n), upload_sha256: row.upload_sha, crop_sha256: row.clean_sha,
    ...(extra.some((x) => x.n === row.n) ? { extra_sheets: extra.filter((x) => x.n === row.n).map((x) => ({
      sheet: Number(x.slot.slice(5)), upload_sha256: x.sha, crop_sha256: x.clean_sha })) } : {}),
  })), next: results.length === 100 ? results.at(-1)?.n : null }, 200, headers);
}

export async function operator(ctx: Ctx, storage: Storage, who: Role) {
  const { pathname } = ctx.url;
  const method = ctx.request.method;
  if (who === "intake" && method === "GET") {
    if (pathname === "/api/write/operator/stats") return stats(ctx);
    if (pathname === "/api/write/operator/dev-exclusions") return devExclusions(ctx);
  }
  if (who === "intake" && method === "GET" && pathname === "/api/write/operator/accepted") {
    const after = Number(ctx.url.searchParams.get("after") ?? "0");
    if (!Number.isSafeInteger(after) || after < 0) return fail(400, "invalid_cursor");
    const { results } = await ctx.env.DB.prepare(`SELECT n FROM public_hw_codes WHERE n>? AND outcome='accepted'
      AND delete_pending IS NULL AND cover_deleted_at IS NOT NULL ORDER BY n LIMIT 100`).bind(after).all<{ n: number }>();
    return json({ codes: results.map(({ n }) => codeFor(n)), next: results.length === 100 ? results.at(-1)?.n : null }, 200, headers);
  }
  if (who !== "intake" && method === "GET" && pathname === "/api/write/operator/queue") return queue(ctx, who);
  const match = /^\/api\/write\/operator\/(HW\d{4,6})\/(cover|decision|sheet|clean|record|withdraw|discard)(?:\/([2-5]))?$/.exec(pathname);
  if (!match) return fail(404, "not_found");
  const n = Number(match[1]!.slice(2));
  if (codeFor(n) !== match[1]) return fail(404, "not_found");
  // A sheet number only goes with a sheet or its clean crop.
  if (match[3] && match[2] !== "sheet" && match[2] !== "clean") return fail(404, "not_found");
  if (who === "intake") return intake(ctx, storage, n, match[2]!, match[3] ? Number(match[3]) : 1);
  if (method === "GET" && match[2] === "cover") return openCover(ctx, storage, who, n);
  if (method === "POST" && match[2] === "decision") return decide(ctx, storage, who, n);
  return fail(404, "not_found");
}
