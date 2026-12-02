import type { Ctx } from "../api";
import { assertSameOrigin, HttpError, json, readBytes } from "../http";
import { canonicalContributorOrigin, hash } from "../contributor/config";
import { clientKey, enforce } from "../ratelimit";
import { UnsupportedPhoto } from "../ph1/exif";
import { sanitizePhoto } from "../ph1/photo";
import { uploadPage, uploadScript } from "../ph1/page";

// PH2 (restricted-eval preregistration/ph2_complex_layout_2026-11-29): PH1's upload rules on a separate event.
// Every event value comes from one pinned setting, PH2_CONFIG; anything missing or malformed keeps PH2 closed.
// This is a separate module on purpose: PH1's code is untouched while PH1 captures are open.
type Consent = {version:string; text:{he:string; en:string}};
type Event = {event:string; opens:string; closes:string; startsAt:number; closesAt:number; cap:number; prefix:string;
  participants:string[]; consent:Consent};
const allParticipants = Array.from({length:20},(_,i) => "P"+String(i+1).padStart(2,"0"));
const offsetTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;

export function ph2Event(value: string | undefined): Event | null {
  if (!value || value.length>8192) return null;
  try {
    const c = JSON.parse(value) as {event?:unknown; opens_at?:unknown; closes_at?:unknown; cap?:unknown; participants?:unknown;
      consent?:{version?:unknown; text?:{he?:unknown; en?:unknown}}} | null;
    const text = (v: unknown): v is string => typeof v === "string" && v.trim().length>0 && v.length<=1000;
    if (!c || typeof c.event !== "string" || !/^ph2-[a-z0-9-]{1,60}$/.test(c.event) ||
        typeof c.opens_at !== "string" || !offsetTime.test(c.opens_at) ||
        typeof c.closes_at !== "string" || !offsetTime.test(c.closes_at) ||
        !Number.isInteger(c.cap) || (c.cap as number)<1 || (c.cap as number)>400 ||
        !text(c.consent?.version) || !text(c.consent?.text?.he) || !text(c.consent?.text?.en)) return null;
    const startsAt = Date.parse(c.opens_at), closesAt = Date.parse(c.closes_at);
    if (!(closesAt>startsAt)) return null;
    // Optional: only these codes may upload and only they are offered (default: P01 to P20). Distinct, known codes only.
    let participants = allParticipants;
    if (c.participants !== undefined) {
      if (!Array.isArray(c.participants) || c.participants.length<1 || c.participants.length>20 ||
          c.participants.some(p => typeof p !== "string" || !allParticipants.includes(p)) ||
          new Set(c.participants).size !== c.participants.length) return null;
      participants = [...(c.participants as string[])].sort();
    }
    return {event:c.event, opens:c.opens_at, closes:c.closes_at, startsAt, closesAt, cap:c.cap as number,
      prefix:`ph2/quarantine/${c.event}/photos/`, participants,
      consent:{version:c.consent.version, text:{he:c.consent.text.he, en:c.consent.text.en}}};
  } catch { return null; }
}
const maxBytes = 20*1024*1024;
const digest = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();
const fail = (status: number, code: string): never => { throw new HttpError(status,code); };
const headers = {
  "cache-control":"private, no-store",
  "cdn-cache-control":"no-store",
  "x-content-type-options":"nosniff",
  "referrer-policy":"no-referrer",
  "cross-origin-resource-policy":"same-origin",
  "x-robots-tag":"noindex, nofollow",
};
const keyFor = (event: Event, ordinal: number) => event.prefix+String(ordinal).padStart(3,"0");
const receiptFor = (ordinal: number) => String(ordinal).padStart(3,"0");

export const hasPh2OperatorBearer = (request: Request) =>
  /^Bearer +heocr_ph2_v1_/i.test(request.headers.get("authorization") ?? "");
export const isPh2Path = (path: string) => path === "/ph2" || path.startsWith("/ph2/") ||
  path === "/api/ph2" || path.startsWith("/api/ph2/");

async function matches(code: string, verifier: string | undefined) {
  return verifier !== undefined && digest.test(verifier) &&
    crypto.subtle.timingSafeEqual(encoder.encode(await hash(code)),encoder.encode(verifier));
}

