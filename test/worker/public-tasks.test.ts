import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";
import { HW_EXPORT_SQL } from "../../src/tasks/hw_rating/schema";
import { taskObject, type TaskCard } from "../../src/shared/public-tasks";
import { hash } from "../../src/worker/contributor/config";
import { handle } from "../../src/worker/index";
import { LIMITS } from "../../src/worker/ratelimit";
import { Client } from "./helpers";

const path="/api/public-tasks", origin="http://localhost";
const exec={waitUntil(){}} as unknown as ExecutionContext;
const request = (client:Client,route:string,body?:object,admin="") => handle(new Request(origin+route,{
  method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,
  headers:{origin,cookie:client.cookie,"content-type":"application/json"}}),
  {...env,OPEN_CONTRIBUTION_ENABLED:"1",RATERS_HW_ONLY:"1",ADMIN_REVIEWER_IDS:admin,RESTRICTED_REFERENCE_REVIEWER_ID:admin},exec);
const opt={version:OPEN_CONSENT_VERSION,language:"he",copySha256:openConsentHash("he"),accept:true};
const id="a".repeat(64), key="b".repeat(64);
const open=()=>env.DB.prepare("UPDATE public_task_rounds SET public=1 WHERE id='invented'").run();
async function seed() {
  const media=JSON.stringify([{offset:2,length:3,sha256:await hash("ink")}]);
  await env.TRAIN_CAPTURE_MEDIA!.put(taskObject(key),"--ink--");
  await env.DB.prepare("DELETE FROM public_task_votes").run();
  if (await env.DB.prepare("SELECT 1 FROM public_task_rounds").first()) {
    await env.DB.prepare("UPDATE public_task_rounds SET public=0").run();
    return;
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total) VALUES ('invented',?,?,2)").bind(id,key),
    env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,prompt,origin) VALUES (?,'invented','verify',?,'עץ','synthetic')").bind(id,media),
    env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,prompt,gold) VALUES (?,'invented','verify',?,'גן','yes')").bind(key,media),
  ]);
  await env.DB.prepare("UPDATE public_task_rounds SET public=0,admission_sha256=?").bind(key).run();
}
async function person(name:string) {
  const c=new Client(), who=await c.signIn(name);
  expect((await request(c,"/api/me/open-consent",opt)).status).toBe(200);
  return {c,who};
}
const vote=(c:Client,t:TaskCard,answer:string|null)=>request(c,path+"/"+t.id+"/answer",{ticket:t.ticket,answer});
async function draw(c:Client) {
  const r=await request(c,path+"/verify/next");
  expect(r.status).toBe(200);
  const {task}=await r.json<{task:TaskCard|null}>();
  if (task) expect(task).not.toHaveProperty("gold");
  return task;
}
async function ordinary(c:Client) {
  let t=await draw(c);
  if (t?.id===key) {
    expect((await vote(c,t,"yes")).status).toBe(200);
    t=await draw(c);
  }
  expect(t?.id).toBe(id);
  return t!;
}
it("lists only admitted totals, requires consent even for admins, and checks image ranges",async()=>{
  await seed();
  const c=new Client();
  expect(await (await request(c,path)).json()).toEqual({tasks:[]});
  await open();
  expect(await (await request(c,path)).json()).toEqual({tasks:[{kind:"verify",queued:1,reserve:0}]});
  expect((await request(c,path+"/verify/next")).status).toBe(401);
  const who=await c.signIn("task-owner");
  expect((await request(c,path+"/verify/next",undefined,who)).status).toBe(404);
  expect((await request(c,"/api/me/open-consent",opt,who)).status).toBe(200);
  const card=await ordinary(c);
  expect(card.images).toEqual(["data:image/png;base64,aW5r"]);
  await env.TRAIN_CAPTURE_MEDIA!.put(taskObject(key),"--bad--");
  expect((await request(c,path+"/verify/next")).status).toBe(404);
  await expect(env.DB.prepare("DELETE FROM public_task_items WHERE id=?").bind(id).run()).rejects.toThrow();
  await env.DB.prepare("UPDATE public_task_rounds SET public=0").run();
  expect((await vote(c,card,"yes")).status).toBe(409);
});
it("requires another volunteer, stops at agreement and reopens after a rater is dropped",async()=>{
  await seed();await open();
  const a=await person("a"),b=await person("b"),c=await person("c");
  const first=await ordinary(a.c),second=await ordinary(b.c),third=await ordinary(c.c);
  expect((await vote(b.c,first,"yes")).status).toBe(404);
  expect((await vote(a.c,first,"invalid")).status).toBe(400);
  expect((await vote(a.c,first,"yes")).status).toBe(200);
  expect((await vote(a.c,first,"no")).status).toBe(409);
  expect(await draw(a.c)).toBeNull();
  expect(await (await request(a.c,path)).json()).toEqual({tasks:[]});
  expect(await (await request(b.c,path)).json()).toEqual({tasks:[{kind:"verify",queued:1,reserve:0}]});
  expect((await vote(b.c,second,"yes")).status).toBe(200);
  expect((await vote(c.c,third,"no")).status).toBe(409);
  expect(await draw(c.c)).toBeNull();
  await env.DB.prepare("INSERT INTO hw_rater_drops VALUES (?,1)").bind(b.who).run();
  expect((await vote(c.c,third,"no")).status).toBe(200);
  const d=await person("d");
  expect((await vote(d.c,await ordinary(d.c),"no")).status).toBe(200);
  expect(await env.DB.prepare("SELECT votes,consensus FROM public_task_results WHERE item=?").bind(id).first())
    .toEqual({votes:3,consensus:"no"});
  expect((await request(b.c,path+"/verify/next")).status).toBe(404);
});
it("does not count skips, and leaves a three-way disagreement unresolved",async()=>{
  await seed();await open();
  const a=await person("skip");
  expect((await vote(a.c,await ordinary(a.c),null)).status).toBe(200);
  expect(await draw(a.c)).toBeNull();
  for (const [who,text] of [["one","א"],["two","ב"],["three","ג"]] as const) {
    await env.DB.prepare("INSERT INTO public_task_votes(item,rater_id,answer,answered_at) VALUES (?,?,?,1)").bind(id,who,text).run();
  }
  expect(await env.DB.prepare("SELECT consensus,votes FROM public_task_results WHERE item=?").bind(id).first())
    .toEqual({votes:3,consensus:null});
  expect(await (await request(a.c,path)).json()).toEqual({tasks:[]});
});

