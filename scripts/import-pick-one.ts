/**
 * Owner-only pick-one slices: verify the package index pin, every slice tar and every crop, then store each tar
 * privately in TRAIN_CAPTURE_MEDIA (one object per slice, range-read by the Worker) and activate its items.
 * npx tsx scripts/import-pick-one.ts --bundle DIR --package-sha256 SHA --round ROUND [--slices 0-20] [--dry-run]
 *   [--target production --yes-production]
 */
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {PICK_CHOICES,PICK_ITEM,PICK_ROUND,pickObject,validSpans} from "../src/shared/pick-one";
import {parseArgs,str,target,type Target} from "./lib/args";
import {assertOpenSource} from "./lib/guard";
import {lit} from "./lib/sql";
import {budget,openPath} from "./lib/synth-realism-import";
import {d1File,d1Query,targetFlags,wrangler} from "./lib/wrangler";

const sha=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
const HEX=/^[0-9a-f]{64}$/;

export interface TarEntry {name:string; offset:number; size:number}
/** Plain ustar members only. Anything else (links, PAX or GNU long names) is refused. */
export function tarEntries(tar:Uint8Array):TarEntry[] {
  const out:TarEntry[]=[], text=(a:number,b:number)=>Buffer.from(tar.subarray(a,b)).toString("utf8").replace(/\0.*$/s,"");
  for (let at=0; at+512<=tar.length;) {
    const header=tar.subarray(at,at+512);
    if (header.every(b=>b===0)) return out;
    const type=String.fromCharCode(header[156]!);
    if (type!=="0" && type!=="\0") throw new Error("unsupported tar member type "+JSON.stringify(type));
    const prefix=text(at+345,at+500), name=(prefix?prefix+"/":"")+text(at,at+100);
    const size=parseInt(text(at+124,at+136).trim()||"0",8);
    if (!Number.isSafeInteger(size) || size<0 || at+512+size>tar.length) throw new Error("bad tar size");
    out.push({name,offset:at+512,size});
    at+=512+Math.ceil(size/512)*512;
  }
  throw new Error("tar has no end marker");
}

interface Slice {slice:string; tar:string; sha256:string; size:number; items:number; first_item:string; last_item:string}
export interface Prepared {slice:number; tar:string; sha256:string; size:number; statements:string[]; items:number}

export function prepareSlice(dir:string,entry:Slice,round:string,pkg:string,seen:Set<string>):Prepared {
  const m=/^slice-(\d{2,3})$/.exec(entry.slice);
  if (!m || entry.tar!==entry.slice+".tar" || !HEX.test(entry.sha256)) throw new Error("bad index entry "+entry.slice);
  const n=Number(m[1]), path=join(dir,entry.tar);
  if (statSync(path).size!==entry.size) throw new Error(entry.tar+" size differs from the index");
  const tar=new Uint8Array(readFileSync(path));
  if (sha(tar)!==entry.sha256) throw new Error(entry.tar+" sha256 differs from the index");
  const members=new Map(tarEntries(tar).map(e=>[e.name,e]));
  const jsonl=members.get(entry.slice+".jsonl");
  if (!jsonl) throw new Error("missing "+entry.slice+".jsonl");
  const lines=Buffer.from(tar.subarray(jsonl.offset,jsonl.offset+jsonl.size)).toString("utf8").split("\n").filter(Boolean);
  const statements=[`INSERT INTO pick_slices(round,slice,tar_sha256,tar_size,package_sha256,items,active)
    VALUES (${[round,n,entry.sha256,entry.size,pkg,lines.length].map(lit).join(",")},0);`];
  lines.forEach((line,ord)=>{
    const it=JSON.parse(line);
    const id=it.item_id, crop=members.get(it.crop);
    if (typeof id!=="string" || !PICK_ITEM.test(id) || seen.has(id)) throw new Error("bad or repeated item id "+id);
    seen.add(id);
    if (!HEX.test(it.crop_sha256) || it.crop!=="crops/"+it.crop_sha256+".png" || !crop || crop.size<1 || crop.size>4*1024*1024 ||
        sha(tar.subarray(crop.offset,crop.offset+crop.size))!==it.crop_sha256) throw new Error("crop check failed for "+id);
    const a=it.display_a, g=it.display_gemini;
    if (typeof a!=="string" || typeof g!=="string" || !a.length || !g.length || [...a].length>2000 || [...g].length>2000 ||
        !validSpans(it.diff,a,g)) throw new Error("bad readings or diff for "+id);
    if (JSON.stringify(it.choices)!==JSON.stringify(PICK_CHOICES) || typeof it.line_id!=="string" || !it.line_id ||
        typeof it.type!=="string" || typeof it.category!=="string" ||
        !Array.isArray(it.letter_pairs) || !it.letter_pairs.every((p:unknown)=>typeof p==="string")) throw new Error("bad fields for "+id);
    statements.push(`INSERT INTO pick_items(id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs)
      VALUES (${[id,round,n,ord,it.line_id,it.crop_sha256,crop.offset,crop.size,a,g,JSON.stringify(it.diff),it.type,it.category,
        JSON.stringify(it.letter_pairs)].map(lit).join(",")});`);
  });
  if (lines.length!==entry.items || JSON.parse(lines[0]!).item_id!==entry.first_item || JSON.parse(lines.at(-1)!).item_id!==entry.last_item)
    throw new Error(entry.slice+" items differ from the index");
  return {slice:n,tar:path,sha256:entry.sha256,size:entry.size,statements,items:lines.length};
}

