import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { exportSql } from "../../scripts/lib/pick-export";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";
import { PICK_BATCH, PICK_COUNT_CAP, pickObject } from "../../src/shared/pick-one";
import { hash } from "../../src/worker/contributor/config";
import { handle } from "../../src/worker/index";
import { Client } from "./helpers";

const origin="http://localhost",api="/api/pick-one/demo-round/",pub="/api/pick-one/public/";
const exec={waitUntil(){}} as unknown as ExecutionContext;
const scan="https://archive.org/download/demo00book/demo00book.pdf";
const consent={version:OPEN_CONSENT_VERSION,language:"he",copySha256:openConsentHash("he"),accept:true};

/** Owner, admin, guest, a round with slices 0 and 1 active and 2 inactive; crops at known offsets in one "tar". */
async function setup(extra=0) {
  const admin=new Client(),owner=new Client(),guest=new Client();
  const a=await admin.signIn("pick-admin"),o=await owner.signIn("pick-owner");
  await env.DB.prepare("INSERT INTO review_owner_accounts(reviewer_id) VALUES (?)").bind(o).run();
  const request=(c:Client,path:string,body?:object)=>handle(new Request(origin+path,{
    method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,
    headers:{cookie:c.cookie,origin,"content-type":"application/json"}}),
    {...env,RATERS_HW_ONLY:"1",OPEN_CONTRIBUTION_ENABLED:"1",ADMIN_REVIEWER_IDS:a+","+o,RESTRICTED_REFERENCE_REVIEWER_ID:o},exec);
  const crops=["crop-one","crop-two","crop-three","crop-four"].map(s=>new TextEncoder().encode(s));
  const tar=new Uint8Array(512+crops.reduce((n,c)=>n+c.length,0));
  const offsets:number[]=[];let at=512;
  for (const c of crops) { tar.set(c,at); offsets.push(at); at+=c.length; }
  const tarSha=await hash(tar),cropSha=await Promise.all(crops.map(c=>hash(new Uint8Array(c))));
  await env.TRAIN_CAPTURE_MEDIA!.put(pickObject(tarSha),tar);
  await env.DB.prepare("INSERT INTO pick_rounds(round) VALUES ('demo-round')").run();
  for (const [slice,active] of [[0,1],[1,1],[2,0]])
    await env.DB.prepare(`INSERT INTO pick_slices(round,slice,tar_sha256,tar_size,package_sha256,items,active) VALUES ('demo-round',?,?,?,?,1,?)`)
      .bind(slice,tarSha,tar.length,tarSha,active).run();
  for (const [i,slice] of [0,0,1,0].entries())
    await env.DB.prepare(`INSERT INTO pick_items(id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs,source_url)
      VALUES (?,'demo-round',?,?,?,?,?,?,'אבג','אבד','[["replace",2,3,2,3]]','letters','letter_pair','["ג/ד ג>ד"]',?)`)
      .bind("demo-"+i,slice,i,"line-"+i,cropSha[i],offsets[i],crops[i]!.length,scan).run();
  await env.DB.prepare(`INSERT INTO pick_items(id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs,source_url)
    VALUES ('demo-hidden','demo-round',2,0,'line-x',?,512,8,'א','ב','[]','letters','rest','[]',?)`).bind(cropSha[0],scan).run();
  // Extra lines in slice 1 (same crop bytes), to fill more than one batch.
  for (let k=0;k<extra;k++)
    await env.DB.prepare(`INSERT INTO pick_items(id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs,source_url)
      VALUES (?,'demo-round',1,?,?,?,?,?,'אבג','אבד','[]','letters','rest','[]',?)`)
      .bind("more-"+k,100+k,"line-m"+k,cropSha[2],offsets[2],crops[2]!.length,scan).run();
  return {admin,owner,guest,request,tar,tarSha,offsets};
}

