import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { exportSql } from "../../scripts/lib/pick-export";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";
import { pickObject } from "../../src/shared/pick-one";
import { hash } from "../../src/worker/contributor/config";
import { handle } from "../../src/worker/index";
import { Client } from "./helpers";

const origin="http://localhost",api="/api/pick-one/demo-round/",pub="/api/pick-one/public/";
const exec={waitUntil(){}} as unknown as ExecutionContext;
const scan="https://archive.org/download/demo00book/demo00book.pdf";
const consent={version:OPEN_CONSENT_VERSION,language:"he",copySha256:openConsentHash("he"),accept:true};

/** Owner, admin, guest, a round with slices 0 and 1 active and 2 inactive; crops at known offsets in one "tar". */
async function setup() {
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
  return {admin,owner,guest,request,tar,tarSha,offsets};
}

it("keeps a private round to the owner: all lines in order, verified crops, answers he can change",async()=>{
  const {admin,owner,guest,request,tar,tarSha,offsets}=await setup();
  const all=(path:string)=>api+path+"?mode=all";
  expect((await request(guest,api+"next")).status).toBe(401);
  for (const path of ["next","demo-0","demo-0/crop"]) expect((await request(admin,api+path)).status).toBe(404);
  expect((await request(admin,api+"demo-0/answer",{choice:"A"})).status).toBe(404);
  expect((await request(admin,api+"slice/0/keep",{keep:true})).status).toBe(404);
  const hub=await request(admin,"/api/public-tasks");
  expect(hub.status).toBe(200);
  const listed=await hub.json();
  expect(listed).not.toHaveProperty("pickRounds");expect(listed).not.toHaveProperty("pickLines");
  // Nothing disputed or kept yet: the queue is empty, the card stays for "all lines".
  expect(await (await request(owner,"/api/public-tasks")).json()).toMatchObject({pickRounds:[{round:"demo-round",n:0}]});
  expect(await (await request(owner,api+"next")).json()).toEqual({item:null});

  expect(await (await request(owner,all("next"))).json()).toMatchObject({item:{id:"demo-0",a:"אבג",gemini:"אבד",
    diff:[["replace",2,3,2,3]],slice:0,slices:2,sliceDone:0,sliceTotal:3,done:0,total:4,left:4}});
  const crop=await request(owner,api+"demo-1/crop");
  expect(crop.status).toBe(200);expect(crop.headers.get("cache-control")).toContain("no-store");
  expect(new TextDecoder().decode(await crop.arrayBuffer())).toBe("crop-two");
  for (const path of ["demo-hidden","demo-hidden/crop"]) expect((await request(owner,api+path)).status).toBe(404);
  expect((await request(owner,api+"demo-hidden/answer",{choice:"A"})).status).toBe(404);

  for (const bad of [{choice:"B"},{choice:"A",note:"x".repeat(1001)},{choice:"A",note:3}])
    expect((await request(owner,api+"demo-0/answer",bad)).status).toBe(400);
  expect((await request(owner,api+"demo-0/answer",{choice:"neither",note:" blurred "})).status).toBe(200);
  expect(await (await request(owner,all("next"))).json()).toMatchObject({item:{id:"demo-1",sliceDone:1,done:1}});
  expect((await request(owner,api+"demo-0/answer",{choice:"Gemini"})).status).toBe(200);
  expect(await (await request(owner,api+"demo-0")).json()).toMatchObject({item:{answer:{choice:"Gemini",note:""}}});
  for (const id of ["demo-1","demo-3"]) expect((await request(owner,api+id+"/answer",{choice:"A"})).status).toBe(200);
  expect(await (await request(owner,all("next"))).json()).toMatchObject({item:{id:"demo-2",slice:1,sliceDone:0,sliceTotal:1,done:3}});
  expect((await request(owner,api+"demo-2/answer",{choice:"A"})).status).toBe(200);
  expect(await (await request(owner,all("next"))).json()).toEqual({item:null});
  expect(await (await request(owner,"/api/public-tasks")).json()).not.toHaveProperty("pickRounds");

  // A changed byte in storage is never served.
  const broken=tar.slice();broken[offsets[0]!]=0;
  await env.TRAIN_CAPTURE_MEDIA!.put(pickObject(tarSha),broken);
  expect((await request(owner,api+"demo-0/crop")).status).toBe(404);
  const rows=await env.DB.prepare("SELECT item_id,choice,owner FROM pick_answers ORDER BY item_id").all();
  expect(rows.results).toEqual([{item_id:"demo-0",choice:"Gemini",owner:1},{item_id:"demo-1",choice:"A",owner:1},
    {item_id:"demo-2",choice:"A",owner:1},{item_id:"demo-3",choice:"A",owner:1}]);
});

