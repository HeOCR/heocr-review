/** Publish only admitted public bytes. Original trials are linked by pin and position, never by private storage key. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import sharp from "sharp";
import { publicOrigin } from "../src/shared/public-round";
import { PLENARY_PREFIX, taskKind, taskObject, type MediaSlice, type TaskKind } from "../src/shared/public-tasks";
import { parseArgs, str, target } from "./lib/args";
import { restrictedPath } from "../src/tasks/synth_realism/schema";
import { assertOpenSource } from "./lib/guard";
import { lit } from "./lib/sql";
import { budget, openPath } from "./lib/synth-realism-import";
import { d1File, d1Query, targetFlags, wrangler } from "./lib/wrangler";

const sha = (data:Buffer|string) => createHash("sha256").update(data).digest("hex");
const digest = /^[a-f0-9]{64}$/;
const safeText = (s: unknown) => typeof s==="string" && s.length<=300 && /[א-ת]/u.test(s)
  && /^[\u0591-\u05f4 .,;:!?()"'…–—-]+$/u.test(s);
interface Entry {
  split?:string;
  reason?:string;
  unit_split?:string;
  page_split?:string;
  pmod_holdout?:boolean;
  tags?:string[];
  identity_free?:boolean;
  crop_only?:boolean;
  kind: TaskKind;
  origin: string;
  attribution?:string;
  positions?:number[];
  images: string[];
  prompt?:string;
  variant?:string;
  gold?:"yes"|"no";
}
interface Manifest {
  schema:string; split:string; rating_manifest_sha256?:string; session_id:string; privacy:string; source:string; items:Entry[];
}
interface Admission {
  schema:string; session_id:string; manifest_sha256:string;
  items:Record<string,{sha256:string;origin:string;split?:string}>;
}

function pinned(file:string,pin:string) {
  const path=openPath(file);
  assertOpenSource(path);
  if (!digest.test(pin) || statSync(path).size>8*1024*1024) throw new Error("invalid JSON size or pin");
  const bytes=readFileSync(path);
  if (sha(bytes)!==pin) throw new Error("JSON pin mismatch");
  return JSON.parse(bytes.toString("utf8"));
}

export async function prepareTasks(dir:string,pin:string,receipt:string,receiptPin:string) {
  const root=openPath(dir);
  assertOpenSource(root);
  const manifest:Manifest=pinned(join(root,"manifest.json"),pin);
  const proof:Admission=pinned(receipt,receiptPin);
  const round=manifest.session_id, parent=manifest.rating_manifest_sha256;
  if (manifest.schema!=="heocr.public_tasks.v1" || manifest.split!=="train" ||
      (parent!==undefined && !digest.test(parent)) || manifest.privacy!=="no_identities" ||
      typeof round!=="string" || !/^[a-z0-9-]{1,90}$/.test(round) || typeof manifest.source!=="string" ||
      !manifest.source.trim() || restrictedPath(manifest.source) ||
      !Array.isArray(manifest.items) || !manifest.items.length || manifest.items.length>5000 ||
      proof.schema!=="heocr.public_round_admission.v1" || proof.session_id!==round ||
      proof.manifest_sha256!==pin || !proof.items) throw new Error("expected exact TRAIN admission");

  const data:Buffer[]=[], slices=new Map<string,MediaSlice>(), statements:string[]=[], ids=new Set<string>();
  let length=0, controls=0;
  for (const item of manifest.items) {
    const {kind,origin,images,prompt,variant,gold,attribution,positions,split}=item;
    if (round.startsWith(PLENARY_PREFIX)) {
      const control=gold!==undefined && kind==="verify" && origin==="synthetic";
      if (parent || (!control && (kind!=="correct" || origin!=="train_pd" || item.reason!=="label_disagrees" ||
          split!=="train" || item.unit_split!=="train" || item.page_split!=="train" ||
          item.pmod_holdout!==false || !Array.isArray(item.tags) ||
          item.tags.some(tag=>typeof tag!=="string" || /pmod_holdout/i.test(tag)) ||
          item.crop_only!==true || item.identity_free!==true))) throw new Error("ineligible plenary line");
    }
    if (split!==undefined && split!=="train") throw new Error("public items require TRAIN");
    const fix = kind==="correct" || kind==="niqqud";
    if (!taskKind(kind) || kind==="letter" || !publicOrigin(origin,manifest.split,attribution) ||
        (parent!==undefined ? !Array.isArray(positions) || !positions.length || positions.some(n=>!Number.isSafeInteger(n) || n<1)
          || !["handwriting","glyph","pair"].includes(kind) || gold!==undefined : positions!==undefined) ||
        !Array.isArray(images) || images.length!==(kind==="pair"?2:1) || new Set(images).size!==images.length ||
        (kind==="transcribe" && prompt!==undefined) || ((fix || kind==="verify" || prompt!==undefined) && !safeText(prompt)) ||
        (fix ? !safeText(variant) || variant===prompt : variant!==undefined) ||
        (gold!==undefined && (kind!=="verify" || !["yes","no"].includes(gold)))) throw new Error("invalid public item");
    if (gold!==undefined) controls++;
    const id=sha([...images].sort().join("/"));
    if (ids.has(id)) throw new Error("duplicate task");
    ids.add(id);
    const media: MediaSlice[]=[];
    for (const hash of images) {
      if (typeof hash!=="string" || !digest.test(hash) || proof.items[hash]?.sha256!==hash ||
          proof.items[hash]?.origin!==origin || (proof.items[hash]?.split!==undefined && proof.items[hash]?.split!=="train")) throw new Error("missing per-image admission");
      let slice=slices.get(hash);
      if (!slice) {
        const file=openPath(join(root,"images",hash+".png"));
        if (!file.startsWith(root+sep) || statSync(file).size>2*1024*1024) throw new Error("invalid public image");
        const bytes=readFileSync(file);
        if (sha(bytes)!==hash) throw new Error("image digest mismatch");
        const meta=await sharp(bytes,{limitInputPixels:8_000_000}).metadata();
        if (meta.format!=="png" || meta.exif || meta.xmp || meta.iptc || meta.comments?.length ||
            (meta.pages??1)>1) throw new Error("expected a single PNG without identifying metadata");
        slice={offset:length,length:bytes.length,sha256:hash};
        slices.set(hash,slice);
        length+=bytes.length;
        if (length>250*1024*1024) throw new Error("split the round into smaller admitted manifests");
        data.push(bytes);
      }
      media.push(slice);
    }
    const values=[id,round,kind,JSON.stringify(media),prompt,variant,gold,attribution,JSON.stringify(positions),origin,Number(origin==="synthetic")].map(lit).join(",");
    statements.push(`INSERT INTO public_task_items(id,round_id,kind,media,prompt,variant,gold,attribution,positions,origin,synthetic) VALUES (${values});`);
  }
  if (Object.keys(proof.items).length!==slices.size || (!controls && !parent) || controls===manifest.items.length) {
    throw new Error("need exact image coverage, tasks and hidden controls");
  }
  const bytes=Buffer.concat(data);
  const bundle=sha(bytes);
  statements.unshift(`INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total,split,rating_manifest_sha256) VALUES (${[round,pin,bundle,ids.size,manifest.split,parent].map(lit)});`);
  const enable=(parent ? `UPDATE hw_rating_sessions SET public=1 WHERE id=${lit(round)} AND manifest_sha256=${lit(parent)};\n` : "") +
    `UPDATE public_task_rounds SET admission_sha256=${lit(receiptPin)},public=1 WHERE id=${lit(round)} AND manifest_sha256=${lit(pin)};`;
  return {bytes,bundle,round,statements,enable,controls};
}

export function uploadTaskObjects(env: ReturnType<typeof target>, tmp: string, dir: string, pin: string,
  admission: string, receiptPin: string, bytes: Buffer, bundle: string) {
  // Retain the exact source mapping and signed-off receipt privately, including the gold key.
  const objects = [
    {name:taskObject(bundle),body:bytes,pin:bundle},
    {name:"public-contribution/tasks/records/"+pin+".json",body:readFileSync(join(dir,"manifest.json")),pin},
    {name:"public-contribution/tasks/records/"+receiptPin+".json",body:readFileSync(admission),pin:receiptPin},
  ];
  for (const [i,obj] of objects.entries()) {
    if (sha(obj.body)!==obj.pin) throw new Error("input changed after preflight");
    const path=join(tmp,i+".bin"),readback=join(tmp,i+".readback");
    const key="heocr-review-train-captures/"+obj.name;
    const opts={remote:env==="production",quiet:true};
    writeFileSync(path,obj.body,{mode:0o600});
    wrangler(["r2","object","put",key,"--file",path,...targetFlags(env)],opts);
    wrangler(["r2","object","get",key,"--file",readback,...targetFlags(env)],opts);
    if (sha(readFileSync(readback))!==obj.pin) throw new Error("public bundle readback failed");
  }
}

async function main() {
  const {flags}=parseArgs(process.argv.slice(2));
  const env=target(flags), pin=str(flags,"manifest-sha256"), receiptPin=str(flags,"admission-sha256");
  const dir=str(flags,"bundle"), admission=str(flags,"admission");
  const {bytes,bundle,round,statements,enable,controls}=await prepareTasks(dir,pin,admission,receiptPin);
  const open=flags.stage!==true;
  if (flags.stage && flags.open) throw new Error("choose open or stage");
  console.log({round,pin,bundle,items:statements.length-1,controls,open});
  if (flags["dry-run"]===true) return;
  if (d1Query(env,`SELECT 1 FROM public_task_rounds WHERE id=${lit(round)}`)[0]?.length) throw new Error("round exists");
  await budget(env,statements.length*3+5);
  const tmp=mkdtempSync(join(tmpdir(),"open-review-"));
  try {
    uploadTaskObjects(env,tmp,dir,pin,admission,receiptPin,bytes,bundle);
    const sql=join(tmp,"import.sql");
    writeFileSync(sql,statements.join("\n")+"\n"+(open?enable:`UPDATE public_task_rounds SET public=0 WHERE id=${lit(round)};`),{mode:0o600});
    d1File(env,sql);
    const row=d1Query<{n:number;public:number}>(env,`SELECT (SELECT count(*) FROM public_task_items WHERE round_id=idround) n, public
      FROM (SELECT id idround,public FROM public_task_rounds WHERE id=${lit(round)} AND bundle_sha256=${lit(bundle)})`)[0]?.[0];
    if (row?.n!==statements.length-1 || row.public!==Number(open)) throw new Error("round readback failed");
  } finally {
    rmSync(tmp,{recursive:true});
  }
}
if (process.argv[1] && resolve(process.argv[1])===resolve(import.meta.filename)) {
  main().catch((err:unknown)=>{console.error(err instanceof Error?err.message:"import failed");process.exitCode=1;});
}