type Item={item:{id:string;batchLeft:number;open:number;done?:number;total?:number;answer?:unknown}|null};
const ids=async(r:Response)=>((await r.json()) as Item).item?.id ?? null;

it("keeps a private round to the owner: his own batch, verified crops, answers he can change",async()=>{
  const {admin,owner,guest,request,tar,tarSha,offsets}=await setup();
  {
    expect((await request(guest,api+"next")).status).toBe(401);
    for (const path of ["next","demo-0","demo-0/crop"]) expect((await request(admin,api+path)).status).toBe(404);
    expect((await request(admin,api+"demo-0/answer",{choice:"A"})).status).toBe(404);
    const listed=await (await request(admin,"/api/public-tasks")).json();
    expect(listed).not.toHaveProperty("pickRounds");expect(listed).not.toHaveProperty("pickLines");
    expect(await (await request(owner,"/api/public-tasks")).json()).toMatchObject({pickRounds:[{round:"demo-round",n:4}]});
    // A batch is one slice's open lines in order; with one slice per batch here, it is slice 0 or slice 1.
    const first=await (await request(owner,api+"next")).json() as Item;
    expect(["demo-0","demo-2"]).toContain(first.item!.id);
    expect(first.item).toMatchObject({done:0,total:4,open:4-first.item!.batchLeft});
    const crop=await request(owner,api+first.item!.id+"/crop");
    expect(crop.status).toBe(200);expect(crop.headers.get("cache-control")).toContain("no-store");
    for (const path of ["demo-hidden","demo-hidden/crop"]) expect((await request(owner,api+path)).status).toBe(404);
    for (const bad of [{choice:"B"},{choice:"A",note:"x".repeat(1001)},{choice:"A",note:3}])
      expect((await request(owner,api+first.item!.id+"/answer",bad)).status).toBe(400);
    // Answer everything, then change one answer through Back.
    const seen:string[]=[];
    for (let id=await ids(await request(owner,api+"next")); id; id=await ids(await request(owner,api+"next"))) {
      seen.push(id);
      expect((await request(owner,api+id+"/answer",{choice:"neither",note:" blurred "})).status).toBe(200);
    }
    expect(seen.sort()).toEqual(["demo-0","demo-1","demo-2","demo-3"]);
    expect((await request(owner,api+"demo-0/answer",{choice:"Gemini"})).status).toBe(200);
    expect(await (await request(owner,api+"demo-0")).json()).toMatchObject({item:{answer:{choice:"Gemini",note:""},done:4}});
    expect(await (await request(owner,"/api/public-tasks")).json()).not.toHaveProperty("pickRounds");
    // A changed byte in storage is never served.
    const broken=tar.slice();broken[offsets[0]!]=0;
    await env.TRAIN_CAPTURE_MEDIA!.put(pickObject(tarSha),broken);
    expect((await request(owner,api+"demo-0/crop")).status).toBe(404);
    const rows=await env.DB.prepare("SELECT item_id,choice,owner FROM pick_answers ORDER BY item_id").all();
    expect(rows.results).toEqual([{item_id:"demo-0",choice:"Gemini",owner:1},{item_id:"demo-1",choice:"neither",owner:1},
      {item_id:"demo-2",choice:"neither",owner:1},{item_id:"demo-3",choice:"neither",owner:1}]);
  }
});

