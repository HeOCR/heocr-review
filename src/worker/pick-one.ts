import { OPEN_CONSENT_VERSION } from "../shared/open-contribution";
import { CHOOSE_ANSWERS, CHOOSE_GOLD_ANSWERS, cleanTyped, isChoice, PICK_BATCH, PICK_COUNT_CAP, PICK_FIX_MAX, PICK_ITEM, PICK_KINDS, PICK_LEASE_MS, PICK_NOTE_MAX, PICK_ROUND,
  pickObject, type PickItem, type PickKind } from "../shared/pick-one";
import { requireReviewer, type Ctx } from "./api";
import { reviewOwner } from "./complete-lines";
import { hex } from "./crypto";
import { assertSameOrigin, HttpError, json, readJson } from "./http";
import { hasOpenConsent, openContributionEnabled } from "./open-contribution";
import { enforce, LIMITS } from "./ratelimit";

// Every failure looks the same from outside: the item does not exist.
const missing = () => new HttpError(404,"not_found");

/**
 * Who is asking. The owner works one round at a time (public or not); a volunteer works the public rounds of one kind
 * (pick, confirm or type), each its own task card. Crops and answers take any public kind: the lease decides.
 * SQL parameters: ?1 reviewer, ?2 now, ?3 the round (owner) or "kind:pick" / "kind:confirm" / "kind:type" / "kind:*".
 * Round names never contain ":".
 */
interface Scope {reviewer:string; owner:boolean; round:string}
const publicKind = "r.public=1 AND (?3='kind:*' OR r.kind=substr(?3,6))";
const inScope = `i.active=1 AND EXISTS (SELECT 1 FROM pick_slices s WHERE s.round=i.round AND s.slice=i.slice AND s.active=1)
  AND (CASE WHEN ?3 GLOB 'kind:*'
    THEN i.source_url IS NOT NULL AND EXISTS (SELECT 1 FROM pick_rounds r WHERE r.round=i.round AND ${publicKind})
    ELSE i.round=?3 END)`;
/** A volunteer's lines of one kind, driven from the few rounds and slices: a kind's lines are found without reading the others. */
const publicLines = `FROM pick_rounds r CROSS JOIN pick_slices s CROSS JOIN pick_items i
  WHERE s.round=r.round AND s.active=1 AND i.round=s.round AND i.slice=s.slice AND ${publicKind}
  AND i.active=1 AND i.source_url IS NOT NULL`;
/** One answer decides a line; a "choose" item needs CHOOSE_ANSWERS (a known-answer item CHOOSE_GOLD_ANSWERS) from different people. */
const decided = `(SELECT COUNT(*) FROM pick_valid_answers v WHERE v.item_id=i.id)>=CASE WHEN i.candidates IS NULL THEN 1
  WHEN i.gold IS NOT NULL THEN ${CHOOSE_GOLD_ANSWERS} ELSE ${CHOOSE_ANSWERS} END`;
const held = "EXISTS (SELECT 1 FROM pick_leases l WHERE l.item_id=i.id AND l.expires_at>?2)";
const mine = "EXISTS (SELECT 1 FROM pick_leases l WHERE l.item_id=i.id AND l.reviewer_id=?1)";
/** In the pool: in scope, nobody decided it, nobody holds it, and this reviewer never answered it. */
const pool = `${inScope} AND NOT ${decided} AND NOT ${held}
  AND NOT EXISTS (SELECT 1 FROM pick_answers m WHERE m.item_id=i.id AND m.reviewer_id=?1)`;
/** This reviewer's batch: lines leased to them and still undecided. */
const batch = `${inScope} AND NOT ${decided} AND EXISTS (SELECT 1 FROM pick_leases l WHERE l.item_id=i.id AND l.reviewer_id=?1 AND l.expires_at>?2)`;
/**
 * One label per line comes first (owner, 2026-12-25). A "choose" item takes several answers, so an answered one is
 * offered again only once every item of its task has an answer. Other kinds close at one answer.
 */
