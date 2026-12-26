import type { Ctx } from "../api";
import { assertSameOrigin, HttpError, json, readBytes } from "../http";
import { canonicalContributorOrigin, hash } from "../contributor/config";
import { clientKey, enforce } from "../ratelimit";
import { UnsupportedPhoto } from "../ph1/exif";
import { sanitizePhoto } from "../ph1/photo";
import { contributePage, contributeScript } from "./page";
import { openContributionEnabled } from "../open-contribution";
import { admittedPack, publishedPacks, type PackBinding } from "./packs";
import { NEW_PACK_ID, printPackPdfKey } from "../../shared/contribute-packs";

// The public contribution event (launch, 2026-12-06): anyone who printed one of HeOCR's packages uploads its photos or
// scans, from a phone or a computer, in one go or several. No sign-in and no D1 write: a file is admitted by one
// conditional R2 PUT, and the day's cap is counted from the bucket. Pages are matched to their page codes at intake, by
// script, from the pictures; the visitor names only the package they printed, which is recorded as said.
// Everything comes from one pinned setting, CONTRIB_CONFIG; anything missing or malformed keeps the event closed.
type Texts = {he:string; en:string};
export type Consent = {version:string; text:Texts};
export type ContributeEvent = {event:string; prefix:string; dailyCap:number; perCodeDaily:number;
  consent:Consent; adult:Texts};

const text = (v: unknown): v is string => typeof v === "string" && v.trim().length>0 && v.length<=1000;
const texts = (v: unknown): v is Texts => !!v && typeof v === "object" && text((v as Texts).he) && text((v as Texts).en);

const VERSION = /^[A-Za-z0-9._-]{1,80}$/;
export function contributeEvent(value: string | undefined): ContributeEvent | null {
  if (!value || value.length>16384) return null;
  try {
    const c = JSON.parse(value) as {event?:unknown; daily_cap?:unknown; per_code_daily?:unknown;
      consent?:{version?:unknown; text?:unknown}; adult?:unknown} | null;
    if (!c || typeof c.event !== "string" || !/^contrib-[a-z0-9-]{1,60}$/.test(c.event) ||
        !Number.isInteger(c.daily_cap) || (c.daily_cap as number)<1 || (c.daily_cap as number)>20000 ||
        !Number.isInteger(c.per_code_daily) || (c.per_code_daily as number)<1 || (c.per_code_daily as number)>1000 ||
        !text(c.consent?.version) || !VERSION.test(c.consent.version) ||
        !texts(c.consent?.text) || !texts(c.adult)) return null;
    return {event:c.event, prefix:`contrib/${c.event}/`, dailyCap:c.daily_cap as number,
      perCodeDaily:c.per_code_daily as number, consent:{version:c.consent.version, text:c.consent.text}, adult:c.adult};
  } catch { return null; }
}

/** Nobody signs in here, so a file's writer is never known. Its handwriting may come from a DEV writer of the adult
 * page, so intake holds it (docs/runbooks/public-contribution.md). The upload code groups files; it is not a writer. */
