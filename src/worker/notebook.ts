import { notebookLineFlag, NOTEBOOK_MAX_BYTES, type NotebookChoices, type NotebookPage, type NotebookUpload } from "../shared/notebook";
import type { ContributorSplit } from "../shared/contributor";
import { OPEN_CONSENT_VERSION } from "../shared/open-contribution";
import { requireReviewer, type Ctx } from "./api";
import { isAdmin } from "./admins";
import { packFor } from "./adult-packs";
import { gone, hash, quarantinePrefix, submissionBucket } from "./contributor/config";
import { enrolOpenIntake, openEnrolmentSplit, openTrainConsent, openTrainWriterId } from "./contributor/open-intake";
import { randomId } from "./crypto";
import { imageFrame } from "./handwriting/image";
import { assertSameOrigin, HttpError, json, readBytes, readJson } from "./http";
import { notebookConfigured } from "./open-contribution";
import { UnsupportedPhoto } from "./ph1/exif";
import { sanitizePhoto } from "./ph1/photo";
import { enforce, LIMITS } from "./ratelimit";
import { catalog, drawPages } from "./notebook-catalog";

const noStore = { "cache-control": "private, no-store" };
async function access(ctx: Ctx) {
  if (!notebookConfigured(ctx.env, ctx.url)) throw gone();
  if (ctx.request.method === "POST") assertSameOrigin(ctx.request);
  const actor = (await requireReviewer(ctx)).id;
  if (isAdmin(ctx.env, actor)) throw gone();
  enforce(ctx.request.method === "POST" ? LIMITS.writeMinute : LIMITS.readMinute, actor, ctx.now);
  const consent = await openTrainConsent(ctx, actor);
  if (!consent) throw new HttpError(403, "consent_required");
  return { actor, consent, bucket: ctx.env.TRAIN_CAPTURE_MEDIA!, writerId: await openTrainWriterId(actor) };
}

async function ownedManifest(ctx: Ctx, writerId: string, code: string) {
  const row = await ctx.env.DB.prepare(`SELECT manifest_json,split FROM notebook_pages
    JOIN contributor_enrolments USING (writer_id)
    WHERE code=?1 AND writer_id=?2 AND page_id IS NOT NULL AND open_contribution=1 AND withdrawn_at IS NULL`)
    .bind(code, writerId).first<{ manifest_json: string; split: ContributorSplit }>();
  if (!row) throw gone();
  return row;
}

export async function notebookPrompts(ctx: Ctx): Promise<Response> {
  const { bucket, writerId } = await access(ctx);
  const [admitted, pack] = await Promise.all([catalog(ctx, bucket), packFor(ctx.env, writerId)]);
  // A pack writer's notebook pages cannot be used (docs/runbooks/public-handwriting.md), so the page points to their sheets.
  return json({ catalogSha256: admitted.catalogSha256, choices: admitted.choices,
    sheetsFirst: pack?.some(sheet => !sheet.sent) ?? false } satisfies NotebookChoices, 200, noStore);
}

export async function notebookIssue(ctx: Ctx): Promise<Response> {
  const { actor, bucket, consent, writerId } = await access(ctx);
  const { catalogSha256, admissionSha256, choices, blocks } = await catalog(ctx, bucket);
  const { genre, catalogSha256: requested, mode, count } = await readJson(ctx.request, 1024);
  if (requested !== catalogSha256) throw new HttpError(409, "notebook_catalog_changed");
  if (typeof genre !== "string" || !choices.some(choice => choice.id === genre) ||
      typeof count !== "number" || ![1,2,5,10,15,20,30].includes(count) ||
      !(mode === "print" || (mode === "notebook" && count === 1))) throw gone();
  // Account for sheets, not only requests, on the D1 write budget.
  for (let i = 1; i < count; i++) enforce(LIMITS.writeMinute, actor, ctx.now);
  await enrolOpenIntake(ctx, { writer: { id: writerId, writerAccount: actor }, consent });
  const db = ctx.env.DB;
  const split = await openEnrolmentSplit(db, writerId);
  if (!split) throw gone();
  // One guarded statement assigns the entire pack or none. A racing request
  // re-samples against the committed history, never returning the winner's code.
  for (let attempt = 0; attempt < 3; attempt++) {
    const seen = await db.prepare("SELECT page_id FROM notebook_pages WHERE writer_id=? AND page_id IS NOT NULL")
      .bind(writerId).all<{page_id:string}>();
    const picked = await drawPages(bucket, blocks, genre, new Set(seen.results.map(r => r.page_id)), count);
    const pages: NotebookPage[] = picked.map(prompt => ({ ...prompt, mode, catalogSha256, code: randomId("NB-", 6).toUpperCase() }));
    const records = pages.map(page => ({ id: page.page_id, code: page.code,
      manifest: JSON.stringify({ schema: "heocr.notebook_page.v2", split: split.toUpperCase(), page, genre, admissionSha256,
        consent: { ...consent, version: OPEN_CONSENT_VERSION } }) }));
    const saved = await db.prepare(`WITH pack AS (
        SELECT value->>'id' AS id, value->>'code' AS code, value->>'manifest' AS manifest FROM json_each(?1)
      )
      INSERT INTO notebook_pages(code,writer_id,catalog_sha256,prompt_id,page_id,manifest_json,issued_at)
      SELECT code,?2,?3,id,id,manifest,?4 FROM pack
      WHERE EXISTS (SELECT 1 FROM contributor_enrolments WHERE writer_id=?2
        AND open_contribution=1 AND withdrawn_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM pack p JOIN notebook_pages n ON n.writer_id=?2 AND n.page_id=p.id)`)
      .bind(JSON.stringify(records), writerId, catalogSha256, ctx.now).run();
    if (saved.meta.changes === count) return json(pages, 200, noStore);
    if (!await db.prepare("SELECT 1 FROM contributor_enrolments WHERE writer_id=? AND withdrawn_at IS NULL")
      .bind(writerId).first()) throw gone();
  }
  throw new HttpError(409, "notebook_retry");
}

