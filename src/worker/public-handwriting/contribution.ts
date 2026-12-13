import type { Ctx } from "../api";
import { hash } from "../contributor/config";
import { assertSameOrigin, json, readBytes } from "../http";
import { UnsupportedPhoto } from "../ph1/exif";
import { sanitizePhoto } from "../ph1/photo";
import { codeFor, coverKey, MAX_SHEETS, pdfKey, sheetKey, sheetSlot } from "../../shared/public-handwriting";
import { COVER_MAX_AGE, dailyKey, EXPIRY, fail, headers, photoLimit, tokenFor, tokenNumber } from "./policy";

export type Storage = { covers: R2Bucket; staging: R2Bucket };

const unissued = (db: D1Database) =>
  db.prepare("SELECT COUNT(*) AS c FROM public_hw_codes WHERE issued_at IS NULL AND pulled_at IS NULL").first<number>("c");

// Read-only, so the page can say the batch is full before anyone presses the button. No code or count is exposed.
export async function availability(ctx: Ctx) {
  const issuing = ctx.env.PUBLIC_HW_ISSUING === "1";
  const full = (await unissued(ctx.env.DB)) === 0;
  return json({ issuing, full }, 200, headers);
}

export async function issue(ctx: Ctx, key: string) {
  assertSameOrigin(ctx.request);
  if (ctx.env.PUBLIC_HW_ISSUING !== "1") return fail(503, "issue_closed");
  const attempt = ctx.request.headers.get("x-hw-attempt") ?? "";
  if (!/^[0-9a-f]{32}$/.test(attempt)) return fail(400, "invalid_attempt");
  const { DB: db } = ctx.env;
  const { day, client } = await dailyKey(ctx, key);
  const [, , , record] = await db.batch<{ n: number; expires: number }>([
    db.prepare("INSERT OR IGNORE INTO public_hw_daily(day,ip_key) VALUES(?,?)").bind(day, client),
    // D1 batches are serialized transactions. Codes go out by issue order (a batch's TRAIN codes before its DEV codes).
    // A code is assigned only when every order before it is registered and issued or pulled, so a gap pauses issuance.
    db.prepare(`UPDATE public_hw_daily SET issue_attempt=?, issue_n=(
      SELECT n FROM public_hw_codes c WHERE c.issued_at IS NULL AND c.pulled_at IS NULL
        AND c.issue_order=(SELECT MIN(issue_order) FROM public_hw_codes WHERE issued_at IS NULL AND pulled_at IS NULL)
        AND c.issue_order=1+(SELECT COUNT(*) FROM public_hw_codes WHERE issue_order<c.issue_order)
      ) WHERE day=? AND ip_key=? AND issue_n IS NULL
      AND (SELECT COUNT(*) FROM public_hw_codes WHERE audit_seq BETWEEN 1 AND 100
        AND primary_decision IS NOT NULL AND audit_decision IS NOT NULL
        AND primary_decision<>audit_decision) <= 5`).bind(attempt, day, client),
    db.prepare(`UPDATE public_hw_codes SET issued_at=? WHERE issued_at IS NULL AND n=(
      SELECT issue_n FROM public_hw_daily WHERE day=? AND ip_key=? AND issue_attempt=?
      )`).bind(ctx.now, day, client, attempt),
    db.prepare(`SELECT c.n,c.issued_at+? AS expires FROM public_hw_daily d JOIN public_hw_codes c ON c.n=d.issue_n
      WHERE d.day=? AND d.ip_key=? AND d.issue_attempt=?`).bind(EXPIRY, day, client, attempt),
  ]);
  const n = record?.results[0]?.n;
  if (!n) {
    const used = await db.prepare("SELECT issue_n FROM public_hw_daily WHERE day=? AND ip_key=?").bind(day, client)
      .first<number>("issue_n");
    if (used) return fail(429, "daily_limit");
    return (await unissued(db)) === 0 ? fail(503, "batch_full") : fail(503, "issue_closed");
  }
  const code = codeFor(n);
  return json({ code, token: await tokenFor(key, code), expires: record?.results[0]?.expires }, 200, headers);
}

