import { notebookLineFlag, NOTEBOOK_MAX_BYTES, type NotebookPage, type NotebookPrompt, type NotebookUpload } from "../shared/notebook";
import { OPEN_CONSENT_VERSION } from "../shared/open-contribution";
import { requireReviewer, type Ctx } from "./api";
import { isAdmin } from "./admins";
import { gone, hash, pinnedJSON, quarantinePrefix } from "./contributor/config";
import { enrolOpenIntake, openTrainConsent, openTrainWriterId } from "./contributor/open-intake";
import { randomId } from "./crypto";
import { imageFrame } from "./handwriting/image";
import { assertSameOrigin, HttpError, json, readBytes, readJson } from "./http";
import { notebookConfigured } from "./open-contribution";
import { UnsupportedPhoto } from "./ph1/exif";
import { sanitizePhoto } from "./ph1/photo";
import { enforce, LIMITS } from "./ratelimit";

const noStore = { "cache-control": "private, no-store" };
const pin = /^[a-f0-9]{64}$/;
const text = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= limit && value === value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value);

function validPrompt(prompt: NotebookPrompt) {
  const source = prompt?.source;
  return text(prompt?.id, 40) && /^[a-z0-9-]+$/.test(prompt.id) && text(prompt.title?.he, 100) && text(prompt.title?.en, 100) &&
    source?.rights === "public-domain" && text(source.url, 280) && /^https:\/\/[a-zA-Z0-9.-]+\//.test(source.url) &&
    text(source.edition, 200) && text(source.location, 140) && pin.test(source.artifactSha256) &&
    Array.isArray(prompt.lines) && prompt.lines.length >= 30 && prompt.lines.length <= 40 && prompt.lines.every(line => text(line, 110));
}

async function catalog(ctx: Ctx, bucket: R2Bucket) {
  const catalogSha256 = ctx.env.NOTEBOOK_CATALOG_SHA256!, admissionSha256 = ctx.env.NOTEBOOK_ADMISSION_SHA256!;
  const [raw, receipt] = await Promise.all([
    pinnedJSON(bucket, "notebook/catalogs", catalogSha256, 64 * 1024),
    pinnedJSON(bucket, "notebook/admissions", admissionSha256, 4 * 1024),
  ]);
  const plan = raw as { schema?: string; split?: string; public?: boolean; prompts?: NotebookPrompt[] } | null;
  const admitted = receipt as { schema?: string; manifest_sha256?: string; origin?: string } | null;
  if (admitted?.schema !== "heocr.notebook_admission.v1" || admitted.manifest_sha256 !== catalogSha256 || admitted.origin !== "train_pd" ||
      plan?.schema !== "heocr.notebook_catalog.v1" || plan.split !== "TRAIN" || plan.public !== true ||
      !Array.isArray(plan.prompts) || plan.prompts.length < 2 || plan.prompts.length > 6 || !plan.prompts.every(validPrompt) ||
      new Set(plan.prompts.map(prompt => prompt.id)).size !== plan.prompts.length) throw gone();
  return { catalogSha256, admissionSha256, prompts: plan.prompts };
}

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
  const row = await ctx.env.DB.prepare(`SELECT manifest_json FROM notebook_pages
    JOIN contributor_enrolments USING (writer_id)
    WHERE code=?1 AND writer_id=?2 AND split='train' AND open_contribution=1 AND withdrawn_at IS NULL`)
    .bind(code, writerId).first<string>("manifest_json");
  if (!row) throw gone();
  return row;
}

export async function notebookPrompts(ctx: Ctx): Promise<Response> {
  const { bucket } = await access(ctx);
  const admitted = await catalog(ctx, bucket);
  return json({ catalogSha256: admitted.catalogSha256, choices: admitted.prompts.map(({ id, title }) => ({ id, title })) }, 200, noStore);
}

export async function notebookIssue(ctx: Ctx): Promise<Response> {
  const { actor, bucket, consent, writerId } = await access(ctx);
  const { catalogSha256, admissionSha256, prompts } = await catalog(ctx, bucket);
  const { promptId, catalogSha256: requested } = await readJson(ctx.request, 1024);
  if (requested !== catalogSha256) throw new HttpError(409, "notebook_catalog_changed");
  const prompt = prompts.find(candidate => candidate.id === promptId);
  if (!prompt) throw gone();
  const existing = await ctx.env.DB.prepare(`SELECT code FROM notebook_pages
    WHERE writer_id=?1 AND catalog_sha256=?2 AND prompt_id=?3`).bind(writerId, catalogSha256, prompt.id).first<string>("code");
  if (existing) return notebookPage(ctx, existing, writerId);

  await enrolOpenIntake(ctx, { writer: { id: writerId, writerAccount: actor }, consent });
  const code = randomId("NB-", 6).toUpperCase();
  const page: NotebookPage = { ...prompt, code, catalogSha256 };
  const manifest = JSON.stringify({ schema: "heocr.notebook_page.v1", split: "TRAIN", page, admissionSha256,
    consent: { ...consent, version: OPEN_CONSENT_VERSION } });
  await ctx.env.DB.prepare(`INSERT INTO notebook_pages(code,writer_id,catalog_sha256,prompt_id,manifest_json,issued_at)
    SELECT ?1,?2,?3,?4,?5,?6 FROM contributor_enrolments
    WHERE writer_id=?2 AND split='train' AND open_contribution=1 AND withdrawn_at IS NULL
    ON CONFLICT(writer_id,catalog_sha256,prompt_id) DO NOTHING`)
    .bind(code, writerId, catalogSha256, prompt.id, manifest, ctx.now).run();
  const saved = await ctx.env.DB.prepare(`SELECT code FROM notebook_pages WHERE writer_id=?1 AND catalog_sha256=?2 AND prompt_id=?3`)
    .bind(writerId, catalogSha256, prompt.id).first<string>("code");
  if (!saved) throw gone();
  return notebookPage(ctx, saved, writerId);
}

export async function notebookPage(ctx: Ctx, code: string, writerId?: string): Promise<Response> {
  const row = await ownedManifest(ctx, writerId ?? (await access(ctx)).writerId, code);
  const { page } = JSON.parse(row) as { page: NotebookPage };
  return json(page, 200, noStore);
}

export async function notebookUpload(ctx: Ctx, code: string): Promise<Response> {
  const { bucket, writerId } = await access(ctx);
  const row = await ownedManifest(ctx, writerId, code);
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
  const metadata = { sha256, manifestSha256, expectedLines: String(page.lines.length), detectedLines: rawCount ?? "unknown",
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
