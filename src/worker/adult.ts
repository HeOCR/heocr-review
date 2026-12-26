import { ADULT_DAY_MAX, ADULT_GOAL, ADULT_MAX_BYTES, ADULT_SHEET_VERSION, adultPromptId,
  type AdultKind, type AdultState, type AdultUpload } from "../shared/adult";
import { assignPack, packCodes, packFor, packLineIds } from "./adult-packs";
import { knownPrompt, onScreenPrompts, sheetCount, sheetPromptIds } from "./adult-prompts";
import { OPEN_CONSENT_VERSION } from "../shared/open-contribution";
import { requireReviewer, type Ctx } from "./api";
import { isAdmin } from "./admins";
import { gone, hash, quarantinePrefix, submissionBucket } from "./contributor/config";
import { enrolOpenIntake, openEnrolmentSplit, openTrainConsent, openTrainWriterId } from "./contributor/open-intake";
import { randomId } from "./crypto";
import { imageFrame } from "./handwriting/image";
import { assertSameOrigin, HttpError, json, readBytes } from "./http";
import { adultConfigured } from "./open-contribution";
import { UnsupportedPhoto } from "./ph1/exif";
import { sanitizePhoto } from "./ph1/photo";
import { enforce, LIMITS, secondsToUtcMidnight } from "./ratelimit";

/** An optional header: absent or empty is null, one of `allowed` is itself, anything else is false. */
const optional = (value: string | null, allowed: string[]) => (!value ? null : allowed.includes(value) ? value : false);
const yes = (value: string | null) => (value === null ? null : value === "yes" ? 1 : 0);

const noStore = { "cache-control": "private, no-store" };

const writers = async (db: D1Database) =>
  (await db.prepare("SELECT COUNT(DISTINCT writer_id) AS n FROM adult_uploads").first<{ n: number }>())?.n ?? 0;

/** The public progress counter: how many writers have sent at least one photo. No names, no ids. */
export async function adultCount(ctx: Ctx): Promise<Response> {
  if (!adultConfigured(ctx.env, ctx.url)) throw gone();
  return json({ goal: ADULT_GOAL, writers: await writers(ctx.env.DB) }, 200, { "cache-control": "public, max-age=60" });
}

/** A withdrawal covers every handwriting photo of the account, so this page must refuse one as the notebook does. */
const withdrawn = async (db: D1Database, writerId: string) => Boolean(await db.prepare(
  "SELECT 1 FROM contributor_enrolments WHERE writer_id=? AND withdrawn_at IS NOT NULL").bind(writerId).first());

async function access(ctx: Ctx) {
  if (!adultConfigured(ctx.env, ctx.url)) throw gone();
  if (ctx.request.method === "POST") assertSameOrigin(ctx.request);
  const actor = (await requireReviewer(ctx)).id;
  enforce(ctx.request.method === "POST" ? LIMITS.writeMinute : LIMITS.readMinute, actor, ctx.now);
  const consent = await openTrainConsent(ctx, actor);
  if (!consent) throw new HttpError(403, "consent_required");
  return { admin: isAdmin(ctx.env, actor), actor, consent, writerId: await openTrainWriterId(actor) };
}

/** The page's state: the goal, the counter, and the prompts that may be shown on screen. */
export async function adultState(ctx: Ctx): Promise<Response> {
  const { admin, actor, writerId } = await access(ctx);
  if (!admin) await assignPack(ctx.env, { writerId, actor }, ctx.now);
  const pack = await packFor(ctx.env, writerId);
  return json({ goal: ADULT_GOAL, writers: await writers(ctx.env.DB), sheets: sheetCount, prompts: onScreenPrompts(), ...(pack ? { pack } : {}) } satisfies AdultState, 200, noStore);
}