it("publishes only the screened positions of an owner round, credits the item, and tags eligible TRAIN answers",async()=>{
  const digest=await hash("ink"), source="c".repeat(64), taskId="d".repeat(64);
  const media=JSON.stringify([{offset:2,length:3,sha256:digest}]);
  await env.TRAIN_CAPTURE_MEDIA!.put(taskObject(key),"--ink--");
  const r=await person("owner-demo");
  await env.DB.batch([
    env.DB.prepare("UPDATE public_task_rounds SET public=0"),
    env.DB.prepare("INSERT INTO review_owner_accounts VALUES (?)").bind(r.who),
    env.DB.prepare("INSERT INTO hw_rating_sessions(id,title,manifest_sha256,status,trials,imported_at,review_split) VALUES ('hw-r15-demo','demo',?,'open',2,'today','train')").bind(source),
    env.DB.prepare("INSERT INTO hw_rating_items(session_id,item_id,unit,r2_key,content_type,sha256) VALUES ('hw-r15-demo','ok','line','unused','image/png',?)").bind(digest),
    env.DB.prepare("INSERT INTO hw_rating_trials(session_id,position,trial_id,kind,unit,item_a) VALUES ('hw-r15-demo',1,'one','score','line','ok'),('hw-r15-demo',2,'two','score','line','excluded')"),
    env.DB.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total,split,rating_manifest_sha256) VALUES ('hw-r15-demo',?,?,1,'train',?)").bind(taskId,key,source),
    env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,positions,attribution,origin) VALUES (?,'hw-r15-demo','handwriting',?,'[1]','sample credit','cc_by')").bind(taskId,media),
  ]);
  expect((await (await request(r.c,path)).json())).toEqual({tasks:[]});
  await env.DB.prepare("UPDATE public_task_rounds SET admission_sha256=? WHERE id='hw-r15-demo'").bind(key).run();
  expect(await (await request(r.c,path)).json()).toMatchObject({rounds:[{id:"hw-r15-demo",n:1,kind:"handwriting"}]});
  const url=path+"/handwriting/next?round=";
  expect(await (await request(r.c,url+"no-such-round")).json()).toEqual({task:null});
  const {task}=await (await request(r.c,url+"hw-r15-demo")).json<{task:TaskCard}>();
  expect(task.attribution).toBe("sample credit");
  expect((await vote(r.c,task,"4")).status).toBe(200);
  expect(await env.DB.prepare("SELECT positions,owner_answer,allowed_use FROM public_task_export WHERE item=?").bind(taskId).first())
    .toEqual({positions:"[1]",owner_answer:1,allowed_use:"train"});
  await env.DB.prepare("UPDATE hw_rating_sessions SET status='closed' WHERE id='hw-r15-demo'").run();
  expect(await (await request(r.c,path)).json()).toEqual({tasks:[]});
});