export async function download(ctx: Ctx, key: string, storage: Storage) {
  const n = await tokenNumber(key, ctx.request.headers.get("x-hw-code"));
  const row = await ctx.env.DB.prepare(`SELECT pdf_sha FROM public_hw_codes
    WHERE n=? AND issued_at>? AND outcome IS NULL`).bind(n, ctx.now - EXPIRY).first<{ pdf_sha: string }>();
  if (!row) return fail(400, "invalid_code");
  const code = codeFor(n);
  const obj = await storage.staging.get(pdfKey(code));
  if (!obj || obj.size > 10 * 1024 * 1024) return fail(503, "issue_closed");
  const bytes = await obj.arrayBuffer();
  if (await hash(new Uint8Array(bytes)) !== row.pdf_sha) return fail(503, "issue_closed");
  return new Response(bytes, { headers: {
    ...headers, "content-type": "application/pdf", "content-disposition": `attachment; filename="${code}.pdf"`,
  } });
}

/** How many sheets a live code has, so the upload page can ask for each. Nothing else about the code is exposed. */
export async function sheetCount(ctx: Ctx, key: string) {
  const n = await tokenNumber(key, ctx.request.headers.get("x-hw-code"));
  const sheets = await ctx.env.DB.prepare(`SELECT sheets FROM public_hw_codes WHERE n=? AND issued_at>? AND outcome IS NULL
    AND delete_pending IS NULL`).bind(n, ctx.now - EXPIRY).first<number>("sheets");
  if (!sheets) return fail(400, "invalid_code");
  return json({ sheets }, 200, headers);
}