export async function adultUpload(ctx: Ctx): Promise<Response> {
  const { admin, consent, actor, writerId } = await access(ctx);
  const db = ctx.env.DB;
  if (await withdrawn(db, writerId)) throw new HttpError(403, "withdrawn");
  const sentToday = await db.prepare("SELECT COUNT(*) AS n FROM adult_uploads WHERE writer_id=? AND received_at>=?")
    .bind(writerId, Math.floor(ctx.now / 86_400_000) * 86_400_000).first<number>("n") ?? 0;
  if (sentToday >= ADULT_DAY_MAX) throw new HttpError(429, "daily_limit", "daily limit reached", { "retry-after": String(secondsToUtcMidnight(ctx.now)) });
  const h = ctx.request.headers;
  const kind = h.get("x-adult-kind") as AdultKind | null, ref = h.get("x-adult-ref") ?? "";
  if (kind !== "sheet" && kind !== "prompt" && kind !== "free" && kind !== "pack") throw new HttpError(400, "adult_kind");
  let sheet: number | null = null, promptIds: string[] = [];
  if (kind === "sheet") {
    sheet = /^[0-9]{1,2}$/.test(ref) ? Number(ref) : 0;
    promptIds = sheetPromptIds(sheet);
    if (!promptIds.length) throw new HttpError(400, "adult_sheet");
  } else if (kind === "prompt") {
    if (!adultPromptId.test(ref) || !knownPrompt(ref)) throw new HttpError(400, "adult_prompt");
    promptIds = [ref];
  } else if (kind === "pack") {
    const own = (await packCodes(db, writerId)).find(s => String(s.sheet) === ref);
    if (!own) throw new HttpError(400, "adult_sheet");
    sheet = own.sheet;
    promptIds = packLineIds(own.n);
  }
  const ink = optional(h.get("x-adult-ink"), ["blue", "black"]), notebook = optional(h.get("x-adult-notebook"), ["yes", "no"]),
    twoSided = optional(h.get("x-adult-two-sided"), ["yes", "no"]);
  if (ink === false || notebook === false || twoSided === false) throw new HttpError(400, "adult_details");
  if (h.get("x-adult-privacy") !== "confirmed") throw new HttpError(400, "adult_privacy");
  if (h.get("content-type") !== "image/jpeg") throw new HttpError(415, "adult_photo");
  const incoming = await readBytes(ctx.request, ADULT_MAX_BYTES, "adult_photo");
  const frame = imageFrame(incoming);
  if (frame?.mime !== "image/jpeg" || Math.max(frame.width, frame.height) > 2400) throw new HttpError(415, "adult_photo");
  let bytes;
  try {
    bytes = sanitizePhoto(incoming, true).bytes;
  } catch (error) {
    if (error instanceof UnsupportedPhoto) throw new HttpError(415, "adult_photo");
    throw error;
  }
  const sha256 = await hash(bytes);
  const key = `${quarantinePrefix(writerId)}adult/${sha256}.jpg`;
  await enrolOpenIntake(ctx, { writer: { id: writerId, writerAccount: actor }, consent });
  // Every stored photo belongs to a live enrolment: without one there is no receipt, and a purge could not find it.
  const split = await openEnrolmentSplit(db, writerId);
  if (!split) throw await withdrawn(db, writerId) ? new HttpError(403, "withdrawn") : gone();
  const bucket = submissionBucket(ctx.env, split);
  if (!bucket) throw gone();
  const metadata = { adult: "confirmed", split: split.toUpperCase(), writer: writerId, kind, sheet: sheet === null ? "" : String(sheet), promptIds: promptIds.join(","),
    free: kind === "free" ? "yes" : "no", sheetVersion: ADULT_SHEET_VERSION, consentVersion: OPEN_CONSENT_VERSION, sha256,
    receivedAt: new Date(ctx.now).toISOString(), screening: "pending", admin: admin ? "1" : "0",
    ink: ink || "", notebook: notebook || "", twoSided: twoSided || "" };
  const stored = await bucket.put(key, bytes, { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: metadata,
    httpMetadata: { contentType: "image/jpeg", cacheControl: "private, no-store" } });
  // A withdrawal may land while the photo is stored: then neither the row nor the photo stays.
  await db.prepare(`INSERT OR IGNORE INTO adult_uploads(id,writer_id,kind,sheet,prompt_ids,free,sha256,r2_key,received_at,admin,ink,notebook,two_sided)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13
    WHERE EXISTS (SELECT 1 FROM contributor_enrolments WHERE writer_id=?2 AND withdrawn_at IS NULL)`)
    .bind(randomId("au-", 8), writerId, kind, sheet, JSON.stringify(promptIds), kind === "free" ? 1 : 0, sha256, key, ctx.now, admin ? 1 : 0, ink, yes(notebook), yes(twoSided)).run();
  if (!await openEnrolmentSplit(db, writerId)) {
    if (stored) await bucket.delete(key);
    throw new HttpError(403, "withdrawn");
  }
  return json({ received: true, duplicate: !stored } satisfies AdultUpload, stored ? 201 : 200, noStore);
}