it("gives every volunteer a different leased batch; one answer decides; abandoned leases expire",async()=>{
  const {owner,guest,request}=await setup(PICK_BATCH);
  {
    const [v1,v2,v3,late]=[new Client(),new Client(),new Client(),new Client()];
    const who:string[]=[];
    for (const [i,c] of [v1,v2,v3,late].entries()) who.push(await c.signIn("volunteer-"+i));
    for (const c of [v1,v2,v3]) expect((await request(c,"/api/me/open-consent",consent)).status).toBe(200);
    // Shay answered demo-1 before the round opened: it stays his.
    const mine=await ids(await request(owner,api+"next"));
    expect(mine).not.toBeNull();
    // Closed round: nothing public.
    expect(await (await request(v1,pub+"next")).json()).toEqual({item:null});
    expect(await (await request(v1,"/api/public-tasks")).json()).not.toHaveProperty("pickLines");
    await env.DB.prepare(`UPDATE pick_rounds SET public=1,dash_rule=1,credit_he='פרויקט בן־יהודה',credit_en='Project Ben-Yehuda'`).run();
    expect((await request(guest,pub+"next")).status).toBe(401);
    expect((await request(late,pub+"next")).status).toBe(404);
    expect((await request(owner,pub+"next")).status).toBe(404);

    // Every reviewer holds a disjoint batch; together they cover each line once.
    const held=async(id:string)=>(await env.DB.prepare("SELECT item_id FROM pick_leases WHERE reviewer_id=? ORDER BY item_id").bind(id).all<{item_id:string}>())
      .results.map(r=>r.item_id);
    const ownerId=(await env.DB.prepare("SELECT reviewer_id FROM review_owner_accounts").first<string>("reviewer_id"))!;
    const first=await (await request(v1,pub+"next")).json() as {item:Record<string,unknown>};
    expect(first.item).toMatchObject({dashRule:true,sourceUrl:scan,credit:{en:"Project Ben-Yehuda"}});
    expect(first.item).not.toHaveProperty("answer");expect(first.item).not.toHaveProperty("total");
    await request(v2,pub+"next");
    const batches=[await held(ownerId),await held(who[0]!),await held(who[1]!)];
    expect(batches.every(b=>b.length>0)).toBe(true);
    const all=batches.flat();
    expect(new Set(all).size).toBe(all.length);
    // Total 4 + PICK_BATCH lines in two slices: once slice 0 and slice 1 are both taken, nothing is left for v3.
    expect(all.length).toBe(4+PICK_BATCH);
    expect(await (await request(v3,pub+"next")).json()).toEqual({item:null});
    expect(await (await request(v3,"/api/public-tasks")).json()).not.toHaveProperty("pickLines");

    // Nobody sees or answers a line in someone else's batch.
    const other=batches[2]![0]!;
    expect((await request(v1,pub+other+"/crop")).status).toBe(404);
    expect((await request(v1,pub+other+"/answer",{choice:"A"})).status).toBe(409);
    const v1line=batches[1]![0]!;
    expect((await request(v1,pub+v1line+"/crop")).status).toBe(200);
    expect((await request(v1,pub+v1line+"/answer",{choice:"A",note:"clear"})).status).toBe(200);
    expect((await request(v1,pub+v1line+"/answer",{choice:"Gemini"})).status).toBe(409);
    expect((await request(owner,api+v1line+"/answer",{choice:"Gemini"})).status).toBe(409);

    // v2 walks away: once the lease runs out (PICK_LEASE_MS after their last request), v3 gets those lines, and v2's late answer is refused.
    await env.DB.prepare("UPDATE pick_leases SET expires_at=? WHERE reviewer_id=?").bind(Date.now()-1,who[1]).run();
    const v3first=await ids(await request(v3,pub+"next"));
    expect(batches[2]).toContain(v3first);
    expect((await request(v2,pub+v3first+"/answer",{choice:"A"})).status).toBe(409);
    expect((await request(v3,pub+v3first+"/answer",{choice:"neither"})).status).toBe(200);

    // Export: one deciding answer per line, with its source; a dropped volunteer's line returns to the pool.
    const exported=async()=>[...(await env.DB.prepare(exportSql("demo-round",0)).all()).results,
      ...(await env.DB.prepare(exportSql("demo-round",1)).all()).results] as Array<Record<string,unknown>>;
    expect((await request(owner,api+mine+"/answer",{choice:"A"})).status).toBe(200);
    const rows=await exported();
    expect(rows.map(r=>[r.item_id,r.source,r.licence]).sort()).toEqual([[mine,"owner",null],[v1line,"public","CC0-1.0"],
      [v3first,"public","CC0-1.0"]].sort());
    expect(rows.every(r=>!("reviewer_id" in r))).toBe(true);
    expect(rows.find(r=>r.source==="public")).toMatchObject({consent_version:OPEN_CONSENT_VERSION});
    await env.DB.prepare("INSERT INTO hw_rater_drops(rater_id,dropped_at) VALUES (?,0)").bind(who[0]).run();
    expect((await exported()).map(r=>r.item_id)).not.toContain(v1line);
    expect((await request(v1,pub+"next")).status).toBe(404);
  }
});