export async function notebookPage(ctx: Ctx, code: string): Promise<Response> {
  const row = await ownedManifest(ctx, (await access(ctx)).writerId, code);
  const { page } = JSON.parse(row.manifest_json) as { page: NotebookPage };
  return json(page, 200, noStore);
}

export async function notebookUpload(ctx: Ctx, code: string): Promise<Response> {
  const { writerId } = await access(ctx);
  const { manifest_json: row, split } = await ownedManifest(ctx, writerId, code);
  const bucket = submissionBucket(ctx.env, split);
  if (!bucket) throw gone();
  const { page } = JSON.parse(row) as { page: NotebookPage };
  const rawCount = ctx.request.headers.get("x-notebook-lines");
  if (rawCount !== null && !/^([1-9]|[1-9][0-9]|1[0-9][0-9]|200)$/.test(rawCount)) throw new HttpError(400, "notebook_line_count");
  if (ctx.request.headers.get("x-notebook-privacy") !== "confirmed") throw new HttpError(400, "notebook_privacy");
  if (ctx.request.headers.get("content-type") !== "image/jpeg") throw new HttpError(415, "notebook_photo");
  const incoming = await readBytes(ctx.request, NOTEBOOK_MAX_BYTES, "notebook_photo");
  const frame = imageFrame(incoming);
  if (frame?.mime !== "image/jpeg" || Math.max(frame.width, frame.height) > 2400) throw new HttpError(415, "notebook_photo");
  let bytes;
  try {
    bytes = sanitizePhoto(incoming, true).bytes;
  } catch (error) {
    if (error instanceof UnsupportedPhoto) throw new HttpError(415, "notebook_photo");
    throw error;
  }
  const detected = rawCount === null ? null : Number(rawCount);
  const flag = notebookLineFlag(page.lines.length, detected);
  const [sha256, manifestSha256] = await Promise.all([hash(bytes), hash(row)]);
  const key = `${quarantinePrefix(writerId)}notebook/${code}.jpg`;
  const metadata = { consentVersion: OPEN_CONSENT_VERSION, page_id: page.page_id, mode: page.mode, genre: page.genre, sha256, manifestSha256, expectedLines: String(page.lines.length), detectedLines: rawCount ?? "unknown",
    flag: flag ?? "none", receivedAt: new Date(ctx.now).toISOString(), screening: "pending" };
  if (!await bucket.put(key, bytes, { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: metadata,
    httpMetadata: { contentType: "image/jpeg", cacheControl: "private, no-store" } })) {
    const prior = (await bucket.head(key))?.customMetadata;
    if (prior?.sha256 !== sha256 || prior.manifestSha256 !== manifestSha256) throw new HttpError(409, "notebook_already_sent");
    const savedFlag = prior.flag === "line_count_mismatch" || prior.flag === "line_count_unavailable" ? prior.flag : null;
    return json({ code, flag: savedFlag } satisfies NotebookUpload, 200, noStore);
  }
  return json({ code, flag } satisfies NotebookUpload, 201, noStore);
}
