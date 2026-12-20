/**
 * Pick-one slices: verify the package index pin, every slice tar and every crop, then store each tar privately in
 * TRAIN_CAPTURE_MEDIA (one object per slice, range-read by the Worker) and activate its items.
 * Lines the owner has already answered in any round are skipped, so his answers stay his. So are lines live in another
 * active round (other than the one superseded): no line is ever offered twice.
 * --public --credit pby opens the round to volunteers (each item needs an archive.org or Wikimedia Commons scan_url; --credit commons for Commons); --dash-rule shows the
 * dash/maqaf rule; --supersede OLD_ROUND retires OLD_ROUND's items the owner has not answered once the new round is active.
 * --confirm imports a confirm-mark round: each item has one reading (display_gemini equal to display_a), choices
 * correct/wrong/unsure, and diff spans that cover only the uncertain marks. --type imports a type-the-line round: the
 * best reading as display_a (display_gemini the same), choices submit/unreadable/not_one_line, and optional diff spans
 * (same offsets on both sides) for its doubtful parts.
 * --choose imports a Pick 1 of 4 round: each item has candidates (3-4 strings), work_id, optional context and gold (0-based index or
 * "neither", about 10% of items), and --exclude-works FILE (work_ids of DEV/TEST works, one per line) is required: an item from one is refused.
 * npx tsx scripts/import-pick-one.ts --bundle DIR --package-sha256 SHA --round ROUND [--slices 0-20] [--dry-run]
 *   [--public --credit pby] [--dash-rule | --confirm | --type] [--supersede OLD_ROUND] [--target production --yes-production]
 */
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {CONFIRM_CHOICES,PICK_CHOICES,PICK_ITEM,PICK_ROUND,PICK_SOURCE,pickObject,TYPE_CHOICES,validCandidates,validConfirm,validSpans,validTyped,
  type PickKind} from "../src/shared/pick-one";

const CHOICES={pick:PICK_CHOICES,confirm:CONFIRM_CHOICES,type:TYPE_CHOICES} as const;
const SPANS={pick:validSpans,confirm:validConfirm,type:validTyped} as const;
/** A "choose" item: 3-4 candidates, the work it comes from (never one in the excluded list), an optional context line and known answer. */
export function chooseFields(it:{candidates?:unknown;work_id?:unknown;context?:unknown;gold?:unknown},id:string,excluded:ReadonlySet<string>) {
  if (!validCandidates(it.candidates)) throw new Error("bad candidates for "+id);
  if (typeof it.work_id!=="string" || !it.work_id || it.work_id.length>80) throw new Error("bad work_id for "+id);
  if (excluded.has(it.work_id)) throw new Error("work excluded (DEV/TEST): "+it.work_id+" in "+id);
  const context=it.context===undefined||it.context===null||it.context===""?null:it.context;
  if (context!==null && (typeof context!=="string" || !context.length || [...context].length>2000)) throw new Error("bad context for "+id);
  const n=it.candidates.length, g=it.gold;
  const gold=g===undefined||g===null?null:g==="neither"?"neither":Number.isInteger(g) && (g as number)>=0 && (g as number)<n?"o"+((g as number)+1):undefined;
  if (gold===undefined) throw new Error("bad gold for "+id);
  return {candidates:it.candidates,workId:it.work_id,context,gold};
}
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
export interface Prepared {slice:number; tar:string; sha256:string; size:number; statements:string[]; items:number; skipped:number; live:number; sources:number; gold:number}

/** Who public items credit. The scan link comes from each item. */
export const CREDITS={pby:{he:"פרויקט בן־יהודה",en:"Project Ben-Yehuda"},commons:{he:"ויקישיתוף (Wikimedia Commons)",en:"Wikimedia Commons"}} as const;
export interface RoundSettings {public?:keyof typeof CREDITS; dashRule?:boolean; kind?:PickKind}

/** The round's row: always present (the Worker joins on it, kind included); public and the dash rule only when asked. */
export function roundSql(round:string,set:RoundSettings={}) {
  const credit=set.public?CREDITS[set.public]:null;
  return [`INSERT OR IGNORE INTO pick_rounds(round,kind) VALUES (${lit(round)},${lit(set.kind??"pick")});`,
    ...(credit||set.dashRule!==undefined?[`UPDATE pick_rounds SET ${[
      ...(credit?[`credit_he=${lit(credit.he)}`,`credit_en=${lit(credit.en)}`,"public=1"]:[]),
      ...(set.dashRule!==undefined?[`dash_rule=${set.dashRule?1:0}`]:[])].join(",")} WHERE round=${lit(round)};`]:[])];
}