it("requires a fresh receipt on the first new answer and never upgrades an old answer",async()=>{
  await seed();await open();
  const {c,who}=await person("repeat");
  const card=await ordinary(c);
  const old="2026-12-14-v1";
  const hash="e8e7f74ef49af229d270a2661304a8e9da3ca034f4bb14773077ebc7faaa5731";
  await env.DB.batch([
    env.DB.prepare("UPDATE open_contribution_consents SET version=?,copy_sha256=? WHERE reviewer_id=?").bind(old,hash,who),
    env.DB.prepare("INSERT INTO public_task_votes(item,rater_id,answer,answered_at) VALUES (?,'rv_99999999','no',1)").bind(id),
    env.DB.prepare("INSERT INTO review_owner_accounts VALUES (?)").bind(who),
  ]);
  expect((await vote(c,card,"yes")).status).toBe(404);
  expect((await request(c,"/api/me/open-consent",{...opt,version:old,copySha256:hash})).status).toBe(409);
  expect(await env.DB.prepare("SELECT 1 FROM public_task_votes WHERE item=? AND rater_id=?").bind(id,who).first()).toBeNull();
  expect((await request(c,"/api/me/open-consent",opt)).status).toBe(200);
  expect((await vote(c,card,"yes")).status).toBe(200);
  expect(await env.DB.prepare("SELECT consent_version FROM public_task_votes WHERE item=? AND rater_id='rv_99999999'").bind(id).first("consent_version")).toBe("pending-consent");
  const result=await env.DB.prepare("SELECT consent_version,licence,owner_dedication FROM public_task_export WHERE item=?").bind(id).all();
  expect(result.results).toEqual([{consent_version:OPEN_CONSENT_VERSION,licence:"CC0-1.0",owner_dedication:"owner-cc0-2026-12-15"}]);
  await env.DB.prepare("UPDATE public_task_rounds SET public=0").run();
  expect(await env.DB.prepare("SELECT 1 FROM public_task_export WHERE item=?").bind(id).first()).toBeNull();
});