/** The cover, or sheet 1..5 of a code (sheet 1 is the slot "sheet", as before multi-sheet codes). */
export async function upload(ctx: Ctx, key: string, storage: Storage, part: "cover" | number) {
  assertSameOrigin(ctx.request);
  if (ctx.request.headers.get("content-type") !== "application/octet-stream") return fail(415, "bad_photo");
  const n = await tokenNumber(key, ctx.request.headers.get("x-hw-code"));
  const db = ctx.env.DB;
  const code = codeFor(n);
  const live = await db.prepare(`SELECT sheets FROM public_hw_codes WHERE n=? AND issued_at>? AND outcome IS NULL
    AND delete_pending IS NULL`).bind(n, ctx.now - EXPIRY).first<{ sheets: number }>();
  if (!live) return fail(400, "invalid_code");
  if (part !== "cover" && (!Number.isInteger(part) || part < 1 || part > Math.min(live.sheets, MAX_SHEETS))) {
    return fail(400, "invalid_sheet");
  }
  const slot = part === "cover" ? "cover" : sheetSlot(part);
  const { day, client } = await dailyKey(ctx, key);
  // The cover, each sheet, and two retries per address and day (4 for a one-sheet code, as before).
  const cap = live.sheets + 3;
  const limit = await db.prepare(`INSERT INTO public_hw_daily(day,ip_key,uploads) VALUES(?,?,1)
    ON CONFLICT(day,ip_key) DO UPDATE SET uploads=uploads+1 WHERE uploads<? RETURNING uploads`)
    .bind(day, client, cap).first();
  if (!limit) return fail(429, "daily_limit");

  let file: ReturnType<typeof sanitizePhoto>;
  try {
    file = sanitizePhoto(await readBytes(ctx.request, photoLimit, "bad_photo"), true);
  } catch (error) {
    if (error instanceof UnsupportedPhoto) return fail(415, "bad_photo");
    throw error;
  }
  const now = Math.max(ctx.now, Date.now());
  const sha = await hash(file.bytes as Uint8Array<ArrayBuffer>);
  const reserved = await db.prepare(`INSERT INTO public_hw_slots(n,slot,sha,started_at)
    SELECT n,?,?,? FROM public_hw_codes WHERE n=? AND issued_at>? AND outcome IS NULL
    AND delete_pending IS NULL AND received_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM public_hw_slots WHERE n=? AND (sha=? OR started_at<=?)
    ) ON CONFLICT(n,slot) DO NOTHING RETURNING sha`)
    .bind(slot, sha, now, n, now - EXPIRY, n, sha, now - COVER_MAX_AGE).first();
  const bucket = slot === "cover" ? storage.covers : storage.staging;
  const object = part === "cover" ? coverKey(code) : sheetKey(code, part);
  if (!reserved) {
    const previous = await db.prepare("SELECT sha,finished_at FROM public_hw_slots WHERE n=? AND slot=?").bind(n, slot)
      .first<{ sha: string; finished_at: number | null }>();
    if (previous?.sha === sha && previous.finished_at !== null) {
      const row = await db.prepare("SELECT replacement FROM public_hw_codes WHERE n=?").bind(n).first<number>("replacement");
      return json({ received: true, held: row === 1 }, 200, headers);
    }
    // The slots are immutable. Hold the original submission for the operator on a conflicting replacement,
    // without keeping unaudited extra images or allowing changes to a cover already under decision.
    if (previous && previous.sha !== sha) {
      const held = await db.prepare(`UPDATE public_hw_codes SET replacement=1 WHERE n=?
        AND received_at IS NOT NULL AND primary_decision IS NULL AND audit_decision IS NULL
        AND outcome IS NULL AND delete_pending IS NULL RETURNING n`).bind(n).first();
      if (held) return json({ received: true, held: true }, 202, headers);
    }
    // A previous request may have persisted the bytes before it lost its D1 response.
    // Only the original reservation can PUT this key, so a retry cannot recreate a deleted cover.
    if (previous?.sha !== sha || (await bucket.head(object))?.customMetadata?.sha !== sha) {
      return fail(409, "retry_upload");
    }
  } else {
    try {
      const stored = await bucket.put(object, file.bytes, {
        onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: file.mime, cacheControl: "private, no-store" },
        customMetadata: { sha },
      });
      if (!stored && (await bucket.head(object))?.customMetadata?.sha !== sha) return fail(409, "retry_upload");
    } catch (error) {
      // Release an empty slot after a failed write, giving the volunteer a clean retry.
      if (!await bucket.head(object)) await db.prepare(`DELETE FROM public_hw_slots
        WHERE n=? AND slot=? AND sha=? AND finished_at IS NULL`).bind(n, slot, sha).run();
      throw error;
    }
    const stillLive = await db.prepare(`SELECT n FROM public_hw_codes WHERE n=?
      AND outcome IS NULL AND delete_pending IS NULL`).bind(n).first();
    if (!stillLive) {
      await bucket.delete(object);
      return fail(409, "retry_upload");
    }
  }

  const selected = crypto.getRandomValues(new Uint32Array(1))[0]! < 0x100000000 / 10;
  const result = await db.batch<{ replacement: number }>([
    db.prepare("UPDATE public_hw_slots SET finished_at=? WHERE n=? AND slot=? AND sha=?").bind(now, n, slot, sha),
    db.prepare(`UPDATE public_hw_codes SET
      received_at=?, received_seq=1+COALESCE((SELECT MAX(received_seq) FROM public_hw_codes),0),
      audit_seq=CASE WHEN ? OR (SELECT COUNT(*) FROM public_hw_codes WHERE received_seq IS NOT NULL)<50
        THEN 1+COALESCE((SELECT MAX(audit_seq) FROM public_hw_codes),0) END
      WHERE n=? AND received_at IS NULL AND outcome IS NULL AND delete_pending IS NULL
        AND (SELECT COUNT(*) FROM public_hw_slots WHERE n=? AND finished_at IS NOT NULL)=1+sheets`)
      .bind(now, Number(selected), n, n),
    db.prepare("SELECT replacement FROM public_hw_codes WHERE n=?").bind(n),
  ]);
  return json({ received: true, held: result[2]?.results[0]?.replacement === 1 }, 201, headers);
}