function filename(request: Request) {
  let name: string;
  try { name=decodeURIComponent(request.headers.get("x-ph2-filename") ?? ""); }
  catch { return fail(400,"invalid_filename"); }
  if (!name || name==="." || name===".." || encoder.encode(name).length>240 ||
      /[\u0000-\u001f\u007f/\\]/.test(name)) return fail(400,"invalid_filename");
  return name;
}
async function entries(bucket: R2Bucket, event: Event) {
  const { prefix, cap } = event;
  const rows = new Map<number,R2Object>();
  let cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list({prefix,cursor,limit:cap,include:["customMetadata"]});
    for (const item of page.objects) {
      const ordinal = Number(item.key.slice(prefix.length));
      if (ordinal>=1 && ordinal<=cap && item.key===keyFor(event,ordinal)) rows.set(ordinal,item);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return rows;
}

async function upload(ctx: Ctx, bucket: R2Bucket, event: Event) {
  const { consent, cap, closesAt } = event;
  const { request, env, now } = ctx;
  assertSameOrigin(request);
  enforce({bucket:"ph2-attempt",max:120,windowS:60},await clientKey(env,request),now);
  const code = request.headers.get("x-ph2-event-code") ?? "";
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(code) || !await matches(code,env.PH2_EVENT_CODE_SHA256))
    return fail(403,"event_closed");
  const language = request.headers.get("x-ph2-consent-language");
  if (request.headers.get("x-ph2-consent") !== "confirmed" ||
      request.headers.get("x-ph2-consent-version") !== consent.version ||
      (language !== "he" && language !== "en")) return fail(409,"consent_required");
  const declared = request.headers.get("x-ph2-transfer");
  if (declared !== null && declared !== "recompressed") return fail(400,"invalid_transfer");
  const participant = request.headers.get("x-ph2-participant") ?? "";
  if (!event.participants.includes(participant)) return fail(400,"invalid_participant");
  const originalFilename = filename(request);
  if (request.headers.get("content-type") !== "application/octet-stream") return fail(415,"photo_required");
  const data = await readBytes(request,maxBytes,"photo_required");
  const originalSha256 = await hash(data);
  let safe;
  try { safe = sanitizePhoto(data); }
  catch (error) {
    if (error instanceof UnsupportedPhoto) return fail(415,"unsupported_or_unsafe_photo");
    throw error;
  }
  const sanitizedSha256 = await hash(safe.bytes);
  const metadata = {
    participant, originalFilename, originalSha256, sanitizedSha256, mime:safe.mime,
    make:safe.meta.make ?? "", model:safe.meta.model ?? "",
    removedTags:JSON.stringify([...safe.meta.removed].sort()),
    transfer:declared ?? "unknown",
    consentVersion:consent.version, consentLanguage:language, consentSha256:await hash(consent.text[language]),
    receivedAt:new Date(now).toISOString(),
  };
  if (encoder.encode(JSON.stringify(metadata)).length>1900) return fail(415,"unsupported_or_unsafe_photo");

  // A successful conditional PUT is the only admission write. No counter, reservation row, or raw object.
  for (let attempt=0;attempt<20;attempt++) {
    const listed = await entries(bucket,event);
    const duplicate = [...listed].find(([,photo]) =>
      photo.customMetadata?.originalSha256 === originalSha256 && photo.customMetadata.participant === participant);
    if (duplicate) return json({uploaded:1,receipt:receiptFor(duplicate[0]),duplicate:true},200,headers);
    let ordinal = 1;
    while (listed.has(ordinal)) ordinal++;
    if (ordinal>cap) return fail(409,"capture_limit");
    if (Date.now()>=closesAt) return fail(403,"event_closed");
    const stored = await bucket.put(keyFor(event,ordinal),safe.bytes,{
      onlyIf:{etagDoesNotMatch:"*"}, customMetadata:metadata,
      httpMetadata:{contentType:safe.mime,cacheControl:"private, no-store"},
    });
    if (stored) return json({uploaded:1,receipt:receiptFor(ordinal),duplicate:false},201,headers);
  }
  return fail(503,"capture_busy");
}