const WRITER = "unknown";
const PHOTO_BYTES = 20*1024*1024;
/** Reading the body holds the whole file, so a PDF stays well inside a Worker's memory. */
const PDF_BYTES = 30*1024*1024;
/** A visitor's contribution code: made on their device, kept there, shown on the receipt. Groups their files; no person. */
export const CODE = /^[2-9A-HJKMNP-TV-Z]{10}$/;  // Crockford: no I, L, O, U
/** Ops' package ids (P print, W handwriting; size; number). */
export const PACKAGE = /^[PW]-(02|05|10|15|20|30)-(0[1-9]|10)$/;
const KEY = /^contrib\/[a-z0-9-]+\/\d{4}-\d{2}-\d{2}\/[2-9A-HJKMNP-TV-Z]{10}\/(?:(forms-inv-fill|forms-inv-prefilled|public-tables)\/(?:FB|FF|T)-\d{2}-\d{2}\/[0-9a-f]{64}\/)?[0-9a-f]{64}\.(jpg|png|heic|pdf)$/;
const DIGEST = /^[0-9a-f]{64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const encoder = new TextEncoder();
const fail = (status: number, code: string): never => { throw new HttpError(status,code); };
export const LIMITS = {
  minute: {bucket:"contrib-m", max:30, windowS:60},
  hour: {bucket:"contrib-h", max:120, windowS:3600},
};
const headers = {
  "cache-control":"private, no-store",
  "cdn-cache-control":"no-store",
  "x-content-type-options":"nosniff",
  "referrer-policy":"no-referrer",
  "cross-origin-resource-policy":"same-origin",
  "x-robots-tag":"noindex, nofollow",
};

export const hasContributeOperatorBearer = (request: Request) =>
  /^Bearer +heocr_contrib_v1_/i.test(request.headers.get("authorization") ?? "");
export const isContributePath = (path: string) => path === "/contribute" || path.startsWith("/contribute/") ||
  path === "/api/contribute" || path.startsWith("/api/contribute/");

async function matches(secret: string, verifier: string | undefined) {
  return verifier !== undefined && DIGEST.test(verifier) &&
    crypto.subtle.timingSafeEqual(encoder.encode(await hash(secret)),encoder.encode(verifier));
}

function filename(request: Request) {
  let name: string;
  try { name=decodeURIComponent(request.headers.get("x-contrib-filename") ?? ""); }
  catch { return fail(400,"invalid_filename"); }
  if (!name || name==="." || name===".." || encoder.encode(name).length>240 ||
      /[\u0000-\u001f\u007f/\\]/.test(name)) return fail(400,"invalid_filename");
  return name;
}

// Scanners often set /OpenAction (open at a page, fitted): that alone is harmless and stays allowed.
// "/JS" is not looked for: three bytes turn up by chance in the image data of many large scans (8 of 20 at 11 MB). An
// action that carries a script always names itself "/JavaScript" or "/Rendition" too.
const PDF_ACTIVE = ["/JavaScript","/Rendition","/Launch","/EmbeddedFile","/EmbeddedFiles","/RichMedia"];
// "/XFA" is short too, so it must end as a name does: before a space or a delimiter.
const ACTIVE = new RegExp("\\/(?:(?:"+PDF_ACTIVE.map(n => n.slice(1)).join("|")+")(?![A-Za-z])|XFA(?=[\\s\\0()<>\\[\\]/%]))");
// The overlap holds the longest name with every letter escaped (three characters each).
const CHUNK = 1024*1024, OVERLAP = 64;
/** A PDF name may write any character as "#" and two hex digits: "/J#61vaScript" is "/JavaScript". */
const unescapeNames = (text: string) => text.replace(/#([0-9A-Fa-f]{2})/g, (_,hex: string) => String.fromCharCode(parseInt(hex,16)));
/** A scan as PDF is stored as sent (never opened or served here; intake strips its metadata). Only a plain PDF is taken:
 * one that names scripts, actions or embedded files is refused. Read a megabyte at a time, so a large file never becomes
 * one long string (a Worker has 128 MB in all). */
export function plainPdf(data: Uint8Array) {
  if (data.length<64 || String.fromCharCode(...data.subarray(0,5)) !== "%PDF-") return false;
  const latin1 = new TextDecoder("latin1");
  if (!/%%EOF\s*$/.test(latin1.decode(data.subarray(Math.max(0,data.length-1024))))) return false;
  for (let start=0; start<data.length; start+=CHUNK) {
    // A name cut at a chunk's end is whole in the next one, which starts a little earlier.
    if (ACTIVE.test(unescapeNames(latin1.decode(data.subarray(Math.max(0,start-OVERLAP),start+CHUNK))))) return false;
  }
  return true;
}

/** Make and model as the device names itself, without a bracketed suffix (a serial or build may stand there). */
export const plainName = (name: string | null | undefined) => (name ?? "").replace(/\s*[([{].*$/s,"").trim().slice(0,80);

/** Whole days in UTC: the cap and the bucket layout reset at 00:00 UTC, as Cloudflare's own daily limits do. */
const dayOf = (now: number) => new Date(now).toISOString().slice(0,10);

async function count(bucket: R2Bucket, prefix: string, stop: number) {
  let n = 0, cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list({prefix,cursor,limit:1000});
    n += page.objects.length;
    cursor = page.truncated && n<stop ? page.cursor : undefined;
  } while (cursor);
  return n;
}

async function previewing(ctx: Ctx, key: string | null) {
  return key !== null && /^[A-Za-z0-9_-]{16,64}$/.test(key) && await matches(key,ctx.env.CONTRIB_PREVIEW_SHA256);
}
const open = (ctx: Ctx) => ctx.env.CONTRIB_ENABLED === "1";

async function resolvePack(ctx: Ctx, bucket: R2Bucket, id: string | null, manifest: string | null) {
  if (id && NEW_PACK_ID.test(id) && manifest && openContributionEnabled(ctx.env,ctx.url)) {
    return admittedPack(bucket,ctx.env.CONTRIB_PACKS_SHA256,id,manifest);
  }
  if (manifest !== null || (id && NEW_PACK_ID.test(id))) return fail(404,"not_found");
  return null;
}

async function upload(ctx: Ctx, bucket: R2Bucket, sealed: R2Bucket | undefined, event: ContributeEvent) {
  const { request, env, now } = ctx;
  assertSameOrigin(request);
  if (!open(ctx) && !await previewing(ctx,request.headers.get("x-contrib-preview"))) return fail(404,"not_found");
  const who = await clientKey(env,request);
  enforce(LIMITS.minute,who,now);
  enforce(LIMITS.hour,who,now);
  if (env.CONTRIB_LIMITER && !(await env.CONTRIB_LIMITER.limit({key:who})).success) return fail(429,"rate_limited");
  const named = request.headers.get("x-contrib-package");
  if (named !== null && !PACKAGE.test(named) && !NEW_PACK_ID.test(named)) return fail(400,"invalid_package");
  const pack = await resolvePack(ctx,bucket,named,request.headers.get("x-contrib-manifest"));
  const {consent} = event;
  const language = request.headers.get("x-contrib-consent-language");
  if (request.headers.get("x-contrib-consent") !== "confirmed" ||
      request.headers.get("x-contrib-consent-version") !== consent.version ||
      (language !== "he" && language !== "en")) return fail(409,"consent_required");
  if (request.headers.get("x-contrib-adult") !== "confirmed") return fail(409,"adult_required");
  const code = request.headers.get("x-contrib-code") ?? "";
  if (!CODE.test(code)) return fail(400,"invalid_code");
  const originalFilename = filename(request);
  if (request.headers.get("content-type") !== "application/octet-stream") return fail(415,"file_required");
  const data = await readBytes(request,PDF_BYTES,"file_required");
  const originalSha256 = await hash(data);
  let stored: {bytes:Uint8Array<ArrayBuffer>; mime:string; ext:string; make:string; model:string; removed:string[]};
  if (data.length>=5 && String.fromCharCode(...data.subarray(0,5)) === "%PDF-") {
    if (!plainPdf(data)) return fail(415,"unsupported_or_unsafe_file");
    stored = {bytes:data, mime:"application/pdf", ext:"pdf", make:"", model:"", removed:[]};
  } else {
    if (data.length>PHOTO_BYTES) return fail(413,"body_too_large");
    try {
      const safe = sanitizePhoto(data);
      stored = {bytes:safe.bytes as Uint8Array<ArrayBuffer>, mime:safe.mime, ext:safe.mime.slice(6).replace("jpeg","jpg"),
        make:plainName(safe.meta.make), model:plainName(safe.meta.model), removed:[...safe.meta.removed].sort()};
    } catch (error) {
      if (error instanceof UnsupportedPhoto) return fail(415,"unsupported_or_unsafe_file");
      throw error;
    }
  }
  const sanitizedSha256 = await hash(stored.bytes);
  const day = dayOf(now), dayPrefix = `${event.prefix}${day}/`, mine = `${dayPrefix}${code}/`;
  const record = pack ? `${pack.record}/${pack.id}/${pack.manifestSha256}/` : "";
  const key = `${mine}${record}${sanitizedSha256}.${stored.ext}`;
  if (await bucket.head(key)) return json({uploaded:1,receipt:sanitizedSha256.slice(0,8),duplicate:true},200,headers);
  // An operator move does not free a slot in the original upload's daily cap.
  const both = (prefix: string, stop: number) => Promise.all([bucket, ...(sealed ? [sealed] : [])].map(b => count(b,prefix,stop)))
    .then(n => n.reduce((a,b) => a+b,0));
  if (await both(mine,event.perCodeDaily)>=event.perCodeDaily) return fail(429,"code_daily_limit");
  if (await both(dayPrefix,event.dailyCap)>=event.dailyCap) return fail(429,"daily_limit");
  const metadata = {
    writer:WRITER, code, package:named ?? "", originalFilename, originalSha256, sanitizedSha256, mime:stored.mime,
    make:stored.make, model:stored.model, removedTags:JSON.stringify(stored.removed),
    consentVersion:consent.version, consentLanguage:language, consentSha256:await hash(consent.text[language]),
    adult:"confirmed", adultSha256:await hash(event.adult[language]), receivedAt:new Date(now).toISOString(),
    ...(pack ? {trainRecord:pack.record,packManifestSha256:pack.manifestSha256,packAdmissionSha256:pack.admissionSha256} : {}),
  };
  if (encoder.encode(JSON.stringify(metadata)).length>1900) return fail(415,"unsupported_or_unsafe_file");
  // The conditional PUT is the only admission write: a file sent twice at once is stored once.
  const put = await bucket.put(key,stored.bytes,{onlyIf:{etagDoesNotMatch:"*"},customMetadata:metadata,
    httpMetadata:{contentType:stored.mime,cacheControl:"private, no-store"}});
  return json({uploaded:1,receipt:sanitizedSha256.slice(0,8),duplicate:!put},put ? 201 : 200,headers);
}

/** Operator-only manual move to the sealed bucket (same
 * key, bytes and metadata, plus when and why it moved). The copy is checked before the training object is deleted; a
 * repeat of a finished move answers "already". The sealed side is never read or served here; it is listed by metadata only. */
async function move(ctx: Ctx, train: R2Bucket, sealed: R2Bucket | undefined, event: ContributeEvent) {
  const {url,now} = ctx;
  const key = url.searchParams.get("key") ?? "";
  if ([...url.searchParams.keys()].some(k => k!=="key") || !key.startsWith(event.prefix) || !KEY.test(key)) return fail(400,"invalid_key");
  if (!sealed) return fail(503,"unavailable");
  const object = await train.get(key);
  if (!object) {
    if (await sealed.head(key)) return json({moved:0,already:true,key},200,headers);
    return fail(404,"not_found");
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  const sha = object.customMetadata?.sanitizedSha256;
  if (!sha || await hash(bytes) !== sha) return fail(409,"digest_mismatch");
  const metadata = {...object.customMetadata, movedFrom:"train", movedAt:new Date(now).toISOString(),
    movedReason:object.customMetadata?.trainRecord ? "misfiled_capture" : "misfiled_handwriting"};
  await sealed.put(key,bytes,{onlyIf:{etagDoesNotMatch:"*"},customMetadata:metadata,
    httpMetadata:{contentType:object.httpMetadata?.contentType ?? "application/octet-stream",cacheControl:"private, no-store"}});
  const copy = await sealed.head(key);
  if (!copy || copy.size!==bytes.length || copy.customMetadata?.sanitizedSha256!==sha) return fail(500,"copy_unverified");
  await train.delete(key);
  return json({moved:1,key,sanitized_sha256:sha},200,headers);
}

async function operator(ctx: Ctx, bucket: R2Bucket, sealed: R2Bucket | undefined, event: ContributeEvent) {
  const {request,env,url} = ctx;
  const token = /^Bearer (heocr_contrib_v1_[A-Za-z0-9_-]{43})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token || !await matches(token,env.CONTRIB_OPERATOR_SHA256)) return fail(404,"not_found");
  if (request.method==="POST" && url.pathname==="/api/contribute/operator/move") return move(ctx,bucket,sealed,event);
  if (request.method!=="GET") return fail(404,"not_found");
  if (url.pathname==="/api/contribute/operator/export") {
    const day = url.searchParams.get("day") ?? "";
    const which = url.searchParams.get("bucket") ?? "train";
    if (!DAY.test(day) || [...url.searchParams.keys()].some(k => k!=="day" && k!=="bucket")) return fail(400,"invalid_day");
    if (which!=="train" && which!=="sealed") return fail(400,"invalid_bucket");
    // The sealed bucket is listed by its metadata only: no file name, device or download, and no route serves it.
    const isSealed = which==="sealed";
    const from = isSealed ? sealed ?? fail(503,"unavailable") : bucket;
    const files = [];
    let cursor: string | undefined;
    do {
      const page: R2Objects = await from.list({prefix:`${event.prefix}${day}/`,cursor,limit:1000,include:["customMetadata"]});
      for (const item of page.objects) {
        const m = item.customMetadata ?? {};
        const row = {
          key:item.key, writer:WRITER, code:m.code, package:m.package || null, original_sha256:m.originalSha256,
          sanitized_sha256:m.sanitizedSha256, bytes:item.size, mime:m.mime, received_at:m.receivedAt,
          consent_version:m.consentVersion, consent_language:m.consentLanguage, consent_sha256:m.consentSha256,
          adult:m.adult, adult_sha256:m.adultSha256, metadata_stripped:m.mime !== "application/pdf",
          ...(m.trainRecord ? {train_record:m.trainRecord, pack_manifest_sha256:m.packManifestSha256,
            pack_admission_sha256:m.packAdmissionSha256} : {}),
          ...(m.movedFrom ? {moved_from:m.movedFrom, moved_at:m.movedAt, moved_reason:m.movedReason} : {}),
        };
        files.push(isSealed ? row : {...row, original_filename:m.originalFilename, make:m.make || null, model:m.model || null,
          removed_tags:JSON.parse(m.removedTags ?? "[]") as string[],
          download:`/api/contribute/operator/file?key=${encodeURIComponent(item.key)}`});
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    const { consent, adult } = event;
    return json({schema:"heocr.contribute_intake.v1",event:event.event,day,bucket:which,count:files.length,
      consent_policy:{version:consent.version,sha256:{he:await hash(consent.text.he),en:await hash(consent.text.en)}},
      adult_policy:{sha256:{he:await hash(adult.he),en:await hash(adult.en)}},files},200,headers);
  }
  if (url.pathname==="/api/contribute/operator/file") {
    const key = url.searchParams.get("key") ?? "";
    if (!key.startsWith(event.prefix) || !KEY.test(key))
      return fail(404,"not_found");
    const object = await bucket.get(key);
    if (!object || !object.customMetadata?.sanitizedSha256) return fail(404,"not_found");
    return new Response(object.body,{headers:{...headers,
      "content-type":"application/octet-stream",
      "content-disposition":`attachment; filename="${key.split("/").pop()}"`,
      "x-content-sha256":object.customMetadata.sanitizedSha256,
    }});
  }
  return fail(404,"not_found");
}

const CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; img-src 'self'; " +
  "base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

export async function contributeIntake(ctx: Ctx): Promise<Response> {
  const { env,url,request } = ctx;
  const bucket = env.TRAIN_CAPTURE_MEDIA;
  const event = contributeEvent(env.CONTRIB_CONFIG);
  if (!bucket || !event || !canonicalContributorOrigin(env,url)) return fail(404,"not_found");
  if (request.method === "GET" && url.pathname === "/contribute/packs.json" && !url.search) {
    const packs = open(ctx) && openContributionEnabled(env,url) ? await publishedPacks(bucket,env.CONTRIB_PACKS_SHA256) : [];
    return json({packs},200,{...headers,"access-control-allow-origin":"https://heocr.org"});
  }
  const download = /^\/contribute\/packs\/([A-Z0-9-]+)\.pdf$/.exec(url.pathname);
  if (request.method === "GET" && download) {
    if (!open(ctx) || [...url.searchParams.keys()].some(key => key !== "manifest")) return fail(404,"not_found");
    const pack = await resolvePack(ctx,bucket,download[1]!,url.searchParams.get("manifest"));
    if (!pack?.pdfSha256) return fail(404,"not_found");
    const object = await bucket.get(printPackPdfKey(pack.pdfSha256));
    if (!object || object.size > 8*1024*1024) return fail(404,"not_found");
    const pdf = await object.arrayBuffer();
    if (await hash(new Uint8Array(pdf)) !== pack.pdfSha256) return fail(404,"not_found");
    return new Response(pdf,{headers:{...headers,"content-type":"application/pdf",
      "content-disposition":`attachment; filename="${pack.id}.pdf"`}});
  }
  // Read-only operator access does not depend on the event being open.
  if (url.pathname.startsWith("/api/contribute/operator/")) return operator(ctx,bucket,env.SEALED_HANDWRITING_MEDIA,event);
  if (request.method==="POST" && url.pathname==="/api/contribute/upload") {
    if (url.search) return fail(404,"not_found");
    return upload(ctx,bucket,env.SEALED_HANDWRITING_MEDIA,event);
  }
  if (request.method==="GET" && url.pathname==="/contribute/upload.js" && !url.search) {
    return new Response(contributeScript,{headers:{...headers,"content-type":"application/javascript; charset=utf-8"}});
  }
  if (request.method==="GET" && (url.pathname==="/contribute" || url.pathname==="/contribute/")) {
    const params = url.searchParams;
    if ([...params.keys()].some(k => !["package","manifest","lang","key"].includes(k))) return fail(404,"not_found");
    const key = params.get("key");
    if (!open(ctx) && !await previewing(ctx,key)) return fail(404,"not_found");
    const named = params.get("package");
    const pack: PackBinding | null = await resolvePack(ctx,bucket,named,params.get("manifest"));
    const lang = params.get("lang") === "en" ? "en" : "he";
    return new Response(contributePage(event,{lang, package:pack?.id ?? (named && PACKAGE.test(named) ? named : null),
      manifest:pack?.manifestSha256,
      preview:open(ctx) ? null : key}),{headers:{...headers,
      "content-type":"text/html; charset=utf-8", "content-security-policy":CSP}});
  }
  return fail(404,"not_found");
}
