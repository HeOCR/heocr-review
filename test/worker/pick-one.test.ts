import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { pickObject } from "../../src/shared/pick-one";
import { hash } from "../../src/worker/contributor/config";
import { handle } from "../../src/worker/index";
import { Client } from "./helpers";

const origin="http://localhost",api="/api/pick-one/demo-round/";
const exec={waitUntil(){}} as unknown as ExecutionContext;

it("serves pick-one items, verified crops and answers to the owner account only",async()=>{
  const admin=new Client(),owner=new Client(),guest=new Client();
  const a=await admin.signIn("pick-admin"),o=await owner.signIn("pick-owner");
  await env.DB.prepare("INSERT INTO review_owner_accounts(reviewer_id) VALUES (?)").bind(o).run();
  const request=(c:Client,path:string,body?:object)=>handle(new Request(origin+path,{
    method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,
    headers:{cookie:c.cookie,origin,"content-type":"application/json"}}),
    {...env,RATERS_HW_ONLY:"1",OPEN_CONTRIBUTION_ENABLED:"1",ADMIN_REVIEWER_IDS:a+","+o,RESTRICTED_REFERENCE_REVIEWER_ID:o},exec);
  // One "tar" per slice: crops sit at known offsets after a header.
  const crops=["crop-one","crop-two","crop-three"].map(s=>new TextEncoder().encode(s));
  const tar=new Uint8Array(512+crops.reduce((n,c)=>n+c.length,0));
  const offsets:number[]=[];let at=512;
  for (const c of crops) { tar.set(c,at); offsets.push(at); at+=c.length; }
  const tarSha=await hash(tar),cropSha=await Promise.all(crops.map(c=>hash(new Uint8Array(c))));
  await env.TRAIN_CAPTURE_MEDIA!.put(pickObject(tarSha),tar);
  for (const [slice,active] of [[0,1],[1,1],[2,0]])
    await env.DB.prepare(`INSERT INTO pick_slices(round,slice,tar_sha256,tar_size,package_sha256,items,active) VALUES ('demo-round',?,?,?,?,1,?)`)
      .bind(slice,tarSha,tar.length,tarSha,active).run();
  for (const [i,slice] of [0,0,1].entries())
    await env.DB.prepare(`INSERT INTO pick_items(id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs)
      VALUES (?,'demo-round',?,?,?,?,?,?,'אבג','אבד','[["replace",2,3,2,3]]','letters','letter_pair','["ג/ד ג>ד"]')`)
      .bind("demo-"+i,slice,i,"line-"+i,cropSha[i],offsets[i],crops[i]!.length).run();
  await env.DB.prepare(`INSERT INTO pick_items(id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs)
    VALUES ('demo-hidden','demo-round',2,0,'line-x',?,512,8,'א','ב','[]','letters','rest','[]')`).bind(cropSha[0]).run();

  expect((await request(guest,api+"next")).status).toBe(401);
  for (const path of ["next","demo-0","demo-0/crop"]) expect((await request(admin,api+path)).status).toBe(404);
  expect((await request(admin,api+"demo-0/answer",{choice:"A"})).status).toBe(404);
  const hub=await request(admin,"/api/public-tasks");
  expect(hub.status).toBe(200);expect(await hub.json()).not.toHaveProperty("pickRounds");
  expect(await (await request(owner,"/api/public-tasks")).json()).toMatchObject({pickRounds:[{round:"demo-round",n:3}]});

  expect(await (await request(owner,api+"next")).json()).toMatchObject({item:{id:"demo-0",a:"אבג",gemini:"אבד",
    diff:[["replace",2,3,2,3]],slice:0,slices:2,sliceDone:0,sliceTotal:2,done:0,total:3}});
  const crop=await request(owner,api+"demo-1/crop");
  expect(crop.status).toBe(200);expect(crop.headers.get("cache-control")).toContain("no-store");
  expect(new TextDecoder().decode(await crop.arrayBuffer())).toBe("crop-two");
  for (const path of ["demo-hidden","demo-hidden/crop"]) expect((await request(owner,api+path)).status).toBe(404);
  expect((await request(owner,api+"demo-hidden/answer",{choice:"A"})).status).toBe(404);

  for (const bad of [{choice:"B"},{choice:"A",note:"x".repeat(1001)},{choice:"A",note:3}])
    expect((await request(owner,api+"demo-0/answer",bad)).status).toBe(400);
  expect((await request(owner,api+"demo-0/answer",{choice:"neither",note:" blurred "})).status).toBe(200);
  expect(await (await request(owner,api+"next")).json()).toMatchObject({item:{id:"demo-1",sliceDone:1,done:1}});
  expect((await request(owner,api+"demo-0/answer",{choice:"Gemini"})).status).toBe(200);
  expect(await (await request(owner,api+"demo-0")).json()).toMatchObject({item:{answer:{choice:"Gemini",note:""}}});
  expect((await request(owner,api+"demo-1/answer",{choice:"A"})).status).toBe(200);
  expect(await (await request(owner,api+"next")).json()).toMatchObject({item:{id:"demo-2",slice:1,sliceDone:0,sliceTotal:1,done:2}});
  expect((await request(owner,api+"demo-2/answer",{choice:"A"})).status).toBe(200);
  expect(await (await request(owner,api+"next")).json()).toEqual({item:null});
  expect(await (await request(owner,"/api/public-tasks")).json()).not.toHaveProperty("pickRounds");

  // A changed byte in storage is never served.
  const broken=tar.slice();broken[offsets[0]!]=0;
  await env.TRAIN_CAPTURE_MEDIA!.put(pickObject(tarSha),broken);
  expect((await request(owner,api+"demo-0/crop")).status).toBe(404);
  const rows=await env.DB.prepare("SELECT item_id,choice FROM pick_answers ORDER BY item_id").all();
  expect(rows.results).toEqual([{item_id:"demo-0",choice:"Gemini"},{item_id:"demo-1",choice:"A"},{item_id:"demo-2",choice:"A"}]);
});
