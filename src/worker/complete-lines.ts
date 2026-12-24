import { isPin, lineObject, projectedRevision, revision } from "../shared/complete-lines";
import { OPEN_CONSENT_VERSION } from "../shared/open-contribution";
import { isAdmin } from "./admins";
import { requireReviewer, type Ctx } from "./api";
import { hex } from "./crypto";
import { assertSameOrigin, HttpError, json, MAX_PAGE_BODY_BYTES, readJson } from "./http";
import { hasOpenConsent, openContributionEnabled } from "./open-contribution";
import { enforce, LIMITS } from "./ratelimit";

const missing = () => new HttpError(404,"not_found");
export async function reviewOwner(ctx:Ctx,id:string|null) {
  return !!id && id===ctx.env.RESTRICTED_REFERENCE_REVIEWER_ID && isAdmin(ctx.env,id) &&
    Boolean(await ctx.env.DB.prepare("SELECT 1 FROM review_owner_accounts WHERE reviewer_id=?").bind(id).first());
}
const due = " FROM line_due p WHERE stream=?1 AND NOT EXISTS (SELECT 1 FROM line_answers WHERE page_id=p.id AND reviewer_id=?2)";
/**
 * One label per page comes first (owner, 2026-12-25): a page someone completed is offered again only once every page of
 * its stream was completed by someone. A page opened before that is still saved.
 */
const answered = (p:string) => `EXISTS (SELECT 1 FROM line_answers a WHERE a.page_id=${p}.id
  AND NOT EXISTS (SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=a.reviewer_id))`;
const offered = `${due} AND (NOT ${answered("p")} OR NOT EXISTS (SELECT 1 FROM line_due u WHERE u.stream=?1 AND NOT ${answered("u")}))`;
export async function lineCounts(ctx:Ctx,id:string|null) {
  const count=(stream:string)=>ctx.env.DB.prepare("SELECT count(*) AS n"+offered).bind(stream,id).first<number>("n");
  const publicPages=await count("public"),privatePages=await reviewOwner(ctx,id) ? await count("owner") : 0;
  return {...(publicPages?{publicPages}:{}),...(privatePages?{privatePages}:{})};
}
interface Row {id:string; hints:string|null; media_type:string; width:number; height:number; original_count:number; extraction_sha256:string}

async function object(ctx:Ctx,pin:string,max:number) {
  if (!isPin(pin)) throw missing();
  const obj=await ctx.env.TRAIN_CAPTURE_MEDIA!.get(lineObject(pin));
  if (!obj || obj.size>max) throw missing();
  const bytes=await obj.arrayBuffer();
  if (hex(await crypto.subtle.digest("SHA-256",bytes))!==pin) throw missing();
  return bytes;
}

/** A retry after a lost reply: the same person sends the same page again, and it is already stored. */
const stored=async(db:D1Database,page:string,id:string,data:object)=>
  await db.prepare("SELECT revision FROM line_answers WHERE page_id=? AND reviewer_id=?").bind(page,id).first<string>("revision")===JSON.stringify(data);

export async function completeLines(ctx:Ctx,stream:string,page?:string) {
  const write=ctx.request.method==="POST";
  if (write) assertSameOrigin(ctx.request);
  const {id}=await requireReviewer(ctx);
  enforce(write?LIMITS.writeMinute:LIMITS.readMinute,id,ctx.now);
  const db=ctx.env.DB;
  const isOwner=await reviewOwner(ctx,id);
  if (!openContributionEnabled(ctx.env,ctx.url) || !ctx.env.TRAIN_CAPTURE_MEDIA ||
      (stream!=="public" && (stream!=="owner" || !isOwner)) ||
      !(await hasOpenConsent(db,id)) ||
      await db.prepare("SELECT 1 FROM hw_rater_drops WHERE rater_id=?").bind(id).first()) throw missing();
  const columns="SELECT id,width,height,original_count,extraction_sha256,hints,media_type";
  if (!page) {
    const skip=ctx.url.searchParams.get("after");
    if (skip && !isPin(skip)) throw missing();
    const previous=skip ? await db.prepare("SELECT handwriting FROM line_due WHERE id=? AND stream=?")
      .bind(skip,stream).first<number>("handwriting") : null;
    // Without a page to continue from, each person starts at their own place, so two people do not open the same page.
    const start=skip ? "" : hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode("lines/"+id)));
    const row=await db.prepare(columns+offered+` ORDER BY
      (handwriting>?4 OR (handwriting=?4 AND id<=?3)),handwriting DESC,(id<=?5),id LIMIT 1`)
      .bind(stream,id,skip??"",previous??2,start).first<Row>();
    if (!row) return json({page:null});
    const data=JSON.parse(new TextDecoder().decode(await object(ctx,row.extraction_sha256,MAX_PAGE_BODY_BYTES)));
    if (!revision(data,row.width,row.height) || data.lines.length!==row.original_count) throw missing();
    return json({page:{id:row.id,width:row.width,height:row.height,...data,...(row.hints?{hints:JSON.parse(row.hints)}:{})}});
  }
  const row=await db.prepare(columns+due+" AND id=?3").bind(stream,id,page).first<Row>();
  if (!row) {
    if (write) {
      const {countConfirmed:_,...data}=await readJson(ctx.request,MAX_PAGE_BODY_BYTES);
      if (await stored(db,page,id,data)) return json({ok:true});
    }
    throw missing();
  }
  if (write && row.hints && JSON.parse(row.hints).recapture===true) throw new HttpError(409,"recapture_required");
  if (!write) return new Response(await object(ctx,row.id,12*1024*1024),{headers:{
    "content-type":row.media_type,"cache-control":"private, no-store","x-content-type-options":"nosniff",
    "cross-origin-resource-policy":"same-origin","referrer-policy":"no-referrer"}});
  const {countConfirmed,...data}=await readJson(ctx.request,MAX_PAGE_BODY_BYTES);
  if (row.hints && countConfirmed!==true) throw new HttpError(400,"count_required");
  if (!revision(data,row.width,row.height,row.original_count)) throw new HttpError(400,"invalid_revision");
  const saved=await db.prepare(`INSERT OR IGNORE INTO line_answers
    (page_id,reviewer_id,revision,consent_version,licence,owner,answered_at,count_confirmed,rectification)
    SELECT id,?2,?4,?5,'CC0-1.0',?6,?7,?9,?10 ${due} AND id=?3 AND extraction_sha256=?8`)
    .bind(stream,id,page,JSON.stringify(data),OPEN_CONSENT_VERSION,Number(isOwner),
      new Date(ctx.now).toISOString(),row.extraction_sha256,Number(!!row.hints),JSON.stringify(projectedRevision(data))).run();
  if (!saved.meta.changes && !await stored(db,page,id,data)) throw new HttpError(409,"already_completed");
  return json({ok:true});
}