it("opens a public round: two agreeing votes settle, a split goes to the owner, his lines and kept slices stay his",async()=>{
  const {owner,guest,request}=await setup();
  const [v1,v2,v3,late]=[new Client(),new Client(),new Client(),new Client()];
  const ids:string[]=[];
  for (const [i,c] of [v1,v2,v3,late].entries()) ids.push(await c.signIn("volunteer-"+i));
  for (const c of [v1,v2,v3]) expect((await request(c,"/api/me/open-consent",consent)).status).toBe(200);
  // Shay answered demo-1 before the round opened: it stays his.
  expect((await request(owner,api+"demo-1/answer",{choice:"A"})).status).toBe(200);
  // Closed round: nothing public.
  expect(await (await request(v1,pub+"next")).json()).toEqual({item:null});
  expect(await (await request(v1,"/api/public-tasks")).json()).not.toHaveProperty("pickLines");
  await env.DB.prepare(`UPDATE pick_rounds SET public=1,dash_rule=1,credit_he='פרויקט בן־יהודה',credit_en='Project Ben-Yehuda'`).run();

  expect((await request(guest,pub+"next")).status).toBe(401);
  expect((await request(late,pub+"next")).status).toBe(404);
  expect((await request(owner,pub+"next")).status).toBe(404);
  expect(await (await request(guest,"/api/public-tasks")).json()).toMatchObject({pickLines:3});
  expect(await (await request(v1,"/api/public-tasks")).json()).toMatchObject({pickLines:3});
  const first=await (await request(v1,pub+"next")).json() as {item:Record<string,unknown>};
  expect(first.item).toMatchObject({id:"demo-0",left:3,dashRule:true,sourceUrl:scan,credit:{en:"Project Ben-Yehuda"}});
  expect(first.item).not.toHaveProperty("answer");expect(first.item).not.toHaveProperty("votes");
  const crop=await request(v1,pub+"demo-0/crop");
  expect(crop.status).toBe(200);expect(new TextDecoder().decode(await crop.arrayBuffer())).toBe("crop-one");
  for (const id of ["demo-1","demo-hidden"]) expect((await request(v1,pub+id+"/crop")).status).toBe(404);

  expect((await request(v1,pub+"demo-0/answer",{choice:"A",note:"clear"})).status).toBe(200);
  expect((await request(v1,pub+"demo-0/answer",{choice:"Gemini"})).status).toBe(409);
  expect((await request(v1,pub+"demo-0/crop")).status).toBe(404);
  expect((await request(v1,pub+"demo-1/answer",{choice:"A"})).status).toBe(409);
  expect((await request(late,pub+"demo-2/answer",{choice:"A"})).status).toBe(404);
  expect(await (await request(v1,pub+"next")).json()).toMatchObject({item:{id:"demo-3",left:2}});
  // A line with one vote comes first, so it settles.
  expect(await (await request(v2,pub+"next")).json()).toMatchObject({item:{id:"demo-0"}});
  expect((await request(v2,pub+"demo-0/answer",{choice:"A"})).status).toBe(200);
  expect((await request(v3,pub+"demo-0/answer",{choice:"A"})).status).toBe(409);
  for (const [c,choice] of [[v1,"Gemini"],[v3,"neither"]] as const) expect((await request(c,pub+"demo-2/answer",{choice})).status).toBe(200);

  // The split is in the owner's queue, with the votes.
  expect(await (await request(owner,"/api/public-tasks")).json()).toMatchObject({pickRounds:[{round:"demo-round",n:1}]});
  expect(await (await request(owner,api+"next")).json()).toMatchObject({item:{id:"demo-2",disputed:true,votes:expect.arrayContaining(["Gemini","neither"]),left:1}});
  // Keeping slice 0 takes demo-3 off the public stream and into his queue; releasing gives it back.
  expect((await request(owner,api+"slice/0/keep",{keep:true})).status).toBe(200);
  expect(await (await request(v3,pub+"next")).json()).toEqual({item:null});
  expect(await (await request(owner,api+"next")).json()).toMatchObject({item:{id:"demo-2"}});
  expect((await request(owner,api+"demo-2/answer",{choice:"Gemini"})).status).toBe(200);
  expect(await (await request(owner,api+"next")).json()).toMatchObject({item:{id:"demo-3",kept:true}});
  expect((await request(owner,api+"slice/0/keep",{keep:false})).status).toBe(200);
  expect(await (await request(owner,api+"next")).json()).toEqual({item:null});
  expect(await (await request(v3,pub+"next")).json()).toMatchObject({item:{id:"demo-3"}});

  // A dropped volunteer's vote stops counting and leaves the export.
  const exported=async()=>[...(await env.DB.prepare(exportSql("demo-round",0)).all()).results,
    ...(await env.DB.prepare(exportSql("demo-round",1)).all()).results] as Array<Record<string,unknown>>;
  const rows=await exported();
  expect(rows.map(r=>[r.item_id,r.choice,r.source,r.votes,r.status,r.licence])).toEqual([
    ["demo-0","A","public",2,"public","CC0-1.0"],["demo-0","A","public",2,"public","CC0-1.0"],
    ["demo-1","A","owner",0,"owner",null],
    ["demo-2","Gemini","owner",2,"owner",null],["demo-2","Gemini","public",2,"owner","CC0-1.0"],["demo-2","neither","public",2,"owner","CC0-1.0"]]);
  expect(rows.every(r=>!("reviewer_id" in r))).toBe(true);
  expect(rows.find(r=>r.source==="public")).toMatchObject({consent_version:OPEN_CONSENT_VERSION});
  await env.DB.prepare("INSERT INTO hw_rater_drops(rater_id,dropped_at) VALUES (?,0)").bind(ids[1]).run();
  expect((await exported()).filter(r=>r.item_id==="demo-0").map(r=>[r.votes,r.status])).toEqual([[1,"open"]]);
  expect((await request(v2,pub+"next")).status).toBe(404);
});