/** The archive.org or Wikimedia Commons scan an item came from, or null. Anything else is refused. */
export function sourceUrl(it:{scan_url?:unknown},id:string) {
  if (it.scan_url===undefined || it.scan_url===null) return null;
  if (typeof it.scan_url!=="string" || it.scan_url.length>500 || !PICK_SOURCE.test(it.scan_url)) throw new Error("bad scan_url for "+id);
  return it.scan_url;
}

export function prepareSlice(dir:string,entry:Slice,round:string,pkg:string,seen:Set<string>,answered=new Set<string>(),
  live=new Set<string>(),kind:PickKind="pick",excluded:ReadonlySet<string>=new Set()):Prepared {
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
  let skipped=0,repeated=0,sources=0,gold=0;
  const statements=[`INSERT INTO pick_slices(round,slice,tar_sha256,tar_size,package_sha256,items,active)
    VALUES (${[round,n,entry.sha256,entry.size,pkg,lines.length].map(lit).join(",")},0);`];
  lines.forEach((line,ord)=>{
    const it=JSON.parse(line);
    const id=it.item_id, crop=members.get(it.crop);
    if (typeof id!=="string" || !PICK_ITEM.test(id) || seen.has(id)) throw new Error("bad or repeated item id "+id);
    seen.add(id);
    if (!HEX.test(it.crop_sha256) || it.crop!=="crops/"+it.crop_sha256+".png" || !crop || crop.size<1 || crop.size>4*1024*1024 ||
        sha(tar.subarray(crop.offset,crop.offset+crop.size))!==it.crop_sha256) throw new Error("crop check failed for "+id);
    const choose=kind==="choose"?chooseFields(it,id,excluded):null;
    const a=choose?choose.candidates[0]!:it.display_a, g=choose?choose.candidates[1]!:it.display_gemini;
    if (choose) { it.diff=[]; if (Array.isArray(it.letter_pairs)) it.letter_pairs=it.letter_pairs.map((q:unknown)=>Array.isArray(q)&&q.every((x:unknown)=>typeof x==='string')?q.join('→'):q); }
    if (typeof a!=="string" || typeof g!=="string" || !a.length || !g.length || [...a].length>2000 || [...g].length>2000 ||
        !(choose || SPANS[kind as "pick"](it.diff,a,g))) throw new Error("bad readings or diff for "+id);
    if ((!choose && JSON.stringify(it.choices)!==JSON.stringify(CHOICES[kind as "pick"])) || typeof it.line_id!=="string" || !it.line_id ||
        typeof it.type!=="string" || typeof it.category!=="string" ||
        !Array.isArray(it.letter_pairs) || !it.letter_pairs.every((p:unknown)=>typeof p==="string")) throw new Error("bad fields for "+id);
    const source=sourceUrl(it,id);
    if (answered.has(it.line_id)) { skipped++; return; }
    if (live.has(it.line_id)) { repeated++; return; }
    if (source) sources++;
    if (choose?.gold) gold++;
    statements.push(`INSERT INTO pick_items(id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs,source_url${choose?",candidates,gold,work_id,context":""})
      VALUES (${[id,round,n,ord,it.line_id,it.crop_sha256,crop.offset,crop.size,a,g,JSON.stringify(it.diff),it.type,it.category,
        JSON.stringify(it.letter_pairs),source,...(choose?[JSON.stringify(choose.candidates),choose.gold,choose.workId,choose.context]:[])].map(lit).join(",")});`);
  });
  if (lines.length!==entry.items || JSON.parse(lines[0]!).item_id!==entry.first_item || JSON.parse(lines.at(-1)!).item_id!==entry.last_item)
    throw new Error(entry.slice+" items differ from the index");
  return {slice:n,tar:path,sha256:entry.sha256,size:entry.size,statements,items:lines.length-skipped-repeated,skipped,live:repeated,sources,gold};
}

export function prepare(dir:string,pkg:string,round:string,range?:string,answered=new Set<string>(),live=new Set<string>(),
  kind:PickKind="pick",excluded:ReadonlySet<string>=new Set()) {
  const root=openPath(dir);
  assertOpenSource(root);
  if (!HEX.test(pkg) || !PICK_ROUND.test(round)) throw new Error("--package-sha256 and --round are required");
  const raw=readFileSync(join(root,"index.json"));
  if (sha(raw)!==pkg) throw new Error("index.json does not match --package-sha256");
  const index=JSON.parse(raw.toString("utf8")) as {slices:Slice[]};
  const [lo,hi]=(range??`0-${index.slices.length-1}`).split("-").map(Number);
  if (!Number.isInteger(lo) || !Number.isInteger(hi ?? lo)) throw new Error("--slices is N or N-M");
  const seen=new Set<string>(), within=(e:Slice)=>{ const n=Number(e.slice.replace(/^slice-/,"")); return n>=lo! && n<=(hi??lo)!; };
  return index.slices.filter(within).map(e=>prepareSlice(root,e,round,pkg,seen,answered,live,kind,excluded));
}