it("streams only admitted blind letters and bases consensus on identification, keeping scores and flags",async()=>{
  const round="letters-fresh", sha=await hash("ink"), pin="e".repeat(64), item="f".repeat(64);
  const media=JSON.stringify([{offset:0,length:3,sha256:sha}]);
  await env.TRAIN_CAPTURE_MEDIA!.put(taskObject(pin),"ink");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO hw_rating_sessions(id,title,manifest_sha256,status,trials,imported_at,public) VALUES (?,'fixture',?,'open',1,'today',0)").bind(round,pin),
    env.DB.prepare(`INSERT INTO hw_rating_items(session_id,item_id,unit,r2_key,content_type,sha256,meta_json)
      VALUES (?,'x','glyph',?,'image/png',?,?)`).bind(round,`public-contribution/rating/${round}/${sha}.png`,sha,
        JSON.stringify({synthetic:true,split:"train",target:"ל",source_id:"private-key"})),
    env.DB.prepare("INSERT INTO hw_rating_trials(session_id,position,trial_id,kind,unit,item_a,blind_letter) VALUES (?,1,'a','score','glyph','x',1)").bind(round),
    env.DB.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total,rating_manifest_sha256) VALUES (?,?,?,1,?)").bind(round,pin,pin,pin),
    env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,positions,synthetic,origin) VALUES (?,?,'glyph',?,'[1]',1,'synthetic')").bind(item,round,media),
    env.DB.prepare("UPDATE public_task_rounds SET admission_sha256=? WHERE id=?").bind(pin,round),
  ]);
  const a=await person("glyph-a"), b=await person("glyph-b");
  const get=(c:Client)=>request(c,path+"/letter/next?round="+round);
  expect(await (await get(a.c)).json()).toEqual({task:null});
  await env.DB.prepare("UPDATE hw_rating_sessions SET public=1,public_admission_sha256=? WHERE id=?").bind(pin,round).run();
  expect(await (await request(a.c,path)).json()).toMatchObject({tasks:[{kind:"letter",queued:1,reserve:0}]});
  const first=(await (await get(a.c)).json<{task:TaskCard}>()).task;
  expect(first.kind).toBe("letter");
  expect(JSON.stringify(first)).not.toMatch(/private-key|target|ל|synthetic/);
  const submit=(c:Client,t:TaskCard,answer:unknown)=>request(c,path+"/"+t.id+"/answer",{ticket:t.ticket,answer});
  expect((await submit(a.c,first,"4")).status).toBe(400);
  const letter={identification:"ע",flags:["extra_stroke"]};
  expect((await submit(a.c,first,{value:6,letter})).status).toBe(400);
  expect((await submit(a.c,first,{value:2,letter})).status).toBe(200);
  expect(await (await get(a.c)).json()).toEqual({task:null});
  const second=(await (await get(b.c)).json<{task:TaskCard}>()).task;
  expect((await submit(b.c,second,{value:5,letter:{...letter,flags:[]}})).status).toBe(200);
  expect(await env.DB.prepare("SELECT consent_version,kind,realism FROM public_task_export WHERE item=? AND rater_id=?")
    .bind(item,a.who).first()).toEqual({consent_version:OPEN_CONSENT_VERSION,kind:"letter",realism:2});
  const {results}=await env.DB.prepare(HW_EXPORT_SQL).bind(round).all();
  expect(results).toHaveLength(2);
  expect(results).toContainEqual(expect.objectContaining({rater_id:a.who,value:2,letter_json:JSON.stringify(letter),kind:"letter"}));
  expect(await env.DB.prepare("SELECT COUNT(*) n FROM public_task_due WHERE id=?").bind(item).first("n")).toBe(0);
});

it("keeps DEV out even with admission hashes, owner access and a public default",async()=>{
  await seed();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total,split) VALUES ('dev-only',?,?,1,'dev')").bind("f".repeat(64),key),
    env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,origin) VALUES (?,'dev-only','verify','[]','synthetic')").bind("e".repeat(64)),
    env.DB.prepare("UPDATE public_task_rounds SET admission_sha256=? WHERE id='dev-only'").bind(key),
    env.DB.prepare("INSERT INTO hw_rating_sessions(id,title,manifest_sha256,status,trials,imported_at,review_split) VALUES ('private-dev','demo',?,'open',1,'today','dev')").bind(id)
  ]);
  for(const [table,round] of [["public_task_rounds","dev-only"],["hw_rating_sessions","private-dev"]]) {
    expect(await env.DB.prepare("SELECT public FROM "+table+" WHERE id=?").bind(round).first("public")).toBe(0);
    await expect(env.DB.prepare("UPDATE "+table+" SET public=1 WHERE id=?").bind(round).run()).rejects.toThrow(/TRAIN/);
  }
  const {c,who}=await person("private-queue");
  expect(await (await request(c,path,undefined,who)).json()).toEqual({tasks:[]});
  expect(await draw(c)).toBeNull();
});