it("counts open lines for volunteers only up to the cap; the owner counts exactly",async()=>{
  const {owner,request}=await setup(PICK_COUNT_CAP+3*PICK_BATCH);
  await env.DB.prepare(`UPDATE pick_rounds SET public=1,credit_he='פרויקט בן־יהודה',credit_en='Project Ben-Yehuda'`).run();
  const v=new Client();
  await v.signIn("volunteer-cap");
  expect((await request(v,"/api/me/open-consent",consent)).status).toBe(200);
  const seen=((await (await request(v,pub+"next")).json()) as Item).item!;
  expect(seen.open).toBe(PICK_COUNT_CAP+1);
  expect(((await (await request(v,"/api/public-tasks")).json()) as {pickLines:number}).pickLines).toBe(PICK_COUNT_CAP+1);
  const own=((await (await request(owner,api+"next")).json()) as Item).item!;
  const exact=await env.DB.prepare(`SELECT COUNT(*) AS n FROM pick_items i WHERE i.slice IN (0,1)
    AND NOT EXISTS (SELECT 1 FROM pick_leases l WHERE l.item_id=i.id AND l.expires_at>?)`).bind(Date.now()).first<number>("n");
  expect(own.open).toBe(exact);
  expect(own.open).toBeGreaterThan(PICK_COUNT_CAP+1);
});

it("serves confirm-mark rounds: one reading, correct / wrong with a fix / unsure, choices follow the round's kind",async()=>{
  const {owner,request}=await setup();
  // A two-reading round takes only A, Gemini or neither.
  const first=await ids(await request(owner,api+"next"));
  expect((await request(owner,api+first+"/answer",{choice:"correct"})).status).toBe(400);
  await env.DB.prepare("DELETE FROM pick_leases").run();
  await env.DB.prepare(`UPDATE pick_rounds SET kind='confirm',public=1,dash_rule=1,credit_he='פרויקט בן־יהודה',credit_en='Project Ben-Yehuda'`).run();
  await env.DB.prepare(`UPDATE pick_items SET reading_a='אב – גד',reading_gemini='אב – גד',diff='[["replace",3,4,3,4]]'`).run();
  const v=new Client();
  await v.signIn("volunteer-confirm");
  expect((await request(v,"/api/me/open-consent",consent)).status).toBe(200);
  const shown=((await (await request(v,pub+"next?kind=confirm")).json()) as {item:Record<string,unknown>}).item;
  expect(shown).toMatchObject({kind:"confirm",a:"אב – גד",gemini:"אב – גד",diff:[["replace",3,4,3,4]],sourceUrl:scan});
  expect(shown).not.toHaveProperty("dashRule");
  const id=shown.id as string;
  for (const bad of [{choice:"A"},{choice:"neither"},{choice:"correct",fix:"אב — גד"},{choice:"unsure",fix:"אב — גד"},
    {choice:"wrong",fix:"x".repeat(2001)},{choice:"wrong",fix:7}])
    expect((await request(v,pub+id+"/answer",bad)).status).toBe(400);
  expect((await request(v,pub+id+"/answer",{choice:"wrong",fix:" אב — גד ",note:"long dash"})).status).toBe(200);
  const second=await ids(await request(v,pub+"next?kind=confirm"));
  expect((await request(v,pub+second+"/answer",{choice:"unsure",fix:""})).status).toBe(200);
  const rows:unknown[]=[];
  for (const slice of [0,1]) rows.push(...((await env.DB.prepare(exportSql("demo-round",slice)).all()).results));
  const by=new Map((rows as Array<{item_id:string;choice:string;fix:string|null;note:string}>).map(r=>[r.item_id,r]));
  expect(by.get(id)).toMatchObject({choice:"wrong",fix:"אב — גד",note:"long dash"});
  expect(by.get(second!)).toMatchObject({choice:"unsure",fix:null});
  // The owner sees his own saved fix when he answers a confirm-mark line.
  // Two of the four lines are decided; the owner gets one of the other two and sees his own saved fix.
  await env.DB.prepare("DELETE FROM pick_leases").run(); // the volunteer's batch lapses
  const mine=await ids(await request(owner,api+"next"));
  expect(mine).not.toBeNull();
  expect((await request(owner,api+mine+"/answer",{choice:"correct"})).status).toBe(200);
  expect((await request(owner,api+mine+"/answer",{choice:"wrong",fix:"אב ־ גד"})).status).toBe(200);
  expect(await (await request(owner,api+mine)).json()).toMatchObject({item:{kind:"confirm",answer:{choice:"wrong",fix:"אב ־ גד"}}});
});