async function operator(ctx: Ctx, bucket: R2Bucket, event: Event) {
  const { cap, opens, closes } = event;
  const {request,env,url} = ctx;
  const token = /^Bearer (heocr_ph2_v1_[A-Za-z0-9_-]{43})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (request.method!=="GET" || !token || !await matches(token,env.PH2_OPERATOR_SHA256)) return fail(404,"not_found");
  if (url.pathname==="/api/ph2/operator/export") {
    const listed = await entries(bucket,event);
    const photos = [...listed].sort(([a],[b])=>a-b).map(([ordinal,item]) => {
      const m = item.customMetadata!;
      return {
        receipt:receiptFor(ordinal), participant:m.participant, original_filename:m.originalFilename,
        original_sha256:m.originalSha256, sanitized_sha256:m.sanitizedSha256,
        bytes:item.size, mime:m.mime, make:m.make || null, model:m.model || null,
        removed_tags:JSON.parse(m.removedTags!) as string[],
        transfer:m.transfer, received_at:m.receivedAt,
        consent_version:m.consentVersion, consent_language:m.consentLanguage, consent_sha256:m.consentSha256,
        download:`/api/ph2/operator/photos/${receiptFor(ordinal)}`,
      };
    });
    // One initial consent per participant. Individual uploads retain their own language and digest.
    const initial = new Map<string,{participant:string; date:string; version:string; language:string; sha256:string}>();
    for (const photo of photos) {
      if (!photo.participant || initial.has(photo.participant)) continue;
      const israelDate = new Date(Date.parse(photo.received_at!)+2*60*60*1000).toISOString().slice(0,10);
      initial.set(photo.participant,{
        participant:photo.participant,date:israelDate,version:photo.consent_version!,
        language:photo.consent_language!,sha256:photo.consent_sha256!,
      });
    }
    const { consent } = event;
    const consent_policy = {
      version:consent.version, sha256:{he:await hash(consent.text.he),en:await hash(consent.text.en)},
    };
    return json({schema:"heocr.ph2_phone_intake.v1",event:event.event,date:opens.slice(0,10),
      window:{opens_at:opens,closes_at:closes},count:photos.length,cap,consent_policy,consents:[...initial.values()],photos},200,headers);
  }
  const id = /^\/api\/ph2\/operator\/photos\/([0-9]{3})$/.exec(url.pathname)?.[1];
  if (!id || Number(id)<1 || Number(id)>cap) return fail(404,"not_found");
  const object = await bucket.get(keyFor(event,Number(id)));
  if (!object || !object.customMetadata?.sanitizedSha256) return fail(404,"not_found");
  return new Response(object.body,{headers:{...headers,
    "content-type":"application/octet-stream",
    "content-disposition":`attachment; filename="ph2-${id}"`,
    "x-content-sha256":object.customMetadata.sanitizedSha256,
  }});
}

const page = (event: Event) => uploadPage(event.consent,event.participants).replace('src="/ph1/upload.js"','src="/ph2/upload.js"');
const script = uploadScript.replaceAll('"/api/ph1/','"/api/ph2/').replaceAll('"x-ph1-','"x-ph2-');

export async function ph2Intake(ctx: Ctx): Promise<Response> {
  const { env,url,request,now } = ctx;
  const bucket = env.RESTRICTED_REFERENCE_MEDIA;
  const event = ph2Event(env.PH2_CONFIG);
  if (!bucket || !event || url.search || !canonicalContributorOrigin(env,url)) return fail(404,"not_found");
  // Read-only operator access persists when the capture window closes.
  if (url.pathname.startsWith("/api/ph2/operator/")) return operator(ctx,bucket,event);
  if (env.PH2_CAPTURE_ENABLED!=="1" || !digest.test(env.PH2_EVENT_CODE_SHA256 ?? "")) return fail(404,"not_found");
  if (now<event.startsAt || now>=event.closesAt) return fail(403,"event_closed");
  if (request.method==="GET" && (url.pathname==="/ph2" || url.pathname==="/ph2/")) {
    return new Response(page(event),{headers:{...headers,
      "content-type":"text/html; charset=utf-8",
      "content-security-policy":"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    }});
  }
  if (request.method==="GET" && url.pathname==="/ph2/upload.js") {
    return new Response(script,{headers:{...headers,"content-type":"application/javascript; charset=utf-8"}});
  }
  if (request.method==="POST" && url.pathname==="/api/ph2/upload") return upload(ctx,bucket,event);
  return fail(404,"not_found");
}