it("rotates letters and lines independently while retaining native owner sessions and exports",async()=>{
  const db=env.DB;
  // Worker tests in this file share the local database, including the blind-letter fixture.
  await db.prepare("UPDATE hw_rating_sessions SET status='closed' WHERE id IN (SELECT id FROM open_synthetic_ratings)").run();
  const create=async (n:number,synthetic=true,staged=false,letter=false)=>{
    const name="rotation-"+n, digest=await hash(name);
    await db.batch([
      db.prepare("INSERT INTO hw_rating_sessions(id,title,manifest_sha256,status,trials,imported_at,public) VALUES (?,'fixture',?,'staged',1,?,0)").bind(name,digest,"2026-12-0"+n),
      db.prepare(`INSERT INTO hw_rating_items(session_id,item_id,unit,r2_key,content_type,sha256,meta_json)
        VALUES (?,'x',?,?,'image/png',?,?)`).bind(name,letter?'glyph':'line',`public-contribution/rating/${name}/${digest}.png`,digest,JSON.stringify({synthetic})),
      db.prepare("INSERT INTO hw_rating_trials(session_id,position,trial_id,kind,unit,item_a,blind_letter) VALUES (?,1,'a','score',?,'x',?)").bind(name,letter?'glyph':'line',Number(letter)),
      db.prepare("UPDATE hw_rating_sessions SET public=1,public_admission_sha256=?,status=? WHERE id=?").bind(digest,staged?"staged":"open",name),
    ]);
  };
  const status=(n:number)=>db.prepare("SELECT status FROM hw_rating_sessions WHERE id=?").bind("rotation-"+n).first("status");
  await create(1);
  const {who}=await person("rotation-user");
  await db.prepare(`INSERT INTO hw_rating_answers(session_id,rater_id,position,revision,value,skipped,flagged,swapped,latency_ms,answered_at)
    VALUES ('rotation-1',?,1,1,4,0,0,0,400,1)`).bind(who).run();
  const retired=async()=> (await db.prepare("SELECT round_id FROM retired_synthetic WHERE round_id LIKE 'rotation-%' ORDER BY round_id").all()).results.map(r=>r.round_id);
  await create(2);await create(3,false);await create(4,true,true);
  await create(5,true,false,true);await create(6,true,false,true);
  expect(await retired()).toEqual([]);
  await db.prepare("UPDATE hw_rating_sessions SET status='open' WHERE id='rotation-4'").run();
  expect(await retired()).toEqual(["rotation-1"]);
  await create(7,true,false,true);
  expect(await retired()).toEqual(["rotation-1","rotation-5"]);
  for(const n of [1,2,3,4,5,6,7])expect(await status(n)).toBe("open");
  const catalogue=await (await request(new Client(),path)).json<{ratingItems:number}>();
  expect(catalogue.ratingItems).toBe(5);
  await db.prepare("UPDATE hw_rating_sessions SET status='open' WHERE id='rotation-1'").run();
  expect(await retired()).toEqual(["rotation-1","rotation-5"]);
  expect(await db.prepare("SELECT value FROM hw_rating_answers WHERE session_id='rotation-1'").first("value")).toBe(4);
  await db.prepare("UPDATE hw_rating_sessions SET status='closed' WHERE id LIKE 'rotation-%'").run();
});