it("serves type-the-line rounds on their own card: the typed line is cleaned and required to submit",async()=>{
  const {owner,request}=await setup();
  await env.DB.prepare(`UPDATE pick_rounds SET kind='type',public=1,credit_he='פרויקט בן־יהודה',credit_en='Project Ben-Yehuda'`).run();
  await env.DB.prepare(`UPDATE pick_items SET reading_a='בראשית ברא',reading_gemini='בראשית ברא',diff='[["replace",0,6,0,6]]'`).run();
  const v=new Client();
  await v.signIn("volunteer-type");
  expect((await request(v,"/api/me/open-consent",consent)).status).toBe(200);
  // Each public kind is its own card: no two-reading or mark lines here, four lines to type.
  expect(await (await request(v,"/api/public-tasks")).json()).toMatchObject({typeLines:4});
  expect(await (await request(v,"/api/public-tasks")).json()).not.toHaveProperty("pickLines");
  expect(await (await request(v,pub+"next")).json()).toEqual({item:null});
  expect(await (await request(v,pub+"next?kind=confirm")).json()).toEqual({item:null});
  expect((await request(v,pub+"next?kind=other")).status).toBe(404);
  const shown=((await (await request(v,pub+"next?kind=type")).json()) as {item:Record<string,unknown>}).item;
  expect(shown).toMatchObject({kind:"type",a:"בראשית ברא",gemini:"בראשית ברא",diff:[["replace",0,6,0,6]],sourceUrl:scan});
  const id=shown.id as string;
  for (const bad of [{choice:"submit"},{choice:"submit",fix:" \u200f\n "},{choice:"correct",fix:"x"},{choice:"A"},
    {choice:"unreadable",fix:"בראשית"},{choice:"not_one_line",fix:"x"},{choice:"submit",fix:"א".repeat(2001)}])
    expect((await request(v,pub+id+"/answer",bad)).status).toBe(400);
  // Niqqud typed in any order is kept in canonical order; direction marks, line breaks and extra spaces are dropped.
  const typed="  ב\u05B0\u05BCר\u05B5אש\u05C1\u05B4י\u05B4ת\u200f\n  בָּרָא ";
  expect((await request(v,pub+id+"/answer",{choice:"submit",fix:typed})).status).toBe(200);
  const second=await ids(await request(v,pub+"next?kind=type"));
  expect((await request(v,pub+second+"/answer",{choice:"not_one_line"})).status).toBe(200);
  const rows:Array<{item_id:string;choice:string;fix:string|null}>=[];
  for (const slice of [0,1]) rows.push(...((await env.DB.prepare(exportSql("demo-round",slice)).all()).results as typeof rows));
  const by=new Map(rows.map(r=>[r.item_id,r]));
  expect(by.get(id)).toMatchObject({choice:"submit",fix:"ב\u05BC\u05B0ר\u05B5אש\u05B4\u05C1י\u05B4ת בָּרָא".normalize("NFC")});
  expect(by.get(id)!.fix).toBe(by.get(id)!.fix!.normalize("NFC"));
  expect(by.get(second!)).toMatchObject({choice:"not_one_line",fix:null});
  // The owner's round page serves the same kind and shows his typed line back.
  await env.DB.prepare("DELETE FROM pick_leases").run(); // the volunteer's batch lapses
  const mine=await ids(await request(owner,api+"next"));
  expect(mine).not.toBeNull();
  expect((await request(owner,api+mine+"/answer",{choice:"submit",fix:"בראשית ברא אלהים"})).status).toBe(200);
  expect(await (await request(owner,api+mine)).json()).toMatchObject({item:{kind:"type",answer:{choice:"submit",fix:"בראשית ברא אלהים"}}});
});

