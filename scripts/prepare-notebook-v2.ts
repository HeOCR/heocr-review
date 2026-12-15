/** Check the private source projection and prepare only the independently admitted IDs. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { GenreChoice, NotebookPrompt } from "../src/shared/notebook";

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const decode = (bytes: Buffer) => new TextDecoder("utf-8",{fatal:true}).decode(bytes);
const token = /^[a-zA-Z0-9_-]{1,100}$/;
const clean = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);

type SourcePage = NotebookPrompt & {sha:string; work:string; rights:string};

export function verifySource(manifest: Buffer, units: Buffer) {
  const data = JSON.parse(decode(manifest));
  if (data?.schema !== "heocr.notebook_catalog.v2" || data.public !== true || data.split !== "TRAIN" ||
      !Array.isArray(data.genres) || data.genres.length !== 7 || !Array.isArray(data.pages) || data.pages.length < 6000) {
    throw Error("Expected a public TRAIN catalog with seven genres and at least 6,000 pages");
  }
  const genres: GenreChoice[] = data.genres;
  const names = new Set<string>();
  for (const {id,title} of genres) {
    if (!clean(id,100) || !token.test(id) || id === "mixed" || names.has(id) || !clean(title?.he,80) || !clean(title?.en,80)) {
      throw Error("Invalid or repeated genre");
    }
    names.add(id);
  }
  const projected = decode(units).split("\n");
  if (projected.pop() !== "" || projected.length !== data.pages.length) throw Error("Expected one unit per page");
  const seen = new Set<string>();
  let lineCount = 0;
  const pages = (data.pages as SourcePage[]).map((row,i) => {
    const { page_id, genre, title, author, lines, source } = row;
    if (!names.has(genre) || !clean(page_id,100) || seen.has(page_id) || !clean(title,400) || !clean(author,300) ||
        source?.rights !== "public-domain" || row.rights !== "PD" || source.work !== row.work ||
        !Array.isArray(lines) || lines.length < 30 || lines.length > 35 || !lines.every(line => clean(line,160)) ||
        sha(lines.join("\n")) !== row.sha || page_id !== "hw2-" + row.sha.slice(0,24)) {
      throw Error("Invalid, duplicate or non-PD catalog page");
    }
    const unit = JSON.parse(projected[i]!);
    if (unit?.id !== page_id || unit.genre !== genre || unit.source?.work_id !== row.work ||
        unit.source.rights !== "PD" || unit.source.edition !== source.edition || unit.source.location !== source.location ||
        !Array.isArray(unit.lines) || unit.lines.length !== lines.length ||
        !lines.every((line,j) => unit.lines[j]?.id === String(j+1) && unit.lines[j].text === line)) {
      throw Error("Catalog and final units differ");
    }
    seen.add(page_id);
    lineCount += lines.length;
    return {page_id,genre,title,author,lines,source};
  });
  return {genres,pages,lineCount,manifest_sha256:sha(manifest),units_sha256:sha(units)};
}

export function prepare(manifest: Buffer, units: Buffer, keep: Buffer, admission: Buffer, output: string) {
  const receipt = JSON.parse(decode(admission));
  if (receipt?.schema !== "heocr.notebook_admission.v2" || receipt.manifest_sha256 !== sha(manifest) ||
      receipt.units_sha256 !== sha(units) || receipt.keep_ids_sha256 !== sha(keep) ||
      receipt.origin !== "train_pd" || receipt.scope !== "writer_prompt_catalog_only" ||
      !/^[0-9a-f]{40}$/.test(receipt.source_commit ?? "")) throw Error("Expected the independent TRAIN prompt admission for these bytes");
  const ids = decode(keep).split("\n");
  if (ids.at(-1) === "") ids.pop();
  const allowed = new Set(ids);
  if (!ids.length || ids.length !== allowed.size || !ids.every(id => /^hw2-[a-f0-9]{24}$/.test(id))) {
    throw Error("Expected a nonempty keep list with unique page IDs");
  }
  const {genres,pages,manifest_sha256,units_sha256} = verifySource(manifest, units);
  const groups = new Map<string,NotebookPrompt[]>(genres.map(({id}) => [id,[]]));
  for (const page of pages) {
    if (allowed.delete(page.page_id)) groups.get(page.genre)!.push(page);
  }
  if (allowed.size) throw Error("Unknown ID in keep list");
  if ([...groups.values()].some(group => !group.length)) throw Error("Empty genre after admission");
  const root = join(output,"contributor-v1","notebook");
  mkdirSync(output,{recursive:true});
  // Never mix objects from a preceding, less restrictive roster into the upload tree.
  mkdirSync(join(output,"contributor-v1"));
  function save(dir:string, value:unknown, max:number) {
    const bytes = Buffer.from(JSON.stringify(value) + "\n");
    if (bytes.length > max) throw Error("Object exceeds Worker read limit");
    const pin = sha(bytes);
    mkdirSync(join(root,dir),{recursive:true});
    writeFileSync(join(root,dir,pin + ".json"),bytes,{flag:"wx",mode:0o600});
    return pin;
  }
  const blocks = [];
  for (const [genre, group] of groups) {
    for (let start = 0; start < group.length; start += 32) {
      const block = group.slice(start,start + 32);
      blocks.push({genre, ids:block.map(p => p.page_id), sha256:save("blocks",block,512*1024)});
    }
  }
  const roster_sha256 = sha([...ids].sort().join("\n")+"\n");
  const index_sha256 = save("indexes",{schema:"heocr.notebook_index.v2",manifest_sha256,split:"TRAIN",public:true,genres,blocks},2*1024*1024);
  const admission_sha256 = save("admissions",{schema:receipt.schema,scope:receipt.scope,origin:receipt.origin,
    source_commit:receipt.source_commit,manifest_sha256,units_sha256,keep_ids_sha256:sha(keep),roster_sha256,
    kept:ids.length,receipt_sha256:sha(admission),index_sha256},16*1024);
  return { manifest_sha256, index_sha256, admission_sha256, kept:ids.length,dropped:pages.length-ids.length,blocks:blocks.length };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [, , input, units, keep, receipt, output] = process.argv;
  if (!input || !units) throw Error("Expected catalog.json and final-units.jsonl");
  if (keep === "--check" && !receipt) {
    const {manifest_sha256,units_sha256,pages,lineCount} = verifySource(readFileSync(input),readFileSync(units));
    console.log(JSON.stringify({manifest_sha256,units_sha256,pages:pages.length,lines:lineCount}));
  } else {
    if (!keep || !receipt || !output) throw Error("Expected keep-ids.txt, admission.json and output directory");
    console.log(JSON.stringify(prepare(readFileSync(input),readFileSync(units),readFileSync(keep),readFileSync(receipt),output)));
  }
}
