import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { prepare, verifySource } from "../../scripts/prepare-notebook-v2";

const digest = (b:Buffer|string) => createHash("sha256").update(b).digest("hex");

it("checks final units and writes only independently retained pages, with a verifiable chain to every block", () => {
  const output = mkdtempSync(join(tmpdir(), "notebook-v2-"));
  try {
    const genres = Array.from({length:7},(_,i)=>({id:"genre"+i,title:{en:"Fixture "+i,he:"דוגמה "+i}}));
    const pages = Array.from({length:6000},(_,i)=>{
      const lines = Array.from({length:32},(_,j)=>"דוגמה "+i+" "+j);
      const sha = digest(lines.join("\n"));
      return {page_id:"hw2-"+sha.slice(0,24),sha,genre:genres[i%7]!.id,title:"ספר",author:"מחבר",
        lines,work:"fixture",rights:"PD",source:{rights:"public-domain",work:"fixture",edition:"a",location:"b"}};
    });
    const data = {schema:"heocr.notebook_catalog.v2",split:"TRAIN",public:true,genres,pages};
    const manifest = Buffer.from(JSON.stringify(data));
    const units = Buffer.from(pages.map(p=>JSON.stringify({id:p.page_id,genre:p.genre,
      lines:p.lines.map((text,j)=>({id:String(j+1),text})),source:{work_id:p.work,rights:"PD",edition:"a",location:"b"}})).join("\n")+"\n");
    const roster = pages.slice(1).map(p=>p.page_id).reverse();
    const keep = Buffer.from(roster.join("\n")+"\n");
    const admit = (k:Buffer) => Buffer.from(JSON.stringify({schema:"heocr.notebook_admission.v2",source_commit:"1".repeat(40),
      manifest_sha256:digest(manifest),units_sha256:digest(units),keep_ids_sha256:digest(k),origin:"train_pd",scope:"writer_prompt_catalog_only"}));
    const receipt = admit(keep);
    expect(() => prepare(manifest,units,Buffer.from(""),receipt,output)).toThrow(/admission/);
    expect(() => verifySource(manifest,Buffer.from(units.toString().replace("דוגמה","אחר")))).toThrow(/differ/);
    for (const bad of ["",roster[0]+"\n"+roster[0],"hw2-"+"a".repeat(24)]) {
      const bytes = Buffer.from(bad);
      expect(() => prepare(manifest,units,bytes,admit(bytes),output)).toThrow(/keep list/);
    }
    expect(existsSync(join(output,"contributor-v1"))).toBe(false);
    const result = prepare(manifest,units,keep,receipt,output);
    expect(result).toMatchObject({kept:5999,dropped:1});
    const read = (dir:string,pin:string) => {
      const raw = readFileSync(join(output,"contributor-v1","notebook",dir,pin+".json"));
      expect(digest(raw)).toBe(pin);
      return JSON.parse(raw.toString());
    };
    const binding = read("admissions",result.admission_sha256);
    expect(binding.receipt_sha256).toBe(digest(receipt));
    expect(binding.roster_sha256).toBe(digest(roster.sort().join("\n")+"\n"));
    const index = read("indexes",binding.index_sha256);
    expect(index.manifest_sha256).toBe(digest(manifest));
    const seen = new Set<string>();
    for (const {ids,sha256,genre} of index.blocks) {
      const block = read("blocks",sha256);
      expect(block.length).toBeLessThanOrEqual(32);
      expect(block.map((p:{page_id:string})=>p.page_id)).toEqual(ids);
      for (const p of block) {
        if (p.genre !== genre) throw Error("block mismatch");
        seen.add(p.page_id);
      }
    }
    expect(seen.has(pages[0]!.page_id)).toBe(false);
    expect([...seen].sort()).toEqual(roster);
  } finally {
    rmSync(output,{recursive:true});
  }
});