it("isolates admitted plenary crops from ordinary corrections, including skips and withdrawal",async()=>{
  await seed();
  const line=await hash("plenary-line"), gold=await hash("plenary-control");
  const round="plenary-lines-pilot-01";
  const media=JSON.stringify([{offset:2,length:3,sha256:await hash("ink")}]);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total,public) VALUES (?,?,?,2,0)").bind(round,line,key),
    env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,prompt,variant,origin) VALUES (?,?,'correct',?,'עץ','עלה','train_pd')").bind(line,round,media),
    env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,prompt,gold,origin,synthetic) VALUES (?,?,'verify',?,'עלה','yes','synthetic',1)").bind(gold,round,media),
  ]);
  const visitor=new Client(), {c}=await person("plenary-volunteer");
  const route=path+"/correct/next?round=plenary";
  const catalogue=async(client:Client)=>(await request(client,path)).json();
  expect(await catalogue(visitor)).not.toHaveProperty("plenaryLines");
  expect(await (await request(c,route)).json()).toEqual({task:null});
  await env.DB.prepare("UPDATE public_task_rounds SET admission_sha256=?,public=1 WHERE id=?").bind(line,round).run();
  expect(await catalogue(visitor)).toMatchObject({tasks:[],plenaryLines:1});
  expect((await request(visitor,route)).status).toBe(401);
  expect(await (await request(c,path+"/correct/next")).json()).toEqual({task:null});
  const next=async()=>(await (await request(c,route)).json<{task:TaskCard}>()).task;
  let card=await next();
  if(card.kind==="verify") {
    expect((await vote(c,card,"yes")).status).toBe(200);
    card=await next();
  }
  expect(card.id).toBe(line);
  expect((await vote(c,card,null)).status).toBe(200);
  expect(await catalogue(c)).not.toHaveProperty("plenaryLines");
  expect(await catalogue(visitor)).toHaveProperty("plenaryLines",1);
  await env.DB.prepare("UPDATE public_task_rounds SET public=0 WHERE id=?").bind(round).run();
  expect(await catalogue(visitor)).not.toHaveProperty("plenaryLines");
});

it("retires only a repeated kind in a mixed bundle and enforces the same visibility at vote time",async()=>{
  await seed();
  const db=env.DB, viewer=await person("rotation-viewer"), owner=await person("rotation-owner");
  await db.prepare("INSERT INTO review_owner_accounts(reviewer_id) VALUES (?)").bind(owner.who).run();
  const media=JSON.stringify([{offset:2,length:3,sha256:await hash("ink")}]);
  async function publish(n:number) {
    const round="mixed-"+n, kinds=n===1?["handwriting","glyph","pair","transcribe"]:["handwriting"];
    await db.batch([
      db.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total,public) VALUES (?,?,?,?,0)")
        .bind(round,await hash(round),key,kinds.length+1),
      ...await Promise.all(kinds.map(async kind=>db.prepare(
        "INSERT INTO public_task_items(id,round_id,kind,media,synthetic,origin) VALUES (?,?,?,?,1,'synthetic')")
        .bind(await hash(round+kind),round,kind,media))),
      db.prepare("INSERT INTO public_task_items(id,round_id,kind,media,gold,synthetic,origin) VALUES (?,?,'verify',?,'yes',1,'synthetic')")
        .bind(await hash(round+"control"),round,media),
      db.prepare("UPDATE public_task_rounds SET public=1,admission_sha256=? WHERE id=?").bind(key,round)
    ]);
  }
  await publish(1);
  const first=await hash("mixed-1handwriting");
  const get=async (c:Client,admin="")=>{
    const response=await request(c,path+"/handwriting/next",undefined,admin);
    const {task}=await response.json<{task:TaskCard}>();
    if(task.kind!=="verify") return task;
    expect((await vote(c,task,"yes")).status).toBe(200);
    return (await (await request(c,path+"/handwriting/next",undefined,admin)).json<{task:TaskCard}>()).task;
  };
  const stale=await get(viewer.c), retained=await get(owner.c,owner.who);
  expect(stale.id).toBe(first);
  await publish(2);await publish(3);
  const counts=async (c:Client,admin="")=>{
    const {tasks}=await (await request(c,path,undefined,admin)).json<{tasks:{kind:string;queued:number}[]}>();
    return Object.fromEntries(tasks.map(t=>[t.kind,t.queued]));
  };
  expect(await counts(new Client())).toEqual({handwriting:2,glyph:1,pair:1,transcribe:1});
  expect((await counts(viewer.c,viewer.who)).handwriting).toBe(2);
  expect((await counts(owner.c,owner.who)).handwriting).toBe(3);
  expect((await vote(viewer.c,stale,"3")).status).toBe(409);
  expect((await request(owner.c,path+"/"+first+"/answer",{ticket:retained.ticket,answer:"4"},owner.who)).status).toBe(200);
  await db.prepare("UPDATE public_task_rounds SET public=0 WHERE id='mixed-3'").run();
  expect((await counts(new Client())).handwriting).toBe(1);
  expect(await db.prepare("SELECT COUNT(*) n FROM synthetic_publications WHERE round_id LIKE 'mixed-%' AND kind='verify'").first("n")).toBe(0);
});