const unanswered = "NOT EXISTS (SELECT 1 FROM pick_valid_answers v WHERE v.item_id=i.id)";
async function firstPass(ctx:Ctx,s:Scope) {
  const lines=s.owner?`FROM pick_items i WHERE ${inScope}`:publicLines;
  return await ctx.env.DB.prepare(`SELECT 1 AS hit ${lines} AND i.candidates IS NOT NULL AND ${unanswered}
    AND ?1=?1 AND ?2=?2 LIMIT 1`).bind(...args(s,ctx.now)).first() ? ` AND (i.candidates IS NULL OR ${unanswered})` : "";
}
const args = (s:Scope,now:number) => [s.reviewer,now,s.round] as const;

interface Row {
  id:string; round:string; slice:number; ord:number; reading_a:string; reading_gemini:string; diff:string; type:string;
  candidates:string|null; context:string|null; crop_sha256:string; crop_offset:number; crop_size:number; source_url:string|null;
  tar_sha256:string; credit_he:string|null; credit_en:string|null; dash_rule:number; public:number; kind:PickKind;
}
const select = `SELECT i.*,s.tar_sha256,r.credit_he,r.credit_en,r.dash_rule,r.public,r.kind FROM pick_items i
  JOIN pick_slices s ON s.round=i.round AND s.slice=i.slice JOIN pick_rounds r ON r.round=i.round`;

async function owner(ctx:Ctx,round:string,write:boolean):Promise<Scope> {
  if (write) assertSameOrigin(ctx.request);
  const {id}=await requireReviewer(ctx);
  enforce(write?LIMITS.writeMinute:LIMITS.readMinute,id,ctx.now);
  if (!PICK_ROUND.test(round) || !ctx.env.TRAIN_CAPTURE_MEDIA || !await reviewOwner(ctx,id)) throw missing();
  return {reviewer:id,owner:true,round};
}

/** Volunteers: open contribution on, the current CC0 consent, not dropped, and not the owner (who has his own page). */
async function volunteer(ctx:Ctx,write:boolean,kind:PickKind|"*"="*"):Promise<Scope> {
  if (!openContributionEnabled(ctx.env,ctx.url) || !ctx.env.TRAIN_CAPTURE_MEDIA) throw missing();
  if (write) assertSameOrigin(ctx.request);
  const {id}=await requireReviewer(ctx);
  enforce(write?LIMITS.writeMinute:LIMITS.readMinute,id,ctx.now);
  if (!await hasOpenConsent(ctx.env.DB,id) || await reviewOwner(ctx,id) ||
      await ctx.env.DB.prepare("SELECT 1 FROM hw_rater_drops WHERE rater_id=?").bind(id).first()) throw missing();
  return {reviewer:id,owner:false,round:"kind:"+kind};
}

/** The public kind a volunteer's "next" asks for: ?kind=confirm or type, else pick. Anything else is not found. */
function askedKind(ctx:Ctx):PickKind {
  const kind=ctx.url.searchParams.get("kind") ?? "pick";
  if (!(PICK_KINDS as readonly string[]).includes(kind)) throw missing();
  return kind as PickKind;
}

