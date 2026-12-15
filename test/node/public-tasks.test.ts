import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it } from "vitest";
import { prepareTasks } from "../../scripts/import-public-tasks";

const sha=(data:Buffer|string)=>createHash("sha256").update(data).digest("hex");
it("binds each image, origin and task to the exact independently pinned TRAIN manifest",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"public-stream-"));
  try {
    mkdirSync(join(dir,"images"));
    const ids:string[]=[];
    for (const background of ["black","white","blue"]) {
      const bytes=await sharp({create:{width:16,height:16,channels:3,background}}).png().toBuffer();
      const id=sha(bytes);
      ids.push(id);
      writeFileSync(join(dir,"images",id+".png"),bytes);
    }
    const session_id="invented",origin="synthetic";
    const manifest={schema:"heocr.public_tasks.v1",session_id,split:"train",privacy:"no_identities",source:"invented",items:[
      {kind:"pair",origin,images:ids.slice(0,2)},
      {kind:"verify",origin,images:ids.slice(2),prompt:"מילה",gold:"yes"},
    ]};
    const proof={schema:"heocr.public_round_admission.v1",session_id,manifest_sha256:sha(JSON.stringify(manifest)),
      items:Object.fromEntries(ids.map(id=>[id,{sha256:id,origin}]))};
    const prepare=()=>{
      const body=JSON.stringify(manifest),receipt=JSON.stringify(proof),path=join(dir,"admission.json");
      writeFileSync(join(dir,"manifest.json"),body);
      writeFileSync(path,receipt);
      return prepareTasks(dir,sha(body),path,sha(receipt));
    };
    const ok=await prepare();
    expect(ok.controls).toBe(1);
    expect(ok.statements.join("")).not.toContain("public=1");
    manifest.split="dev";
    proof.manifest_sha256=sha(JSON.stringify(manifest));
    await expect(prepare()).rejects.toThrow("TRAIN");
    manifest.split="test";
    proof.manifest_sha256=sha(JSON.stringify(manifest));
    await expect(prepare()).rejects.toThrow("TRAIN");
    manifest.split="train";
    await expect(prepare()).rejects.toThrow("TRAIN");
    proof.manifest_sha256=sha(JSON.stringify(manifest));
    const control=manifest.items[1]!;
    manifest.items[1]=Object.assign({},control,{split:"dev"});
    proof.manifest_sha256=sha(JSON.stringify(manifest));
    await expect(prepare()).rejects.toThrow("TRAIN");
    manifest.items[1]=control;
    proof.manifest_sha256=sha(JSON.stringify(manifest));
    proof.items[ids[0]!]!.origin="train_pd";
    await expect(prepare()).rejects.toThrow("per-image");
    proof.items[ids[0]!]!.origin="synthetic";
    writeFileSync(join(dir,"images",ids[2]+".png"),"changed");
    await expect(prepare()).rejects.toThrow("digest");
  } finally { rmSync(dir,{recursive:true}); }
});