async function store(t:Target,round:string,p:Prepared,kind:PickKind) {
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
    const body=[...roundSql(round,{kind}),...(existing?[]:p.statements)].join("\n")+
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
  const credit=flags.public===true?str(flags,"credit"):undefined;
  if (credit!==undefined && !(credit in CREDITS)) throw new Error("--credit must be one of "+Object.keys(CREDITS).join(", "));
  const supersede=typeof flags.supersede==="string"?flags.supersede:undefined;
  if (supersede!==undefined && !PICK_ROUND.test(supersede)) throw new Error("bad --supersede");
  // Lines the owner answered in any round stay his: they are not imported again.
  const answered=new Set((d1Query<{line_id:string}>(t,`SELECT DISTINCT i.line_id FROM pick_answers a
    JOIN pick_items i ON i.id=a.item_id WHERE a.owner=1`)[0] ?? []).map(r=>r.line_id));
  const round=str(flags,"round");
  if ([flags.confirm,flags.type,flags.choose].filter(f=>f===true).length>1) throw new Error("--confirm, --type and --choose are different rounds");
  const kind:PickKind=flags.confirm===true?"confirm":flags.type===true?"type":flags.choose===true?"choose":"pick";
  // A "choose" round never draws from DEV/TEST works: the exclusion list (one work_id per line) is required, even if empty.
  let excluded=new Set<string>();
  if (kind==="choose") {
    const file=str(flags,"exclude-works");
    excluded=new Set(readFileSync(openPath(file),"utf8").split("\n").map(l=>l.trim()).filter(l=>l && !l.startsWith("#")));
  }
  if (kind!=="pick" && flags["dash-rule"]===true) throw new Error("--dash-rule applies to two-reading rounds only");
  const had=d1Query<{kind:string}>(t,`SELECT kind FROM pick_rounds WHERE round=${lit(round)}`)[0]?.[0]?.kind;
  if (had!==undefined && had!==kind) throw new Error(`round ${round} is a ${had} round`);
  // Lines live in another active round (the one being superseded excepted) are never offered twice.
  const live=new Set((d1Query<{line_id:string}>(t,`SELECT DISTINCT line_id FROM pick_items WHERE active=1
    AND round NOT IN (${lit(round)},${lit(supersede??round)})`)[0] ?? []).map(r=>r.line_id));
  const slices=prepare(str(flags,"bundle"),str(flags,"package-sha256"),round,
    typeof flags.slices==="string"?flags.slices:undefined,answered,live,kind,excluded);
  const sum=(f:(p:Prepared)=>number)=>slices.reduce((n,s)=>n+f(s),0);
  console.log({round,slices:slices.map(s=>s.slice),items:sum(p=>p.items),skippedOwnerAnswered:sum(p=>p.skipped),skippedLiveElsewhere:sum(p=>p.live),
    withScan:sum(p=>p.sources),knownAnswer:sum(p=>p.gold),excludedWorks:excluded.size,public:credit??false,dashRule:flags["dash-rule"]===true,supersede:supersede??null,kind});
  if (credit && sum(p=>p.sources)<sum(p=>p.items)) throw new Error("--public needs a scan_url on every item");
  if (flags["dry-run"]===true) return;
  await budget(t,slices.reduce((n,s)=>n+s.statements.length*3,0));
  for (const p of slices) await store(t,round,p,kind);
  const after=[...roundSql(round,{kind,...(credit?{public:credit as keyof typeof CREDITS}:{}),
    ...(flags["dash-rule"]===true?{dashRule:true}:{})}),
    ...(supersede?[`UPDATE pick_items SET active=0 WHERE round=${lit(supersede)}
      AND NOT EXISTS (SELECT 1 FROM pick_answers a WHERE a.item_id=pick_items.id AND a.owner=1);`]:[])];
  const tmp=mkdtempSync(join(tmpdir(),"pick-one-"));
  try { writeFileSync(join(tmp,"round.sql"),after.join("\n"),{mode:0o600}); d1File(t,join(tmp,"round.sql")); }
  finally { rmSync(tmp,{recursive:true}); }
  console.log(d1Query(t,`SELECT round,kind,public,dash_rule,credit_en FROM pick_rounds WHERE round IN (${lit(round)},${lit(supersede??round)})`)[0]);
}
if (process.argv[1] && resolve(process.argv[1])===resolve(import.meta.filename))
  main().catch(e=>{console.error("pick-one import failed:",e instanceof Error?e.message.slice(0,500):"error");process.exitCode=1;});
