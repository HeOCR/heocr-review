import { isChoice, PICK_ITEM, PICK_NOTE_MAX, PICK_ROUND, pickObject, type PickItem } from "../shared/pick-one";
import { requireReviewer, type Ctx } from "./api";
import { reviewOwner } from "./complete-lines";
import { hex } from "./crypto";
import { assertSameOrigin, HttpError, json, readJson } from "./http";
import { enforce, LIMITS } from "./ratelimit";

// Every failure looks the same to a non-owner: the task does not exist.
const missing = () => new HttpError(404,"not_found");

interface Row {
  id:string; slice:number; ord:number; reading_a:string; reading_gemini:string; diff:string; type:string;
  category:string; letter_pairs:string; crop_sha256:string; crop_offset:number; crop_size:number;
  tar_sha256:string; choice:string|null; note:string|null;
}
const active = "JOIN pick_slices s ON s.round=i.round AND s.slice=i.slice AND s.active=1";
const select = `SELECT i.*,s.tar_sha256,a.choice,a.note FROM pick_items i ${active}
  LEFT JOIN pick_answers a ON a.item_id=i.id AND a.reviewer_id=?2 WHERE i.round=?1`;

async function owner(ctx:Ctx,round:string,write:boolean) {
  if (write) assertSameOrigin(ctx.request);
  const {id}=await requireReviewer(ctx);
  enforce(write?LIMITS.writeMinute:LIMITS.readMinute,id,ctx.now);
  if (!PICK_ROUND.test(round) || !ctx.env.TRAIN_CAPTURE_MEDIA || !await reviewOwner(ctx,id)) throw missing();
  return id;
}

/** The owner's remaining items across active rounds, for the task hub. Never computed for anyone else. */
export async function pickCounts(ctx:Ctx,id:string|null) {
  if (!id || !await reviewOwner(ctx,id)) return {};
  const {results}=await ctx.env.DB.prepare(`SELECT i.round AS round,COUNT(*) AS n FROM pick_items i ${active}
    WHERE NOT EXISTS (SELECT 1 FROM pick_answers a WHERE a.item_id=i.id AND a.reviewer_id=?1)
    GROUP BY i.round ORDER BY i.round`).bind(id).all<{round:string;n:number}>();
  return results.length ? {pickRounds:results} : {};
}

async function view(ctx:Ctx,id:string,round:string,row:Row):Promise<PickItem> {
  const progress=await ctx.env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM pick_slices WHERE round=?1 AND active=1) AS slices,
      (SELECT COUNT(*) FROM pick_items i ${active} WHERE i.round=?1) AS total,
      (SELECT COUNT(*) FROM pick_items i WHERE i.round=?1 AND i.slice=?3) AS sliceTotal,
      (SELECT COUNT(*) FROM pick_answers a JOIN pick_items i ON i.id=a.item_id ${active}
        WHERE i.round=?1 AND a.reviewer_id=?2) AS done,
      (SELECT COUNT(*) FROM pick_answers a JOIN pick_items i ON i.id=a.item_id
        WHERE i.round=?1 AND i.slice=?3 AND a.reviewer_id=?2) AS sliceDone`)
    .bind(round,id,row.slice).first<{slices:number;total:number;sliceTotal:number;done:number;sliceDone:number}>();
  return {id:row.id,a:row.reading_a,gemini:row.reading_gemini,diff:JSON.parse(row.diff),type:row.type,
    category:row.category,letterPairs:JSON.parse(row.letter_pairs),slice:row.slice,
    slices:progress!.slices,sliceDone:progress!.sliceDone,sliceTotal:progress!.sliceTotal,done:progress!.done,total:progress!.total,
    ...(isChoice(row.choice)?{answer:{choice:row.choice,note:row.note??""}}:{})};
}

/** The first unanswered item in the lowest active slice, in package order. */
export async function pickNext(ctx:Ctx,round:string) {
  const id=await owner(ctx,round,false);
  const row=await ctx.env.DB.prepare(select+" AND a.choice IS NULL ORDER BY i.slice,i.ord LIMIT 1").bind(round,id).first<Row>();
  return json({item:row?await view(ctx,id,round,row):null});
}

/** One item with the owner's saved answer, so Back can show and change it. */
export async function pickItem(ctx:Ctx,round:string,item:string) {
  const id=await owner(ctx,round,false);
  if (!PICK_ITEM.test(item)) throw missing();
  const row=await ctx.env.DB.prepare(select+" AND i.id=?3").bind(round,id,item).first<Row>();
  if (!row) throw missing();
  return json({item:await view(ctx,id,round,row)});
}

/** The crop bytes, range-read from the verified slice tar and re-hashed on every request. */
export async function pickCrop(ctx:Ctx,round:string,item:string) {
  const id=await owner(ctx,round,false);
  if (!PICK_ITEM.test(item)) throw missing();
  const row=await ctx.env.DB.prepare(select+" AND i.id=?3").bind(round,id,item).first<Row>();
  if (!row) throw missing();
  const obj=await ctx.env.TRAIN_CAPTURE_MEDIA!.get(pickObject(row.tar_sha256),{range:{offset:row.crop_offset,length:row.crop_size}});
  if (!obj) throw missing();
  const bytes=new Uint8Array(await obj.arrayBuffer());
  if (bytes.length!==row.crop_size || hex(await crypto.subtle.digest("SHA-256",bytes))!==row.crop_sha256) throw missing();
  return new Response(bytes,{headers:{"content-type":"image/png","cache-control":"private, no-store",
    "x-content-type-options":"nosniff","cross-origin-resource-policy":"same-origin","referrer-policy":"no-referrer"}});
}

/** Save or change the owner's choice. A note is optional free text. */
export async function pickAnswer(ctx:Ctx,round:string,item:string) {
  const id=await owner(ctx,round,true);
  if (!PICK_ITEM.test(item)) throw missing();
  const {choice,note=""}=await readJson(ctx.request,8*1024);
  if (!isChoice(choice) || typeof note!=="string" || [...note].length>PICK_NOTE_MAX) throw new HttpError(400,"invalid_answer");
  const saved=await ctx.env.DB.prepare(`INSERT INTO pick_answers(item_id,reviewer_id,choice,note,answered_at)
    SELECT i.id,?2,?4,?5,?6 FROM pick_items i ${active} WHERE i.round=?1 AND i.id=?3
    ON CONFLICT(item_id,reviewer_id) DO UPDATE SET choice=excluded.choice,note=excluded.note,answered_at=excluded.answered_at`)
    .bind(round,id,item,choice,note.trim(),new Date(ctx.now).toISOString()).run();
  if (!saved.meta.changes) throw missing();
  return json({ok:true});
}
