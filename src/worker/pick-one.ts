import { OPEN_CONSENT_VERSION } from "../shared/open-contribution";
import { isChoice, PICK_ITEM, PICK_NOTE_MAX, PICK_QUORUM, PICK_ROUND, pickObject, type PickChoice, type PickItem, type PickMode } from "../shared/pick-one";
import { requireReviewer, type Ctx } from "./api";
import { reviewOwner } from "./complete-lines";
import { hex } from "./crypto";
import { assertSameOrigin, HttpError, json, readJson } from "./http";
import { hasOpenConsent, openContributionEnabled } from "./open-contribution";
import { enforce, LIMITS } from "./ratelimit";

// Every failure looks the same from outside: the item does not exist.
const missing = () => new HttpError(404,"not_found");

interface Row {
  id:string; round:string; slice:number; ord:number; reading_a:string; reading_gemini:string; diff:string; type:string;
  category:string; letter_pairs:string; crop_sha256:string; crop_offset:number; crop_size:number; source_url:string|null;
  tar_sha256:string; owner_keep:number; credit_he:string|null; credit_en:string|null; dash_rule:number; public:number;
  owner_choice:string|null; votes:number; choices:number;
}
const base = `SELECT i.*,s.tar_sha256,st.owner_keep,st.owner_choice,st.votes,st.choices,
    r.credit_he,r.credit_en,r.dash_rule,r.public
  FROM pick_status st JOIN pick_items i ON i.id=st.id
  JOIN pick_slices s ON s.round=i.round AND s.slice=i.slice JOIN pick_rounds r ON r.round=i.round`;
// Settled by the public: enough votes, all the same. Disputed: enough votes that differ.
const settled = `(st.owner_choice IS NULL AND st.votes>=${PICK_QUORUM} AND st.choices=1)`;
const disputed = `(st.owner_choice IS NULL AND st.votes>=${PICK_QUORUM} AND st.choices>1)`;
/** Open to volunteers: a public round, a slice the owner has not kept, a credited scan, no owner answer, votes still needed. */
const open = `(st.public=1 AND st.owner_keep=0 AND i.source_url IS NOT NULL AND st.owner_choice IS NULL AND st.votes<${PICK_QUORUM})`;
const owed = {
  // The owner's default queue: disputes first, then unanswered lines in slices he keeps.
  queue: `st.round=?1 AND (${disputed} OR (st.owner_keep=1 AND st.owner_choice IS NULL AND NOT ${settled}))`,
  all: `st.round=?1 AND st.owner_choice IS NULL AND NOT ${settled}`,
} as const;
const unvoted = "NOT EXISTS (SELECT 1 FROM pick_answers m WHERE m.item_id=i.id AND m.reviewer_id=?2)";

async function owner(ctx:Ctx,round:string,write:boolean) {
  if (write) assertSameOrigin(ctx.request);
  const {id}=await requireReviewer(ctx);
  enforce(write?LIMITS.writeMinute:LIMITS.readMinute,id,ctx.now);
  if (!PICK_ROUND.test(round) || !ctx.env.TRAIN_CAPTURE_MEDIA || !await reviewOwner(ctx,id)) throw missing();
  return id;
}

/** Volunteers: open contribution on, the current CC0 consent, not dropped, and not the owner (who has his own queue). */
async function volunteer(ctx:Ctx,write:boolean) {
  if (!openContributionEnabled(ctx.env,ctx.url) || !ctx.env.TRAIN_CAPTURE_MEDIA) throw missing();
  if (write) assertSameOrigin(ctx.request);
  const {id}=await requireReviewer(ctx);
  enforce(write?LIMITS.writeMinute:LIMITS.readMinute,id,ctx.now);
  if (!await hasOpenConsent(ctx.env.DB,id) || await reviewOwner(ctx,id) ||
      await ctx.env.DB.prepare("SELECT 1 FROM hw_rater_drops WHERE rater_id=?").bind(id).first()) throw missing();
  return id;
}

/** Hub counts. The owner sees his queue per round; everyone else sees the public lines (signed out: the total). */
export async function pickCounts(ctx:Ctx,id:string|null) {
  if (id && await reviewOwner(ctx,id)) {
    // A card per round with open lines, so "all lines" and keeping a slice stay reachable; n is his queue.
    const {results}=await ctx.env.DB.prepare(`SELECT st.round AS round,
        SUM(CASE WHEN ${owed.queue.replace("st.round=?1 AND ","")} THEN 1 ELSE 0 END) AS n
      FROM pick_status st JOIN pick_items i ON i.id=st.id WHERE ${owed.all.replace("st.round=?1 AND ","")}
      GROUP BY st.round ORDER BY st.round`).all<{round:string;n:number}>();
    return results.length ? {pickRounds:results} : {};
  }
  const n=await ctx.env.DB.prepare(`SELECT COUNT(*) AS n FROM pick_status st JOIN pick_items i ON i.id=st.id
    WHERE ${open} AND (?2 IS NULL OR ${unvoted})`).bind(null,id).first<number>("n");
  return n ? {pickLines:n} : {};
}

