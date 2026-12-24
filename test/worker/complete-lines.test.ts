import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";
import { lineObject, frame, perspective, projectBox, projectedRevision, rectification, revision, type Quad } from "../../src/shared/complete-lines";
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
it("maps a skewed crop and its interior lines to full page pixels without drift",()=>{
  const q:Quad=[[70,15],[340,45],[385,585],[12,553]];
  const map=perspective(q),transform=rectification(q);
  const {width,height}=transform;
  const box:Quad=[map(.1,.3),map(.8,.3),map(.8,.4),map(.1,.4)];
  const projected=projectBox(transform,box)!;
  for(const [i,[u,v]] of [[.1,.3],[.8,.3],[.8,.4],[.1,.4]].entries()){
    expect(projected[i]![0]).toBeCloseTo(u!*width,7);
    expect(projected[i]![1]).toBeCloseTo(v!*height,7);
  }
  expect(projectedRevision(answer).boxes).toEqual([line.box]);
  expect(projectBox(rectification([[100,100],[200,100],[300,200],[0,200]]),frame(300,200))).toBeNull();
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
  const adjusted={...answer,corners:[[10,5],[370,20],[390,590],[10,580]] as Quad};
  expect((await request(owner,path+"/answer",{...adjusted,countConfirmed:true,rectification:{}})).status).toBe(400);
  expect((await request(owner,path+"/answer",{...adjusted,countConfirmed:true})).status).toBe(200);
  const saved=await env.DB.prepare("SELECT revision,rectification FROM line_answers WHERE page_id=?").bind(id)
    .first<{revision:string;rectification:string}>();
  expect(JSON.parse(saved!.revision)).toEqual(adjusted);
  expect(JSON.parse(saved!.rectification)).toEqual(projectedRevision(adjusted));
  expect((await request(owner,path+"/answer",answer)).status).toBe(404);
  expect(await env.DB.prepare("SELECT owner,licence,consent_version FROM line_answers WHERE page_id=?").bind(id).first())
    .toEqual({owner:1,licence:"CC0-1.0",consent_version:OPEN_CONSENT_VERSION});
});

it("accepts the same page sent again after a lost reply, and keeps the first answer when the text differs",async()=>{
  const c=new Client();
  const who=await c.signIn("lost-reply");
  const post=(path:string,body:object)=>handle(new Request(origin+path,{method:"POST",body:JSON.stringify(body),
    headers:{cookie:c.cookie,origin,"content-type":"application/json"}}),{...env,RATERS_HW_ONLY:"1",OPEN_CONTRIBUTION_ENABLED:"1"},exec);
  expect((await post("/api/me/open-consent",opt)).status).toBe(200);
  const raw=JSON.stringify({corners,lines:[]}),pin=await hash(raw);
  await env.TRAIN_CAPTURE_MEDIA!.put(lineObject(pin),raw);
  const add=async(name:string)=>{
    const id=await hash(name);
    await env.DB.prepare(`INSERT INTO line_pages
      (id,split,stream,handwriting,rights,screened,manifest_sha256,admission_sha256,extraction_sha256,width,height,original_count,active)
      VALUES (?,'train','public',0,'pd',1,?,?,?,400,600,0,1)`).bind(id,pin,pin,pin).run();
    return api+"public/"+id+"/answer";
  };
  const page=await add("invented page");
  expect((await post(page,answer)).status).toBe(200);
  const again=await post(page,answer);
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ok:true});
  expect((await post(page,{...answer,lines:[{...line,text:"טקסט אחר"}]})).status).toBe(404);
  // Two copies of one request at the same time.
  const twice=await add("another invented page");
  expect((await Promise.all([post(twice,answer),post(twice,answer)])).map(r=>r.status)).toEqual([200,200]);
  const {results}=await env.DB.prepare("SELECT revision FROM line_answers WHERE reviewer_id=?").bind(who).all<{revision:string}>();
  expect(results.map(r=>JSON.parse(r.revision))).toEqual([answer,answer]);
});

it("offers a completed page again only once every page of the stream was completed",async()=>{
  await env.DB.prepare("UPDATE line_pages SET active=0").run();
  const raw=JSON.stringify({corners,lines:[]}),pin=await hash(raw);
  await env.TRAIN_CAPTURE_MEDIA!.put(lineObject(pin),raw);
  for (const n of [1,2,3]) await env.DB.prepare(`INSERT INTO line_pages
    (id,split,stream,handwriting,rights,screened,manifest_sha256,admission_sha256,extraction_sha256,width,height,original_count,active)
    VALUES (?,'train','public',0,'pd',1,?,?,?,400,600,0,1)`).bind(await hash("first pass "+n),pin,pin,pin).run();
  const people=await Promise.all(["one","two"].map(async name=>{
    const c=new Client(); await c.signIn("pages-"+name);
    const ask=(path:string,body?:object)=>handle(new Request(origin+path,{method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,
      headers:{cookie:c.cookie,origin,"content-type":"application/json"}}),{...env,RATERS_HW_ONLY:"1",OPEN_CONTRIBUTION_ENABLED:"1"},exec);
    expect((await ask("/api/me/open-consent",opt)).status).toBe(200);
    return {next:async()=>(await (await ask(api+"public/next")).json<{page:{id:string}|null}>()).page?.id,
      send:async(id:string)=>(await ask(api+"public/"+id+"/answer",answer)).status,
      left:async()=>(await (await ask("/api/public-tasks")).json<{publicPages?:number}>()).publicPages};
  }));
  const [a,b]=people as [typeof people[0],typeof people[0]];
  const first=(await a.next())!;
  expect(await a.next()).toBe(first);
  expect(await a.send(first)).toBe(200);
  expect(await b.left()).toBe(2);
  const second=(await b.next())!;
  expect(second).not.toBe(first);
  const third=(await a.next())!;
  expect(third).not.toBe(first);
  expect(await b.send(second)).toBe(200);
  // A page opened before someone else completed it is still saved.
  if (third===second) expect(await a.send(third)).toBe(200);
  const last=(await a.next())!;
  expect([first,second]).not.toContain(last);
  expect(await a.send(last)).toBe(200);
  expect([first,last]).toContain(await b.next());
});
