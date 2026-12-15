import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { prepare } from "../../scripts/prepare-notebook-v2";

const digest = (b:Buffer) => createHash("sha256").update(b).digest("hex");

it("prepares an entire fixture catalog with a verifiable path from admission to every page", () => {
  const output = mkdtempSync(join(tmpdir(), "notebook-v2-"));
  try {
    const genres = Array.from({length:7},(_,i)=>({id:"genre"+i,title:{en:"Fixture "+i,he:"דוגמה "+i}}));
    const pages = Array.from({length:6000},(_,i)=>({page_id:"fixture-"+i,genre:genres[i%7]!.id,title:"ספר",author:"מחבר",
      lines:Array.from({length:32},(_,j)=>"דוגמה "+i+" "+j),source:{rights:"public-domain"}}));
    const data = {schema:"heocr.notebook_catalog.v2",split:"TRAIN",public:true,genres,pages};
    const manifest = Buffer.from(JSON.stringify(data));
    const admit = (b:Buffer) => Buffer.from(JSON.stringify({schema:"heocr.notebook_admission.v2",source_commit:"1".repeat(40),
      manifest_sha256:digest(b),origin:"train_pd",scope:"writer_prompt_catalog_only"}));
    const receipt = admit(manifest);
    expect(() => prepare(Buffer.from("unadmitted"),receipt,output)).toThrow(/admission/);
    const repeated = Buffer.from(JSON.stringify({...data,pages:[...pages,pages[0]]}));
    expect(() => prepare(repeated,admit(repeated),output)).toThrow(/duplicate/);
    const result = prepare(manifest,receipt,output);
    expect(result.pages).toBe(6000);
    const read = (dir:string,pin:string) => {
      const raw = readFileSync(join(output,"contributor-v1","notebook",dir,pin+".json"));
      expect(digest(raw)).toBe(pin);
      return JSON.parse(raw.toString());
    };
    const binding = read("admissions",result.admission_sha256);
    expect(binding.receipt_sha256).toBe(digest(receipt));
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
    expect(seen.size).toBe(6000);
  } finally {
    rmSync(output,{recursive:true});
  }
});
