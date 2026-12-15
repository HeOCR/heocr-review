/** Prepare content-addressed R2 blocks locally. No credential, network or publication step. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { GenreChoice, NotebookPrompt } from "../src/shared/notebook";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const token = /^[a-zA-Z0-9_-]{1,100}$/;
const clean = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);

export function prepare(manifest: Buffer, admission: Buffer, output: string) {
  const manifest_sha256 = sha(manifest);
  const receipt = JSON.parse(admission.toString("utf8"));
  if (receipt?.schema !== "heocr.notebook_admission.v2" || receipt.manifest_sha256 !== manifest_sha256 ||
      receipt.origin !== "train_pd" || receipt.scope !== "writer_prompt_catalog_only" ||
      !/^[0-9a-f]{40}$/.test(receipt.source_commit ?? "")) throw Error("Expected the independent TRAIN prompt admission for these bytes");
  const data = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(manifest));
  if (data?.schema !== "heocr.notebook_catalog.v2" || data.public !== true || data.split !== "TRAIN" ||
      !Array.isArray(data.genres) || data.genres.length !== 7 || !Array.isArray(data.pages) || data.pages.length < 6000) {
    throw Error("Expected a public TRAIN catalog with seven genres and at least 6,000 pages");
  }
  const genres: GenreChoice[] = data.genres;
  const groups = new Map<string, NotebookPrompt[]>();
  for (const {id,title} of genres) {
    if (!clean(id,100) || !token.test(id) || id === "mixed" || groups.has(id) || !clean(title?.he,80) || !clean(title?.en,80)) {
      throw Error("Invalid or repeated genre");
    }
    groups.set(id, []);
  }
  const seen = new Set<string>();
  for (const row of data.pages as NotebookPrompt[]) {
    const { page_id, genre, title, author, lines, source } = row;
    const group = groups.get(genre);
    if (!group || !clean(page_id,100) || !token.test(page_id) || seen.has(page_id) || !clean(title,400) || !clean(author,300) ||
        source?.rights !== "public-domain" || !Array.isArray(lines) || lines.length < 30 || lines.length > 40 ||
        !lines.every(line => clean(line,160))) throw Error("Invalid, duplicate or non-PD catalog page");
    seen.add(page_id);
    group.push({ page_id, genre, title, author, lines, source });
  }
  if ([...groups.values()].some(group => !group.length)) throw Error("Empty genre");
  const root = join(output,"contributor-v1","notebook");
  function save(dir:string, value:unknown, max:number) {
    const bytes = Buffer.from(JSON.stringify(value) + "\n");
    if (bytes.length > max) throw Error("Object exceeds Worker read limit");
    const pin = sha(bytes);
    mkdirSync(join(root,dir),{recursive:true});
    writeFileSync(join(root,dir,pin + ".json"),bytes,{flag:"wx"});
    return pin;
  }
  const blocks = [];
  for (const [genre, group] of groups) {
    for (let start = 0; start < group.length; start += 32) {
      const pages = group.slice(start,start + 32);
      blocks.push({genre, ids:pages.map(p => p.page_id), sha256:save("blocks",pages,512*1024)});
    }
  }
  const index_sha256 = save("indexes",{schema:"heocr.notebook_index.v2",manifest_sha256,split:"TRAIN",public:true,genres,blocks},2*1024*1024);
  const admission_sha256 = save("admissions",{...receipt,receipt_sha256:sha(admission),index_sha256},16*1024);
  return { manifest_sha256, index_sha256, admission_sha256, pages:seen.size, blocks:blocks.length };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [, , input, receipt, output] = process.argv;
  if (!input || !receipt || !output) throw Error("usage: tsx scripts/prepare-notebook-v2.ts catalog.json admission.json output");
  console.log(JSON.stringify(prepare(readFileSync(input), readFileSync(receipt), output)));
}
