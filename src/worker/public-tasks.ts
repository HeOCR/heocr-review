import { lineCounts, reviewOwner } from "./complete-lines";
import { pickCounts } from "./pick-one";
import { OPEN_CONSENT_VERSION } from "../shared/open-contribution";
import { isLetterAnswer } from "../shared/hw-letter";
import { PLENARY_PREFIX, TASK_WINDOW, taskKind, taskObject, type MediaSlice, type TrialLine, type TaskCard, type TaskKind } from "../shared/public-tasks";
import { normalize } from "../shared/ref-correct";
import { readSession } from "./auth/session";
import { requireReviewer, type Ctx } from "./api";
import { hex, hmacSha256, requireSecret } from "./crypto";
import { assertSameOrigin, HttpError, json, readJson } from "./http";
import { hasOpenConsent, openContributionEnabled } from "./open-contribution";
import { enforce, LIMITS } from "./ratelimit";

const missing = () => new HttpError(404,"not_found");
function enabled(ctx: Ctx) {
  if (!openContributionEnabled(ctx.env,ctx.url) || !ctx.env.TRAIN_CAPTURE_MEDIA) throw missing();
}

async function volunteer(ctx: Ctx, write: boolean) {
  enabled(ctx);
  if (write) assertSameOrigin(ctx.request);
  const {id} = await requireReviewer(ctx);
  enforce(write ? LIMITS.writeMinute : LIMITS.readMinute,id,ctx.now);
  if (!await hasOpenConsent(ctx.env.DB,id) ||
      await ctx.env.DB.prepare("SELECT 1 FROM hw_rater_drops WHERE rater_id=?").bind(id).first()) throw missing();
  return id;
}

// Keep single-line corrections separate from page editing and other correction rounds.
const plenary = `(kind='correct' AND round_id GLOB '${PLENARY_PREFIX}*' AND rating_manifest_sha256 IS NULL)`;

// These fixed view names are selected server-side. Both enforce admission and withdrawal.
async function dueFor(ctx:Ctx,actor:string|null) {
  return await reviewOwner(ctx,actor) ? "admitted_task_due" : "public_task_due";
}

/**
 * One label per item comes first (owner, 2026-12-25): an item that has a label is offered again only once every item of
 * its task has one. A task is a kind, with the single-line corrections apart. A skip is not a label. A vote on an item
 * drawn before someone else labelled it is still kept.
 */
const unlabelled = (due:string,scope:string) => `EXISTS (SELECT 1 FROM ${due} WHERE gold IS NULL AND votes=0 AND ${scope})`;

/** Signed-out discovery contains counts only. Reserves flow into the first 200 as votes settle items. */
export async function catalogue(ctx: Ctx) {
  enabled(ctx);
  const actor=await readSession(ctx.env,ctx.request,ctx.now);
  const due=await dueFor(ctx,actor);
  // Counts use the same eligibility as next(), including this person's prior skips.
  const {results:rows}=await ctx.env.DB.prepare(`SELECT kind,
    CASE WHEN ${plenary} THEN 'plenary' WHEN rating_manifest_sha256 IS NOT NULL THEN round_id END AS id,
    SUM(votes=0) AS unlabelled,SUM(votes=0 AND NOT mine) AS fresh,SUM(NOT mine) AS n
    FROM (SELECT *,EXISTS (SELECT 1 FROM public_task_votes v WHERE v.item=i.id AND v.rater_id=?1) AS mine FROM ${due} i WHERE gold IS NULL)
    GROUP BY kind,2 ORDER BY 2 DESC`).bind(actor).all<{kind:TaskKind;id:string|null;unlabelled:number;fresh:number;n:number}>();
  // While a task still has an unlabelled item, only its unlabelled items are open.
  const task=(row:{kind:TaskKind;id:string|null})=>row.kind+(row.id==="plenary"?"/plenary":"");
  const first=new Set(rows.filter(row=>row.unlabelled).map(task));
  const results=rows.map(row=>({kind:row.kind,id:row.id,n:first.has(task(row))?row.fresh:row.n})).filter(row=>row.n);
  const totals=new Map<TaskKind,number>();
  let plenaryLines=0;
  for (const row of results) {
    if (row.kind==="correct" && row.id==="plenary") plenaryLines=row.n;
    else totals.set(row.kind,(totals.get(row.kind)??0)+row.n);
  }
  const linked=results.filter(row=>row.id!==null && row.kind!=="correct");
  const native=await ctx.env.DB.prepare(`SELECT COALESCE(SUM(s.trials-(SELECT COUNT(*) FROM hw_rating_answers a
      WHERE a.session_id=s.id AND a.rater_id=?1 AND a.answered_at IS NOT NULL)),0) AS n
    FROM hw_rating_sessions s WHERE s.status='open' AND s.review_split='train'
    AND s.public=1 AND s.public_admission_sha256 IS NOT NULL AND s.mode<>'paint'
    AND NOT EXISTS (SELECT 1 FROM retired_synthetic x WHERE x.round_id=s.id)
    AND NOT EXISTS (SELECT 1 FROM public_task_rounds r WHERE r.id=s.id
      AND r.rating_manifest_sha256=s.manifest_sha256)`).bind(actor).first<number>("n");
  return json({...await lineCounts(ctx,actor),...await pickCounts(ctx,actor),...(plenaryLines?{plenaryLines}:{}),...(linked.length?{rounds:linked}:{}),...(native?{ratings:true,ratingItems:native}:{}),
    tasks:[...totals].map(([kind,n])=>({kind,queued:Math.min(n,TASK_WINDOW),reserve:Math.max(0,n-TASK_WINDOW)}))});
}