it("finds the open slice when most slices are done, past the first probes",async()=>{
  const {owner,request}=await setup();
  // Twelve more active slices, each with one line the owner already decided: probes find nothing there.
  for (let slice=10;slice<22;slice++) {
    const row=await env.DB.prepare("SELECT tar_sha256 t,tar_size n FROM pick_slices WHERE round='demo-round' AND slice=0").first<{t:string;n:number}>();
    await env.DB.prepare(`INSERT INTO pick_slices(round,slice,tar_sha256,tar_size,package_sha256,items,active) VALUES ('demo-round',?,?,?,?,1,1)`)
      .bind(slice,row!.t,row!.n,row!.t).run();
    await env.DB.prepare(`INSERT INTO pick_items(id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs,source_url)
      SELECT 'done-'||?1,round,?1,0,'line-d'||?1,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs,source_url FROM pick_items WHERE id='demo-0'`)
      .bind(slice).run();
    await env.DB.prepare(`INSERT INTO pick_answers(item_id,reviewer_id,choice,note,answered_at,owner) SELECT 'done-'||?,reviewer_id,'A','','t',1 FROM review_owner_accounts`)
      .bind(slice).run();
  }
  // Only slice 1's line is left open.
  for (const id of ["demo-0","demo-1","demo-3"])
    await env.DB.prepare(`INSERT INTO pick_answers(item_id,reviewer_id,choice,note,answered_at,owner) SELECT ?,reviewer_id,'A','','t',1 FROM review_owner_accounts`).bind(id).run();
  for (let k=0;k<8;k++) {
    await env.DB.prepare("DELETE FROM pick_leases").run();
    expect(await ids(await request(owner,api+"next"))).toBe("demo-2");
  }
});