export function prepare(dir:string,pkg:string,round:string,range?:string) {
  const root=openPath(dir);
  assertOpenSource(root);
  if (!HEX.test(pkg) || !PICK_ROUND.test(round)) throw new Error("--package-sha256 and --round are required");
  const raw=readFileSync(join(root,"index.json"));
  if (sha(raw)!==pkg) throw new Error("index.json does not match --package-sha256");
  const index=JSON.parse(raw.toString("utf8")) as {slices:Slice[]};
  const [lo,hi]=(range??`0-${index.slices.length-1}`).split("-").map(Number);
  if (!Number.isInteger(lo) || !Number.isInteger(hi ?? lo)) throw new Error("--slices is N or N-M");
  const seen=new Set<string>(), within=(e:Slice)=>{ const n=Number(e.slice.replace(/^slice-/,"")); return n>=lo! && n<=(hi??lo)!; };
  return index.slices.filter(within).map(e=>prepareSlice(root,e,round,pkg,seen));
}

async function store(t:Target,round:string,p:Prepared) {
  const opts={remote:t==="production",quiet:true};
  const existing=d1Query<{tar_sha256:string;active:number}>(t,
    `SELECT tar_sha256,active FROM pick_slices WHERE round=${lit(round)} AND slice=${p.slice}`)[0]?.[0];
  if (existing) {
    if (existing.tar_sha256!==p.sha256) throw new Error(`slice ${p.slice} already imported with another tar`);
    if (existing.active) return console.log(`slice ${p.slice}: already active`);
  }
  const tmp=mkdtempSync(join(tmpdir(),"pick-one-"));
  try {
    const key="heocr-review-train-captures/"+pickObject(p.sha256), back=join(tmp,"verify");
    wrangler(["r2","object","put",key,"--file",p.tar,"--content-type","application/x-tar",...targetFlags(t)],opts);
    wrangler(["r2","object","get",key,"--file",back,...targetFlags(t)],opts);
    if (sha(readFileSync(back))!==p.sha256) throw new Error(`slice ${p.slice}: private readback failed`);
    const sql=join(tmp,"slice.sql");
    const body=(existing?[]:p.statements).join("\n")+
      `\nUPDATE pick_slices SET active=1 WHERE round=${lit(round)} AND slice=${p.slice} AND tar_sha256=${lit(p.sha256)};`;
    writeFileSync(sql,body,{mode:0o600});
    d1File(t,sql);
    const n=d1Query<{n:number}>(t,`SELECT count(*) n FROM pick_items i JOIN pick_slices s ON s.round=i.round AND s.slice=i.slice
      WHERE s.active=1 AND i.round=${lit(round)} AND i.slice=${p.slice}`)[0]?.[0]?.n;
    if (n!==p.items) throw new Error(`slice ${p.slice}: ${n} active items, expected ${p.items}`);
    console.log(`slice ${p.slice}: ${n} items active`);
  } finally { rmSync(tmp,{recursive:true}); }
}

async function main() {
  const {flags}=parseArgs(process.argv.slice(2)),t=target(flags);
  const round=str(flags,"round"), slices=prepare(str(flags,"bundle"),str(flags,"package-sha256"),round,
    typeof flags.slices==="string"?flags.slices:undefined);
  console.log({round,slices:slices.map(s=>s.slice),items:slices.reduce((n,s)=>n+s.items,0)});
  if (flags["dry-run"]===true) return;
  await budget(t,slices.reduce((n,s)=>n+s.statements.length*3,0));
  for (const p of slices) await store(t,round,p);
}
if (process.argv[1] && resolve(process.argv[1])===resolve(import.meta.filename))
  main().catch(e=>{console.error("pick-one import failed:",e instanceof Error?e.message.slice(0,500):"error");process.exitCode=1;});