type Item = {synthetic:number;attribution:string|null;id:string;kind:TaskKind;bundle_sha256:string;media:string;prompt:string|null;variant:string|null};
async function image(ctx: Ctx, pin: string, slice: MediaSlice) {
  const {offset,length,sha256} = slice;
  if (!/^[0-9a-f]{64}$/.test(pin) || !Number.isSafeInteger(offset) || offset<0 ||
      !Number.isSafeInteger(length) || length<1 || length>2*1024*1024) throw missing();
  const obj = await ctx.env.TRAIN_CAPTURE_MEDIA!.get(taskObject(pin), {range:{offset,length}});
  if (!obj) throw missing();
  const bytes = new Uint8Array(await obj.arrayBuffer());
  if (bytes.length!==length || hex(await crypto.subtle.digest("SHA-256",bytes))!==sha256) throw missing();
  let binary = "";
  for (let i=0;i<length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
  return "data:image/png;base64,"+btoa(binary);
}

/** A fixed set, never a request for a particular item. Read the original public
 * bundle only while its exact admission is live. One response works offline. */
export async function trial(ctx: Ctx) {
  enabled(ctx);
  if (ctx.url.search) throw missing();
  const {results} = await ctx.env.DB.prepare(`SELECT i.prompt,i.media,r.bundle_sha256,
      t.image_sha256,t.alternative,t.answer_index
    FROM retired_trial_checks t JOIN public_task_items i ON t.item=i.id
    JOIN public_task_rounds r ON r.id=i.round_id
    WHERE r.id='print-excerpts-train-01' AND r.public=1 AND r.split='train'
      AND r.manifest_sha256='500fa348a9b2bec5d2bda77bcc70480cf35dacfbf5785381077ea1e141b65702'
      AND r.admission_sha256='e501299e7b9f4d95be82eb727ad339e78ab4e36d74adfb8cd5ee526075ea1b68'
      AND r.rating_manifest_sha256 IS NULL AND i.kind='verify' AND i.gold='yes'
      AND i.origin='train_pd' AND i.synthetic=0 AND i.prompt IS NOT NULL
    ORDER BY t.ordinal`).all<{prompt:string;media:string;bundle_sha256:string;
      image_sha256:string;alternative:string;answer_index:0|1}>();
  if (results.length!==5) throw missing();
  const lines = await Promise.all(results.map(async (row):Promise<TrialLine> => {
    const media: MediaSlice[] = JSON.parse(row.media);
    if (media.length!==1 || media[0]?.sha256!==row.image_sha256) throw missing();
    const readings: [string,string] = [row.prompt,row.alternative];
    if (row.answer_index===1) readings.reverse();
    return {image:await image(ctx,row.bundle_sha256,media[0]),readings,correct:row.answer_index};
  }));
  return json({lines});
}

/** Count public lines with at least one valid answer, once per line, across
 * volunteers. Start from answers, not the much larger pool waiting for one. */
export async function progress(ctx: Ctx) {
  enabled(ctx);
  const {id}=await requireReviewer(ctx);
  enforce(LIMITS.readMinute,id,ctx.now);
  const lines=await ctx.env.DB.prepare(`SELECT
    (SELECT count(DISTINCT i.line_id) FROM pick_valid_answers a
      JOIN pick_items i ON i.id=a.item_id JOIN pick_slices s ON s.round=i.round AND s.slice=i.slice
      JOIN pick_rounds r ON r.round=i.round
      WHERE r.public=1 AND a.choice NOT IN ('unsure','unreadable','not_one_line')
        AND i.active=1 AND s.active=1 AND i.source_url IS NOT NULL AND i.gold IS NULL)
    + (SELECT count(DISTINCT i.id) FROM public_task_votes v
      JOIN public_task_items i ON i.id=v.item JOIN public_task_rounds r ON r.id=i.round_id
      WHERE r.public=1 AND r.split='train' AND r.admission_sha256 IS NOT NULL AND r.rating_manifest_sha256 IS NULL
        AND i.gold IS NULL AND i.kind IN ('verify','correct','transcribe','niqqud') AND v.answer IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=v.rater_id)) AS lines`).first<number>("lines");
  return json({lines:lines??0});
}

async function seal(ctx: Ctx, id: string, message: string) {
  return hex(await hmacSha256(requireSecret(ctx.env.SESSION_SECRET,"SESSION_SECRET"),"public-task/"+id+"/"+message));
}
const reverse = (ticket: string) => parseInt(ticket[0]!,16)%2===1;

export async function next(ctx: Ctx, kind: string) {
  const id = await volunteer(ctx,false);
  if (!taskKind(kind)) throw missing();
  const due=await dueFor(ctx,id);
  const db = ctx.env.DB;
  const n = await db.prepare("SELECT COUNT(*) AS n FROM public_task_votes WHERE rater_id=?").bind(id).first<number>("n") ?? 0;
  const seed = await seal(ctx,id,"draw/"+n);
  // One concealed verification control in each ten draws, including for subjective rating tasks.
  const control = parseInt((await seal(ctx,id,"control/"+Math.floor(n/10))).slice(0,8),16)%10 === n%10;
  const round=ctx.url.searchParams.get("round");
  const scope = kind==="correct" && round==="plenary" ? plenary :
    round===null ? `NOT ${plenary}` : "(round_id=?4 AND rating_manifest_sha256 IS NOT NULL)";
  const lane = kind==="correct" && round==="plenary" ? plenary : `NOT ${plenary}`;
  const args = round===null || (kind==="correct" && round==="plenary") ? [kind] : [kind,round];
  // Each person starts at their own place in the whole task, so two people at work rarely draw the same item.
  // Known-answer checks follow the same rule among themselves: a used one returns only after all of them were used.
  const pick = (gold: boolean, syntheticOnly = false) => { const checks="gold IS NOT NULL"+(syntheticOnly?" AND synthetic=1":""); return db.prepare(`SELECT synthetic,id,kind,media,bundle_sha256,prompt,variant,attribution
    FROM ${due} i WHERE ${gold ? checks : `gold IS NULL AND kind=?3 AND ${scope}`}
      AND (votes=0 OR NOT ${gold ? `EXISTS (SELECT 1 FROM ${due} WHERE ${checks} AND votes=0)` : unlabelled(due,`kind=?3 AND ${lane}`)})
      AND NOT EXISTS (SELECT 1 FROM public_task_votes v WHERE v.item=i.id AND v.rater_id=?1)
    ORDER BY votes,id<?2,id LIMIT 1`).bind(id,seed,...(gold?[]:args)).first<Item>(); };
  const regular = await pick(false);
  if (!regular) return json({task:null});
  const item = control ? (await pick(true,regular.synthetic===1) ?? regular) : regular;
  const ticket = await seal(ctx,id,"vote/"+item.id);
  const slices: MediaSlice[] = JSON.parse(item.media);
  if (item.kind==="pair" && reverse(ticket)) slices.reverse();
  const images = await Promise.all(slices.map(slice => image(ctx,item.bundle_sha256,slice)));
  const task:TaskCard = {id:item.id,ticket,kind:item.kind,images,prompt:item.prompt,variant:item.variant,...(item.attribution?{attribution:item.attribution}:{})};
  return json({task});
}

function validAnswer(kind: TaskKind, raw: unknown, ticket: string): string|null {
  if (raw===null) return null;
  if (typeof raw==="string") {
    if (kind==="verify" && ["yes","no"].includes(raw)) return raw;
    if ((kind==="handwriting" || kind==="glyph") && /^[1-5]$/.test(raw)) return raw;
    if (kind==="pair" && ["a","b","tie"].includes(raw)) {
      return raw==="tie" || !reverse(ticket) ? raw : raw==="a" ? "b" : "a";
    }
    if (["niqqud","transcribe","correct"].includes(kind)) {
      // Phones type curly quotes by themselves; the reference texts use the straight ones.
      const text = normalize(raw).replace(/[“”„‟]/gu,'"').replace(/[‘’‚‛]/gu,"'");
      if (text.length<=300 && /[א-ת]/u.test(text) && /^[\u0591-\u05f4 .,;:!?()"'…–—-]+$/u.test(text)) return text;
    }
  }
  throw new HttpError(400,"invalid_answer");
}

export async function answer(ctx: Ctx, item: string) {
  const id = await volunteer(ctx,true);
  const {ticket,answer} = await readJson(ctx.request);
  if (ticket!==await seal(ctx,id,"vote/"+item)) throw missing();
  const due=await dueFor(ctx,id);
  const db=ctx.env.DB;
  const kind = await db.prepare(`SELECT kind FROM ${due} WHERE id=?`).bind(item).first<TaskKind>("kind");
  if (!kind) throw new HttpError(409,"already_done");
  let choice: string | null;
  let realism: number | null = null, letter: string | null = null;
  if (kind==="letter" && answer!==null) {
    if (!answer || typeof answer!=="object" || Array.isArray(answer) || Object.keys(answer).length!==2 ||
        !("letter" in answer) || !isLetterAnswer(answer.letter) || !("value" in answer) ||
        typeof answer.value!=="number" || !Number.isInteger(answer.value) || answer.value<1 || answer.value>5) {
      throw new HttpError(400,"invalid_answer");
    }
    choice=answer.letter.identification;
    realism=answer.value;
    letter=JSON.stringify(answer.letter);
  } else choice=validAnswer(kind,answer,ticket);
  // The same atomic statement checks for a concurrent tie-break, withdrawal and replay.
  const result = await db.prepare(`INSERT OR IGNORE INTO public_task_votes(item,rater_id,answer,answered_at,realism,letter_json,consent_version)
    SELECT id,?1,?2,?3,?7,?8,?9 FROM ${due} WHERE id=?4
      AND NOT EXISTS(SELECT 1 FROM hw_rater_drops WHERE rater_id=?1)
      AND (SELECT COUNT(*) FROM public_task_votes WHERE rater_id=?1 AND answered_at>=?5)<?6`)
    .bind(id,choice,ctx.now,item,ctx.now-86400000,LIMITS.writeDay.max,realism,letter,OPEN_CONSENT_VERSION).run();
  if (!result.meta.changes) {
    // Nothing was stored. At the daily limit the person must know it; any other reason just means the next task.
    const today = await db.prepare("SELECT COUNT(*) AS n FROM public_task_votes WHERE rater_id=? AND answered_at>=?")
      .bind(id,ctx.now-86400000).first<number>("n") ?? 0;
    if (today>=LIMITS.writeDay.max) throw new HttpError(429,"daily_limit");
    throw new HttpError(409,"already_done");
  }
  return json({ok:true});
}

/** Fresh content still needs admission. Warn before fewer than four streams can fill their windows. */
export async function checkReserve(env: Ctx["env"]) {
  if (env.OPEN_CONTRIBUTION_ENABLED!=="1" || env.RATERS_HW_ONLY!=="1") return;
  const {results}=await env.DB.prepare("SELECT kind,COUNT(*) AS n FROM public_task_due WHERE gold IS NULL GROUP BY kind")
    .all<{kind:TaskKind;n:number}>();
  if (results.filter(r=>r.n>=TASK_WINDOW+50).length<4) {
    console.warn("public task reserve low",JSON.stringify(results));
  }
}
