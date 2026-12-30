import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { handle } from "../../src/worker/index";
import { Client } from "./helpers";

const api="/api/public-tasks/";
function request(path:string, cookie="", enabled=true) {
  return handle(new Request("http://localhost"+api+path,{headers:{cookie}}),
    {...env,OPEN_CONTRIBUTION_ENABLED:enabled?"1":"0",RATERS_HW_ONLY:"1"},{} as ExecutionContext);
}

it("permanently excludes the five examples on both paths, including after reopening",async()=>{
  const db=env.DB;
  const {results}=await db.prepare("SELECT item,image_sha256 FROM retired_trial_checks ORDER BY ordinal")
    .all<{item:string;image_sha256:string}>();
  expect(new Set(results.map(r=>r.item)).size).toBe(5);
  const round="print-excerpts-train-01";
  const manifest="500fa348a9b2bec5d2bda77bcc70480cf35dacfbf5785381077ea1e141b65702";
  const receipt="e501299e7b9f4d95be82eb727ad339e78ab4e36d74adfb8cd5ee526075ea1b68";
  const key="e".repeat(64);
  const ordinary="9".repeat(64);
  await db.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total,public) VALUES(?,?,?,6,0)")
    .bind(round,manifest,key).run();
  for (const item of [...results.map(r=>r.item),ordinary]) {
    await db.prepare(`INSERT INTO public_task_items(id,round_id,kind,origin,media,prompt,gold)
      VALUES(?,?,'verify','train_pd',?,'דוגמה','yes')`)
      .bind(item,round,JSON.stringify([{sha256:key,offset:0,length:3}])).run();
  }
  expect((await request("trial")).status).toBe(404);
  await db.prepare("UPDATE public_task_rounds SET admission_sha256=?,public=1 WHERE id=?").bind(receipt,round).run();
  for (let pass=0;pass<2;pass++) {
    for (const view of ["admitted_task_due","public_task_due"]) {
      const open=await db.prepare(`SELECT id FROM ${view} WHERE round_id=?`).bind(round).all();
      expect(open.results).toEqual([{id:ordinary}]);
    }
    await db.prepare("UPDATE public_task_rounds SET public=0 WHERE id=?").bind(round).run();
    expect((await request("trial")).status).toBe(404);
    await db.prepare("UPDATE public_task_rounds SET public=1 WHERE id=?").bind(round).run();
  }
  // Neither changed image hashes nor a caller-selected id can reveal other items.
  expect((await request("trial")).status).toBe(404);
  expect((await request("trial?item="+ordinary)).status).toBe(404);
  expect((await request("trial","",false)).status).toBe(404);
  expect(await db.prepare("SELECT count(*) AS n FROM public_task_items WHERE round_id=? AND gold='yes'").bind(round).first("n")).toBe(6);
});

it("counts a public line once, excluding checks, skips, dropped raters and closed rounds",async()=>{
  const db=env.DB;
  expect((await request("progress")).status).toBe(401);
  const c=new Client(),id=await c.signIn("progress-reader");
  const d=new Client(),other=await d.signIn("another-reader");
  const total=async()=> (await (await request("progress",c.cookie)).json<{lines:number}>()).lines;
  const start=await total();
  await db.prepare(`INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total)
    VALUES('line-progress',?,?,3)`).bind("4".repeat(64),"5".repeat(64)).run();
  for (const [item,gold] of [["one",null],["two",null],["check","yes"]] as const)
    await db.prepare(`INSERT INTO public_task_items(id,round_id,kind,media,prompt,gold)
      VALUES(?,'line-progress','verify','[]','דוגמה',?)`).bind(item,gold).run();
  await db.prepare("UPDATE public_task_rounds SET admission_sha256=? WHERE id='line-progress'").bind("6".repeat(64)).run();
  const vote=(item:string,rater:string,answer:string|null)=>db.prepare(
    "INSERT INTO public_task_votes(item,rater_id,answer,answered_at) VALUES(?,?,?,1)").bind(item,rater,answer).run();
  await vote("one",id,"yes"); await vote("one",other,"no");
  await vote("two",id,null); await vote("check",id,"yes");
  expect(await total()).toBe(start+1);
  await vote("two",other,"yes");
  expect(await total()).toBe(start+2);
  await db.prepare("INSERT INTO hw_rater_drops VALUES(?,1)").bind(other).run();
  expect(await total()).toBe(start+1);
  await db.prepare("UPDATE public_task_rounds SET public=0 WHERE id='line-progress'").run();
  expect(await total()).toBe(start);
});

it("counts distinct reading lines only in active public slices, without controls or unsure answers",async()=>{
  const db=env.DB;
  const c=new Client(),id=await c.signIn("progress-choices");
  const total=async()=> (await (await request("progress",c.cookie)).json<{lines:number}>()).lines;
  const start=await total(),sha="7".repeat(64);
  await db.prepare("INSERT INTO pick_rounds(round,public,credit_he,credit_en,kind) VALUES('examples',1,'a','a','choose')").run();
  await db.prepare("INSERT INTO pick_slices(round,slice,tar_sha256,tar_size,package_sha256,items,active) VALUES('examples',0,?,4,?,4,1)")
    .bind(sha,sha).run();
  for (const [ord,line] of ["one","one","two","three"].entries()) {
    const item="example-"+ord;
    await db.prepare(`INSERT INTO pick_items(id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,
      reading_a,reading_gemini,diff,type,category,letter_pairs,source_url,gold)
      VALUES(?,'examples',0,?,?,?,0,1,'a','b','[]','x','x','[]','https://archive.org/example',?)`)
      .bind(item,ord,line,sha,ord===3?"o1":null).run();
    await db.prepare("INSERT INTO pick_answers(item_id,reviewer_id,choice,answered_at,owner) VALUES(?,?,?,'now',0)")
      .bind(item,id,ord===2?"unsure":"o1").run();
  }
  expect(await total()).toBe(start+1);
  await db.prepare("UPDATE pick_rounds SET public=0 WHERE round='examples'").run();
  expect(await total()).toBe(start);
});