it("offers a labelled item again only once every item of its task has a label",async()=>{
  await seed();
  const digest=await hash("ink"), media=JSON.stringify([{offset:2,length:3,sha256:digest}]);
  const ids=["1","2","3","4"].map(n=>n.repeat(64)), checks=["5","6"].map(n=>n.repeat(64));
  await env.DB.batch([
    env.DB.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total) VALUES ('first-pass',?,?,6)").bind("9".repeat(64),key),
    ...ids.map(i=>env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,prompt,origin) VALUES (?,'first-pass','transcribe',?,'x','pd')").bind(i,media)),
    ...checks.map(i=>env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,prompt,gold,origin) VALUES (?,'first-pass','verify',?,'x','yes','pd')").bind(i,media)),
  ]);
  await env.DB.prepare("UPDATE public_task_rounds SET admission_sha256=?,public=1 WHERE id='first-pass'").bind(key).run();
  const next=async(c:Client)=>(await (await request(c,path+"/transcribe/next")).json<{task:TaskCard|null}>()).task;
  const left=async(c:Client)=>(await (await request(c,path)).json<{tasks:{kind:string;queued:number}[]}>()).tasks.find(t=>t.kind==="transcribe")?.queued??0;
  /** One answer to a real item; the checks met on the way are answered and returned. */
  const step=async(c:Client,answer:string|null)=>{
    const met:string[]=[];
    for (;;) {
      const t=await next(c);
      if (!t) return {id:null,met};
      expect((await vote(c,t,checks.includes(t.id)?"yes":answer)).status).toBe(200);
      if (!checks.includes(t.id)) return {id:t.id,met};
      met.push(t.id);
    }
  };
  const a=await person("first-a"),b=await person("first-b"),c=await person("first-c");
  const one=(await step(a.c,"אבג")).id, two=(await step(a.c,"אבג")).id;
  expect(new Set([one,two]).size).toBe(2);
  // b skips one of the two unlabelled items: a skip is no label, and the two labelled items stay out for everyone.
  const skipped=(await step(b.c,null)).id;
  expect([one,two]).not.toContain(skipped);
  expect(await left(b.c)).toBe(1);
  const four=(await step(b.c,"אבג")).id;
  expect([one,two,skipped]).not.toContain(four);
  expect(await left(b.c)).toBe(0);
  expect((await step(b.c,"אבג")).id).toBeNull();
  expect(await left(c.c)).toBe(1);
  expect((await step(c.c,"אבג")).id).toBe(skipped);
  // Every item has one label: now each person may add a second one.
  expect(await left(c.c)).toBe(3);
  expect(await left(b.c)).toBe(2);
  expect([one,two]).toContain((await step(b.c,"אבג")).id);
  // A check used once returns only after the other one was used too.
  const {results}=await env.DB.prepare("SELECT votes FROM (SELECT i.id,(SELECT COUNT(*) FROM public_task_votes v WHERE v.item=i.id) AS votes FROM public_task_items i WHERE i.round_id='first-pass' AND gold IS NOT NULL)").all<{votes:number}>();
  const used=results.map(r=>r.votes);
  expect(Math.max(...used)-Math.min(...used)).toBeLessThanOrEqual(1);
  // Closing the kind hides its items; the checks and the votes stay.
  await env.DB.prepare("INSERT INTO closed_public_tasks VALUES ('first-pass','transcribe','done','2026-12-25')").run();
  expect(await left(c.c)).toBe(0);
  expect((await step(c.c,"אבג")).id).toBeNull();
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM public_task_due WHERE round_id='first-pass'").first("n")).toBe(2);
  await env.DB.prepare("DELETE FROM closed_public_tasks").run();
  expect(await left(c.c)).toBeGreaterThan(0);
  await env.DB.prepare("UPDATE public_task_rounds SET public=0 WHERE id='first-pass'").run();
});