function item(row:Row):PickItem {
  return {id:row.id,a:row.reading_a,gemini:row.reading_gemini,diff:JSON.parse(row.diff),type:row.type,
    category:row.category,letterPairs:JSON.parse(row.letter_pairs),slice:row.slice,slices:0,sliceDone:0,sliceTotal:0,done:0,total:0,
    ...(row.dash_rule?{dashRule:true}:{})};
}

async function ownerView(ctx:Ctx,id:string,round:string,row:Row,mode:PickMode):Promise<PickItem> {
  const progress=await ctx.env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM pick_slices WHERE round=?1 AND active=1) AS slices,
      (SELECT COUNT(*) FROM pick_status st JOIN pick_items i ON i.id=st.id WHERE ${owed[mode]}) AS left,
      (SELECT COUNT(*) FROM pick_items WHERE round=?1 AND slice=?2 AND active=1) AS sliceTotal,
      (SELECT COUNT(*) FROM pick_status st WHERE st.round=?1 AND st.slice=?2 AND (st.owner_choice IS NOT NULL OR ${settled})) AS sliceDone,
      (SELECT COUNT(*) FROM pick_status st WHERE st.round=?1) AS total,
      (SELECT COUNT(*) FROM pick_status st WHERE st.round=?1 AND (st.owner_choice IS NOT NULL OR ${settled})) AS done`)
    .bind(round,row.slice).first<{slices:number;left:number;sliceTotal:number;sliceDone:number;total:number;done:number}>();
  const {results:votes}=await ctx.env.DB.prepare("SELECT choice FROM pick_public_votes WHERE item_id=? ORDER BY answered_at")
    .bind(row.id).all<{choice:PickChoice}>();
  const mine=await ctx.env.DB.prepare("SELECT choice,note FROM pick_answers WHERE item_id=? AND reviewer_id=? AND owner=1")
    .bind(row.id,id).first<{choice:string;note:string}>();
  return {...item(row),...progress!,
    ...(votes.length?{votes:votes.map(v=>v.choice)}:{}),...(row.owner_keep?{kept:true}:{}),
    ...(row.owner_choice===null && row.votes>=PICK_QUORUM && row.choices>1?{disputed:true}:{}),
    ...(mine && isChoice(mine.choice)?{answer:{choice:mine.choice,note:mine.note}}:{})};
}

function mode(ctx:Ctx):PickMode {
  return ctx.url.searchParams.get("mode")==="all" ? "all" : "queue";
}

/** The owner's next line: disputes first, then kept slices; or, in "all" mode, every open line in package order. */
export async function pickNext(ctx:Ctx,round:string) {
  const id=await owner(ctx,round,false), m=mode(ctx);
  const row=await ctx.env.DB.prepare(`${base} WHERE ${owed[m]}
    ORDER BY ${m==="queue"?`${disputed} DESC,`:""}i.slice,i.ord LIMIT 1`).bind(round).first<Row>();
  return json({item:row?await ownerView(ctx,id,round,row,m):null});
}

/** One line with the owner's saved answer, so Back can show and change it. */
export async function pickItem(ctx:Ctx,round:string,itemId:string) {
  const id=await owner(ctx,round,false);
  if (!PICK_ITEM.test(itemId)) throw missing();
  const row=await ctx.env.DB.prepare(`${base} WHERE st.round=?1 AND i.id=?2`).bind(round,itemId).first<Row>();
  if (!row) throw missing();
  return json({item:await ownerView(ctx,id,round,row,mode(ctx))});
}

async function crop(ctx:Ctx,row:Row|null) {
  if (!row) throw missing();
  const obj=await ctx.env.TRAIN_CAPTURE_MEDIA!.get(pickObject(row.tar_sha256),{range:{offset:row.crop_offset,length:row.crop_size}});
  if (!obj) throw missing();
  const bytes=new Uint8Array(await obj.arrayBuffer());
  if (bytes.length!==row.crop_size || hex(await crypto.subtle.digest("SHA-256",bytes))!==row.crop_sha256) throw missing();
  return new Response(bytes,{headers:{"content-type":"image/png","cache-control":"private, no-store",
    "x-content-type-options":"nosniff","cross-origin-resource-policy":"same-origin","referrer-policy":"no-referrer"}});
}

/** The crop bytes, range-read from the verified slice tar and re-hashed on every request. */
export async function pickCrop(ctx:Ctx,round:string,itemId:string) {
  await owner(ctx,round,false);
  if (!PICK_ITEM.test(itemId)) throw missing();
  return crop(ctx,await ctx.env.DB.prepare(`${base} WHERE st.round=?1 AND i.id=?2`).bind(round,itemId).first<Row>());
}

async function note(ctx:Ctx) {
  const {choice,note=""}=await readJson(ctx.request,8*1024);
  if (!isChoice(choice) || typeof note!=="string" || [...note].length>PICK_NOTE_MAX) throw new HttpError(400,"invalid_answer");
  return {choice,note:note.trim()};
}

/** Save or change the owner's choice. It overrides public votes and keeps the line out of the public stream. */
export async function pickAnswer(ctx:Ctx,round:string,itemId:string) {
  const id=await owner(ctx,round,true);
  if (!PICK_ITEM.test(itemId)) throw missing();
  const {choice,note:text}=await note(ctx);
  const saved=await ctx.env.DB.prepare(`INSERT INTO pick_answers(item_id,reviewer_id,choice,note,answered_at,owner)
    SELECT i.id,?2,?4,?5,?6,1 FROM pick_items i JOIN pick_slices s ON s.round=i.round AND s.slice=i.slice AND s.active=1
    WHERE i.round=?1 AND i.id=?3 AND i.active=1
    ON CONFLICT(item_id,reviewer_id) DO UPDATE SET choice=excluded.choice,note=excluded.note,answered_at=excluded.answered_at`)
    .bind(round,id,itemId,choice,text,new Date(ctx.now).toISOString()).run();
  if (!saved.meta.changes) throw missing();
  return json({ok:true});
}

/** Keep a slice for the owner (hidden from the public) or release it. Answers and votes are unchanged. */
export async function pickKeep(ctx:Ctx,round:string,slice:string) {
  await owner(ctx,round,true);
  const {keep}=await readJson(ctx.request,1024);
  if (typeof keep!=="boolean" || !/^\d{1,3}$/.test(slice)) throw new HttpError(400,"invalid_keep");
  const saved=await ctx.env.DB.prepare("UPDATE pick_slices SET owner_keep=? WHERE round=? AND slice=? AND active=1")
    .bind(Number(keep),round,Number(slice)).run();
  if (!saved.meta.changes) throw missing();
  return json({ok:true,keep});
}

async function publicRow(ctx:Ctx,id:string,itemId?:string) {
  return itemId
    ? ctx.env.DB.prepare(`${base} WHERE ${open} AND i.id=?1 AND ${unvoted}`).bind(itemId,id).first<Row>()
    // Finish lines that already have a vote first, so items settle; then package order.
    : ctx.env.DB.prepare(`${base} WHERE ${open} AND ${unvoted} ORDER BY st.votes DESC,i.round,i.slice,i.ord LIMIT 1`)
      .bind(null,id).first<Row>();
}

/** A volunteer's next line: two agreeing votes settle it, a disagreement goes to the owner. */
export async function pickPublicNext(ctx:Ctx) {
  const id=await volunteer(ctx,false);
  const row=await publicRow(ctx,id);
  if (!row) return json({item:null});
  const left=await ctx.env.DB.prepare(`SELECT COUNT(*) AS n FROM pick_status st JOIN pick_items i ON i.id=st.id
    WHERE ${open} AND ${unvoted}`).bind(null,id).first<number>("n");
  return json({item:{...item(row),left:left??0,credit:{he:row.credit_he!,en:row.credit_en!},sourceUrl:row.source_url!}});
}

export async function pickPublicCrop(ctx:Ctx,itemId:string) {
  const id=await volunteer(ctx,false);
  if (!PICK_ITEM.test(itemId)) throw missing();
  return crop(ctx,await publicRow(ctx,id,itemId));
}

/** One CC0 vote per volunteer and line, only while the line still needs votes. */
export async function pickPublicAnswer(ctx:Ctx,itemId:string) {
  const id=await volunteer(ctx,true);
  if (!PICK_ITEM.test(itemId)) throw missing();
  const {choice,note:text}=await note(ctx);
  const saved=await ctx.env.DB.prepare(`INSERT INTO pick_answers(item_id,reviewer_id,choice,note,answered_at,owner,consent_version,licence)
    SELECT i.id,?2,?3,?4,?5,0,?6,'CC0-1.0' FROM pick_status st JOIN pick_items i ON i.id=st.id
    WHERE ${open} AND i.id=?1 ON CONFLICT(item_id,reviewer_id) DO NOTHING`)
    .bind(itemId,id,choice,text,new Date(ctx.now).toISOString(),OPEN_CONSENT_VERSION).run();
  if (!saved.meta.changes) throw new HttpError(409,"already_settled");
  return json({ok:true});
}
