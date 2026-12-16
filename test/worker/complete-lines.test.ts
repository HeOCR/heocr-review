import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";
import { lineObject, frame, perspective, revision } from "../../src/shared/complete-lines";
import { hash } from "../../src/worker/contributor/config";
import { handle } from "../../src/worker/index";
import { Client } from "./helpers";

const api="/api/complete-lines/",origin="http://localhost";
const exec={waitUntil(){}} as unknown as ExecutionContext;
const opt={version:OPEN_CONSENT_VERSION,language:"he",copySha256:openConsentHash("he"),accept:true};
const corners=frame(400,600);
const line={source:null,box:frame(150,35),text:"טקסט"};
const answer={corners,lines:[line]};
it("validates page geometry, associates old lines only once, maps every corner",()=>{
  const q=frame(400,600);q[0]=[32,16];q[2]=[358,540];
  const map=perspective(q);
  for (const [i,p] of frame(1,1).entries()) {
    const actual=map(...p);
    expect(actual[0]).toBeCloseTo(q[i]![0]);expect(actual[1]).toBeCloseTo(q[i]![1]);
  }
  expect(revision(answer,400,600,0)).toBe(true);
  for(const bad of [{...answer,corners:[q[0],q[2],q[1],q[3]]},{...answer,meta:"x"},
    {corners,lines:[{...line,text:" "}]},{corners,lines:[{...line,box:frame(500,30)}]},
    {corners,lines:[{...line,source:0},{...line,source:0}]}])expect(revision(bad,400,600,1)).toBe(false);
});
it("uses the owner account, not the admin role, for discovery, bytes and CC0 answers",async()=>{
  const admin=new Client(),owner=new Client(),guest=new Client();
  const a=await admin.signIn("other-admin"),o=await owner.signIn("private-owner");
  await env.DB.prepare("INSERT INTO review_owner_accounts(reviewer_id) VALUES (?)").bind(o).run();
  const request=(c:Client,path:string,body?:object)=>handle(new Request(origin+path,{
    method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,
    headers:{cookie:c.cookie,origin,"content-type":"application/json"}}),
    {...env,RATERS_HW_ONLY:"1",OPEN_CONTRIBUTION_ENABLED:"1",ADMIN_REVIEWER_IDS:a+","+o,RESTRICTED_REFERENCE_REVIEWER_ID:o},exec);
  const raw=JSON.stringify({corners,lines:[]}),pin=await hash(raw);
  await env.TRAIN_CAPTURE_MEDIA!.put(lineObject(pin),raw);
  const make=async (stream:string,hw:number,split="train",screened=1)=>{
    const bytes=stream+hw+split+screened,id=await hash(bytes);
    await env.TRAIN_CAPTURE_MEDIA!.put(lineObject(id),bytes);
    await env.DB.prepare(`INSERT INTO line_pages
      (id,split,stream,handwriting,rights,screened,manifest_sha256,admission_sha256,extraction_sha256,width,height,original_count,active)
      VALUES (?,?,?,?,?,?,?,?,?,400,600,0,1)`).bind(id,split,stream,hw,stream==="owner"?"private-train":"pd",screened,pin,pin,pin).run();
    return id;
  };
  await expect(make("owner",0,"dev")).rejects.toThrow();
  await expect(make("public",0,"train",0)).rejects.toThrow();
  const id=await make("owner",1);
  await make("public",0);const first=await make("public",1);
  expect((await request(guest,api+"public/next")).status).toBe(401);
  expect((await request(owner,api+"owner/next")).status).toBe(404);
  for(const c of [owner,admin])expect((await request(c,"/api/me/open-consent",opt)).status).toBe(200);
  expect(await (await request(admin,"/api/public-tasks")).json()).not.toHaveProperty("privatePages");
  expect(await (await request(owner,"/api/public-tasks")).json()).toMatchObject({privatePages:1,publicPages:2});
  expect(await (await request(admin,api+"public/next")).json()).toMatchObject({page:{id:first}});
  for(const route of ["owner/next","owner/"+id+"/image","public/"+id+"/image"])
    expect((await request(admin,api+route)).status).toBe(404);
  const path=api+"owner/"+id;
  expect((await request(admin,path+"/answer",answer)).status).toBe(404);
  await env.DB.prepare("UPDATE line_pages SET hints=? WHERE id=?").bind(JSON.stringify({expected:1,sources:[],checkCount:true}),id).run();
  expect((await request(owner,path+"/answer",answer)).status).toBe(400);
  await env.DB.prepare("UPDATE line_pages SET hints=json_set(hints,'$.recapture',json('true')) WHERE id=?").bind(id).run();
  expect((await request(owner,path+"/answer",{...answer,countConfirmed:true})).status).toBe(409);
  await env.DB.prepare("UPDATE line_pages SET hints=json_remove(hints,'$.recapture') WHERE id=?").bind(id).run();
  const image=await request(owner,path+"/image");
  expect(image.status).toBe(200);expect(image.headers.get("cache-control")).toContain("no-store");
  expect((await request(owner,path+"/answer",{...answer,corners:[],countConfirmed:true})).status).toBe(400);
  expect((await request(owner,path+"/answer",{...answer,countConfirmed:true})).status).toBe(200);
  expect((await request(owner,path+"/answer",answer)).status).toBe(404);
  expect(await env.DB.prepare("SELECT owner,licence,consent_version FROM line_answers WHERE page_id=?").bind(id).first())
    .toEqual({owner:1,licence:"CC0-1.0",consent_version:OPEN_CONSENT_VERSION});
});