it("starts each person at their own place in a task of any size",async()=>{
  await seed();
  const media=JSON.stringify([{offset:2,length:3,sha256:await hash("ink")}]), round="plenary-lines-spread";
  await env.DB.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total) VALUES (?,?,?,601)").bind(round,"8".repeat(64),key).run();
  const ids=await Promise.all(Array.from({length:600},(_,n)=>hash("spread "+n)));
  for (let k=0;k<600;k+=100) await env.DB.batch(ids.slice(k,k+100).map(i=>
    env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,prompt,origin) VALUES (?,?,'correct',?,'x','pd')").bind(i,round,media)));
  await env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,prompt,gold) VALUES (?,?,'verify',?,'x','yes')").bind("7".repeat(64),round,media).run();
  await env.DB.prepare("UPDATE public_task_rounds SET admission_sha256=?,public=1 WHERE id=?").bind(key,round).run();
  const drawn=new Set<string>();
  for (let n=0;n<10;n++) {
    const {c}=await person("spread-"+n);
    const {task}=await (await request(c,path+"/correct/next?round=plenary")).json<{task:TaskCard}>();
    drawn.add(task.id);
  }
  expect(drawn.size).toBeGreaterThan(5);
  // Not only from the first 200 items by id.
  const later=new Set(ids.sort().slice(200));
  expect([...drawn].some(i=>later.has(i))).toBe(true);
});

it("takes curly quotes as straight ones, and says when the daily limit is reached instead of dropping the answer",async()=>{
  await seed();
  const round="quotes-round", ids=[await hash("quotes-1"),await hash("quotes-2")];
  const media=JSON.stringify([{offset:2,length:3,sha256:await hash("ink")}]);
  await env.DB.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total,public) VALUES (?,?,?,3,0)").bind(round,ids[0]!,key).run();
  await env.DB.batch(ids.map(line=>env.DB.prepare(
    "INSERT INTO public_task_items(id,round_id,kind,media,prompt,origin) VALUES (?,?,'transcribe',?,NULL,'train_pd')").bind(line,round,media)));
  await env.DB.prepare("INSERT INTO public_task_items(id,round_id,kind,media,prompt,gold,origin,synthetic) VALUES (?,?,'verify',?,'עץ','yes','synthetic',1)")
    .bind(await hash("quotes-control"),round,media).run();
  await env.DB.prepare("UPDATE public_task_rounds SET admission_sha256=?,public=1 WHERE id=?").bind(ids[0]!,round).run();
  const {c,who}=await person("quotes-volunteer");
  const next=async():Promise<TaskCard>=>{
    const {task}=await (await request(c,path+"/transcribe/next")).json<{task:TaskCard}>();
    if (task.kind!=="verify") return task;
    expect((await vote(c,task,"yes")).status).toBe(200);
    return next();
  };
  const stored=async()=>(await env.DB.prepare("SELECT answer FROM public_task_votes WHERE rater_id=? AND item IN (?,?)").bind(who,...ids).all<{answer:string}>()).results;
  expect((await vote(c,await next(),"אמר “שלום” לר’ משה")).status).toBe(200);
  expect(await stored()).toEqual([{answer:"אמר \"שלום\" לר' משה"}]);
  const max=LIMITS.writeDay.max, second=await next();
  try {
    LIMITS.writeDay.max=1;
    const refused=await vote(c,second,"שורה");
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({error:"daily_limit"});
  } finally { LIMITS.writeDay.max=max; }
  expect(await stored()).toHaveLength(1);
  expect((await vote(c,second,"שורה")).status).toBe(200);
});