/** Hub counts: the owner gets a card per round with lines open to him; everyone else one public count. */
export async function pickCounts(ctx:Ctx,id:string|null) {
  const now=ctx.now;
  if (id && await reviewOwner(ctx,id)) {
    const {results}=await ctx.env.DB.prepare(`SELECT i.round AS round,COUNT(*) AS n,SUM(${unanswered}) AS fresh,MAX(i.candidates IS NOT NULL) AS choose FROM pick_items i
      WHERE i.active=1 AND EXISTS (SELECT 1 FROM pick_slices s WHERE s.round=i.round AND s.slice=i.slice AND s.active=1)
      AND NOT ${decided} AND (NOT ${held} OR ${mine}) GROUP BY i.round ORDER BY i.round`)
      .bind(id,now).all<{round:string;n:number;fresh:number;choose:number}>();
    const rounds=[];
    for (const {round,n,fresh,choose} of results) {
      const open=choose && await firstPass(ctx,{reviewer:id,owner:true,round}) ? fresh : n;
      if (open) rounds.push({round,n:open});
    }
    return rounds.length ? {pickRounds:rounds} : {};
  }
  const counts:Record<string,number>={};
  for (const kind of PICK_KINDS) {
    const pass=kind==="choose" ? await firstPass(ctx,{reviewer:id??"",owner:false,round:"kind:choose"}) : "";
    const n=await ctx.env.DB.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 ${publicLines} AND NOT ${decided}${pass}
      AND (NOT ${held} OR ${mine}) LIMIT ${PICK_COUNT_CAP+1})`).bind(id??"",now,"kind:"+kind).first<number>("n");
    if (n) counts[kind+"Lines"]=n;
  }
  return counts;
}

/** Claim a random batch: a random slice with open lines, then its first open lines in order, leased atomically. */
/** Probes per claim before one statement over every slice; most claims need one or two. */
const PICK_PROBES = 6;
async function claim(ctx:Ctx,s:Scope) {
  const now=ctx.now, db=ctx.env.DB;
  const open=pool+await firstPass(ctx,s);
  // Shuffle the scope's active slices here and probe one at a time: a probe stops at its slice's first open line
  // (a few rows). One random-ordered statement over all slices made SQLite read every line of the big rounds.
  const {results:slices}=await db.prepare(`SELECT s.round AS round,s.slice AS slice FROM pick_rounds r CROSS JOIN pick_slices s
    WHERE s.round=r.round AND s.active=1 AND (CASE WHEN ?3 GLOB 'kind:*' THEN ${publicKind} ELSE r.round=?3 END)`)
    .bind(...args(s,now)).all<{round:string;slice:number}>();
  for (let i=slices.length-1; i>0; i--) { const j=Math.floor(Math.random()*(i+1)); [slices[i],slices[j]]=[slices[j]!,slices[i]!]; }
  const probe=db.prepare(`SELECT 1 AS hit FROM pick_items i WHERE i.round=?4 AND i.slice=?5 AND ${open} LIMIT 1`);
  let slice:{round:string;slice:number}|null=null;
  for (const c of slices.slice(0,PICK_PROBES))
    if (await probe.bind(...args(s,now),c.round,c.slice).first()) { slice=c; break; }
  // Nearly done: the few open slices are found in one pass.
  if (!slice && slices.length>PICK_PROBES) slice=await db.prepare(`SELECT s.round AS round,s.slice AS slice FROM pick_rounds r CROSS JOIN pick_slices s
    WHERE s.round=r.round AND s.active=1 AND (CASE WHEN ?3 GLOB 'kind:*' THEN ${publicKind} ELSE r.round=?3 END)
    AND EXISTS (SELECT 1 FROM pick_items i WHERE i.round=s.round AND i.slice=s.slice AND ${open})
    ORDER BY random() LIMIT 1`).bind(...args(s,now)).first<{round:string;slice:number}>();
  if (!slice) return;
  // One statement: a line someone else holds (or decided meanwhile) is never taken over; only expired leases are.
  await ctx.env.DB.prepare(`INSERT INTO pick_leases(item_id,reviewer_id,claimed_at,expires_at)
    SELECT i.id,?1,?2,?6 FROM pick_items i WHERE ${open} AND i.round=?4 AND i.slice=?5 ORDER BY i.ord LIMIT ${PICK_BATCH}
    ON CONFLICT(item_id) DO UPDATE SET reviewer_id=excluded.reviewer_id,claimed_at=excluded.claimed_at,expires_at=excluded.expires_at
    WHERE pick_leases.expires_at<=excluded.claimed_at`)
    .bind(...args(s,now),slice.round,slice.slice,now+PICK_LEASE_MS).run();
}

async function view(ctx:Ctx,s:Scope,row:Row):Promise<PickItem> {
  const now=ctx.now, pass=row.kind==="choose" ? await firstPass(ctx,s) : "";
  const counts=await ctx.env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM pick_items i WHERE ${batch}) AS batchLeft,
      (SELECT COUNT(*) FROM (${s.owner?`SELECT 1 FROM pick_items i WHERE ${inScope} AND NOT ${decided} AND NOT ${held}${pass}`
        :`SELECT 1 ${publicLines} AND NOT ${decided} AND NOT ${held}${pass} LIMIT ${PICK_COUNT_CAP+1}`})) AS open`)
    .bind(...args(s,now)).first<{batchLeft:number;open:number}>();
  // The item's category and letter pairs stay here: they are for the analysis, and can describe a known answer.
  const item:PickItem={id:row.id,a:row.reading_a,gemini:row.reading_gemini,diff:JSON.parse(row.diff),type:row.type,slice:row.slice,
    batchLeft:counts!.batchLeft,open:counts!.open,
    ...(row.dash_rule && row.kind==="pick"?{dashRule:true}:{}),...(row.kind!=="pick"?{kind:row.kind}:{}),
    ...(row.kind==="choose" && row.candidates?{candidates:JSON.parse(row.candidates) as string[],...(row.context?{context:row.context}:{})}:{}),
    ...(row.public && row.credit_he && row.credit_en && row.source_url?{credit:{he:row.credit_he,en:row.credit_en},sourceUrl:row.source_url}:{})};
  if (!s.owner) return item;
  const round=await ctx.env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM pick_items i WHERE ${inScope}) AS total,
      (SELECT COUNT(*) FROM pick_items i WHERE ${inScope} AND ${decided}) AS done`)
    .bind(...args(s,now)).first<{total:number;done:number}>();
  const saved=await ctx.env.DB.prepare("SELECT choice,note,fix FROM pick_answers WHERE item_id=? AND reviewer_id=?")
    .bind(row.id,s.reviewer).first<{choice:string;note:string;fix:string|null}>();
  return {...item,...round!,...(saved && isChoice(saved.choice,row.kind)?{answer:{choice:saved.choice,note:saved.note,
    ...(saved.fix!==null?{fix:saved.fix}:{})}}:{})};
}

/** The next line of this reviewer's batch, claiming a new random batch when it is empty. Renews the lease. */
async function next(ctx:Ctx,s:Scope) {
  const now=ctx.now;
  const first=()=>ctx.env.DB.prepare(`${select} WHERE ${batch} ORDER BY i.round,i.slice,i.ord LIMIT 1`).bind(...args(s,now)).first<Row>();
  let row=await first();
  if (!row) { await claim(ctx,s); row=await first(); }
  if (!row) return json({item:null});
  await ctx.env.DB.prepare("UPDATE pick_leases SET expires_at=? WHERE reviewer_id=? AND expires_at>?")
    .bind(now+PICK_LEASE_MS,s.reviewer,now).run();
  return json({item:await view(ctx,s,row)});
}

/** A line this reviewer may see: in their batch, or (owner, for Back) one he answered. */
async function visible(ctx:Ctx,s:Scope,itemId:string) {
  if (!PICK_ITEM.test(itemId)) throw missing();
  const own=s.owner?" OR EXISTS (SELECT 1 FROM pick_answers m WHERE m.item_id=i.id AND m.reviewer_id=?1)":"";
  const row=await ctx.env.DB.prepare(`${select} WHERE i.id=?4 AND ${inScope} AND ((NOT ${decided} AND ${mine})${own})`)
    .bind(...args(s,ctx.now),itemId).first<Row>();
  if (!row) throw missing();
  return row;
}

async function crop(ctx:Ctx,row:Row) {
  const obj=await ctx.env.TRAIN_CAPTURE_MEDIA!.get(pickObject(row.tar_sha256),{range:{offset:row.crop_offset,length:row.crop_size}});
  if (!obj) throw missing();
  const bytes=new Uint8Array(await obj.arrayBuffer());
  if (bytes.length!==row.crop_size || hex(await crypto.subtle.digest("SHA-256",bytes))!==row.crop_sha256) throw missing();
  return new Response(bytes,{headers:{"content-type":"image/png","cache-control":"private, no-store",
    "x-content-type-options":"nosniff","cross-origin-resource-policy":"same-origin","referrer-policy":"no-referrer"}});
}

/**
 * One answer decides a line. The reviewer must hold its lease (an expired one counts until someone else claims the
 * line); the owner may also change his own earlier answer. A line someone else decided or took over returns 409.
 * Choices follow the round's kind. "wrong" on a confirm-mark line may carry a fix (the whole corrected line); "submit" on a
 * type-the-line line must carry the typed line, cleaned (NFC, no direction marks, one line). Nothing else carries one.
 */
async function answer(ctx:Ctx,s:Scope,itemId:string) {
  if (!PICK_ITEM.test(itemId)) throw missing();
  const {choice,note="",fix=null}=await readJson(ctx.request,24*1024);
  const meta=await ctx.env.DB.prepare("SELECT r.kind AS kind,i.candidates AS candidates FROM pick_items i JOIN pick_rounds r ON r.round=i.round WHERE i.id=?")
    .bind(itemId).first<{kind:PickKind;candidates:string|null}>();
  if (!meta) throw missing();
  const kind=meta.kind;
  // A candidate answer must name one of this item's candidates.
  if (kind==="choose" && typeof choice==="string" && /^o[1-4]$/.test(choice) && Number(choice[1])>(meta.candidates?(JSON.parse(meta.candidates) as string[]).length:0))
    throw new HttpError(400,"invalid_answer");
  const fixed=typeof fix==="string" ? (choice==="submit" ? cleanTyped(fix) : fix.trim()) : fix;
  const carries=choice==="wrong" || choice==="submit";
  if (!isChoice(choice,kind) || typeof note!=="string" || [...note].length>PICK_NOTE_MAX ||
      !(fixed===null || fixed==="" || (carries && typeof fixed==="string" && [...fixed].length<=PICK_FIX_MAX)) ||
      (choice==="submit" && !fixed)) throw new HttpError(400,"invalid_answer");
  const at=new Date(ctx.now).toISOString();
  const may=`${inScope} AND i.id=?4 AND ((${mine} AND NOT ${decided})`+
    (s.owner?" OR EXISTS (SELECT 1 FROM pick_answers m WHERE m.item_id=i.id AND m.reviewer_id=?1))":")");
  const [saved]=await ctx.env.DB.batch([
    ctx.env.DB.prepare(`INSERT INTO pick_answers(item_id,reviewer_id,choice,note,answered_at,owner,consent_version,licence,fix)
      SELECT i.id,?1,?5,?6,?7,?8,?9,?10,?11 FROM pick_items i WHERE ${may}
      ON CONFLICT(item_id,reviewer_id) DO UPDATE SET choice=excluded.choice,note=excluded.note,answered_at=excluded.answered_at,
        fix=excluded.fix`)
      .bind(...args(s,ctx.now),itemId,choice,note.trim(),at,s.owner?1:0,s.owner?null:OPEN_CONSENT_VERSION,s.owner?null:"CC0-1.0",
        fixed||null),
    ctx.env.DB.prepare("DELETE FROM pick_leases WHERE item_id=? AND reviewer_id=?").bind(itemId,s.reviewer)]);
  if (!saved!.meta.changes) throw new HttpError(409,"taken");
  return json({ok:true});
}

export async function pickNext(ctx:Ctx,round:string) { return next(ctx,await owner(ctx,round,false)); }
export async function pickItem(ctx:Ctx,round:string,itemId:string) {
  const s=await owner(ctx,round,false);
  return json({item:await view(ctx,s,await visible(ctx,s,itemId))});
}
export async function pickCrop(ctx:Ctx,round:string,itemId:string) {
  const s=await owner(ctx,round,false);
  return crop(ctx,await visible(ctx,s,itemId));
}
export async function pickAnswer(ctx:Ctx,round:string,itemId:string) { return answer(ctx,await owner(ctx,round,true),itemId); }

export async function pickPublicNext(ctx:Ctx) { return next(ctx,await volunteer(ctx,false,askedKind(ctx))); }
export async function pickPublicCrop(ctx:Ctx,itemId:string) {
  const s=await volunteer(ctx,false);
  return crop(ctx,await visible(ctx,s,itemId));
}
export async function pickPublicAnswer(ctx:Ctx,itemId:string) { return answer(ctx,await volunteer(ctx,true),itemId); }