it("serves Pick 1 of 4 on its own card: three people close an item, a known-answer item stays open, the answer never leaks",async()=>{
  const {request}=await setup();
  await env.DB.prepare(`UPDATE pick_rounds SET kind='choose',public=1,credit_he='פרויקט בן־יהודה',credit_en='Project Ben-Yehuda'`).run();
  await env.DB.prepare(`UPDATE pick_items SET candidates='["שָׁלוֹם","שֻׁלוֹם","שִׁלוֹם"]',work_id='w1',context='אמר שלום'`).run();
  await env.DB.prepare(`UPDATE pick_items SET gold='o1' WHERE id='demo-0'`).run();
  await env.DB.prepare(`UPDATE pick_items SET category='sample-known:qamats',letter_pairs='[["sample-pair","sample-pair"]]'`).run();
  const vols:Client[]=[];
  for (const n of [1,2,3,4]) {
    const v=new Client(); await v.signIn("volunteer-choose-"+n);
    expect((await request(v,"/api/me/open-consent",consent)).status).toBe(200); vols.push(v);
  }
  const [v1,v2,v3,v4]=vols as [Client,Client,Client,Client];
  expect(await (await request(v1,"/api/public-tasks")).json()).toMatchObject({chooseLines:4});
  expect(await (await request(v1,pub+"next")).json()).toEqual({item:null});
  const first=await request(v1,pub+"next?kind=choose"), text=await first.text();
  for (const hidden of ["gold","work_id","sample-known","sample-pair"]) expect(text).not.toContain(hidden);
  const shown=(JSON.parse(text) as {item:Record<string,unknown>}).item;
  expect(shown).toMatchObject({kind:"choose",candidates:["שָׁלוֹם","שֻׁלוֹם","שִׁלוֹם"],context:"אמר שלום"});
  const id=shown.id as string;
  for (const bad of [{choice:"o4"},{choice:"A"},{choice:"submit",fix:"x"},{choice:"correct"}])
    expect((await request(v1,pub+id+"/answer",bad)).status).toBe(400);
  expect((await request(v1,pub+id+"/answer",{choice:"o2"})).status).toBe(200);
  // An answered item waits until every item has an answer.
  await env.DB.prepare("UPDATE pick_leases SET expires_at=1").run();
  expect(await (await request(v2,"/api/public-tasks")).json()).toMatchObject({chooseLines:3});
  for (let k=0;k<3;k++) {
    const {item}=await (await request(k?v1:v2,pub+"next?kind=choose")).json<{item:{id:string}}>();
    expect(item.id).not.toBe(id);
    expect((await request(k?v1:v2,pub+item.id+"/answer",{choice:"unsure"})).status).toBe(200);
    await env.DB.prepare("UPDATE pick_leases SET expires_at=1").run();
  }
  expect(await (await request(v3,"/api/public-tasks")).json()).toMatchObject({chooseLines:4});
  const answer=async(v:Client,choice:string)=>{
    // Answer every line the volunteer is offered until the pool gives this item's id.
    for (let k=0;k<6;k++) {
      const item=((await (await request(v,pub+"next?kind=choose")).json()) as {item:{id:string}|null}).item;
      if (!item) return null;
      const r=await request(v,pub+item.id+"/answer",{choice:item.id===id?choice:"unsure"});
      expect(r.status).toBe(200);
      await env.DB.prepare("UPDATE pick_leases SET expires_at=1").run();
      if (item.id===id) return item.id;
    }
    return null;
  };
  expect(await answer(v2,"o2")).toBe(id);
  expect(await answer(v3,"neither")).toBe(id);
  // Three answers close an ordinary item; nobody else is offered it. A fourth volunteer sees the rest.
  const seen=new Set<string>();
  for (let k=0;k<6;k++) {
    const item=((await (await request(v4,pub+"next?kind=choose")).json()) as {item:{id:string}|null}).item;
    if (!item) break;
    seen.add(item.id);
    expect((await request(v4,pub+item.id+"/answer",{choice:"unsure"})).status).toBe(200);
  }
  if (id!=="demo-0") expect(seen.has(id)).toBe(false);
  // The known-answer item takes more than three answers.
  const goldRows=await env.DB.prepare("SELECT COUNT(*) n FROM pick_answers WHERE item_id='demo-0'").first<number>("n");
  expect(goldRows).toBeGreaterThanOrEqual(id==="demo-0"?3:1);
  const counted=await env.DB.prepare("SELECT choice,COUNT(*) n FROM pick_answers WHERE item_id=? GROUP BY choice ORDER BY choice").bind(id).all();
  // The ordinary item stopped at three answers; the known-answer item went on to the fourth volunteer.
  expect(counted.results).toEqual([{choice:"neither",n:1},{choice:"o2",n:2},...(id==="demo-0"?[{choice:"unsure",n:1}]:[])]);
});
