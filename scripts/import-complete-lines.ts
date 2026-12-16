/** Private TRAIN storage only. No external URLs, arbitrary media keys or unreviewed public manifests. */
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import sharp from "sharp";
import {frame,isPin,lineObject,revision} from "../src/shared/complete-lines";
import {parseArgs,str,target} from "./lib/args";
import {lit} from "./lib/sql";
import {assertOpenSource} from "./lib/guard";
import {budget,openPath} from "./lib/synth-realism-import";
import {d1File,d1Query,targetFlags,wrangler} from "./lib/wrangler";

const hash=(data:Buffer)=>createHash("sha256").update(data).digest("hex");
function pinned(path:string,pin:string,limit=512*1024) {
  const real=openPath(path);
  if (!isPin(pin) || real!==resolve(path) || /\/(dev|sealed|benchmark|quarantine)\//i.test(real) ||
      !statSync(real).isFile() || statSync(real).size>limit) throw new Error("invalid TRAIN input");
  const bytes=readFileSync(real);
  if (hash(bytes)!==pin) throw new Error("input changed");
  return bytes;
}

export async function prepareLines(dir:string,pin:string,receipt:string,proof:string) {
  const root=openPath(dir);
  assertOpenSource(root);assertOpenSource(openPath(receipt));
  const raw=pinned(join(root,"manifest.json"),pin);
  const approval=pinned(receipt,proof);
  const manifest=JSON.parse(raw.toString("utf8")),admission=JSON.parse(approval.toString("utf8"));
  const {stream,items}=manifest;
  if (manifest.schema!=="heocr.complete-lines.v1" || !["owner","public"].includes(stream) ||
      manifest.split!=="train" || !Array.isArray(items) || !items.length || items.length>500 ||
      admission.schema!=="heocr.complete-lines-admission.v1" || admission.stream!==stream ||
      admission.split!=="train" || admission.manifest_sha256!==pin ||
      admission.approved_by!==(stream==="public"?"eval":"custodian") || admission.approved!==true)
    throw new Error("exact TRAIN admission required");
  const objects=new Map<string,Buffer>([[pin,raw],[proof,approval]]), statements:string[]=[];
  const pages=new Set<string>();
  for(const item of items) {
    const {image,extraction,kind,rights,identity_free:clean}=item;
    if (!isPin(image) || !isPin(extraction) || item.split!=="train" || item.incomplete!==true ||
        !["handwriting","capture"].includes(kind) || typeof clean!=="boolean" ||
        !["pd","cc0","own-synthetic","private-train"].includes(rights) ||
        (stream==="public" && (!clean || rights==="private-train"))) throw new Error("ineligible page");
    const file=pinned(join(root,image+".png"),image,12*1024*1024);
    const scan=sharp(file,{limitInputPixels:32_000_000});
    const meta=await scan.metadata();
    if(meta.format!=="png" || (meta.pages??1)!==1 || (meta.orientation??1)!==1 ||
        meta.width>12000 || meta.height>12000) throw new Error("expected upright PNG");
    // Strip even incidental PNG text, colour profiles and location metadata before storage.
    const raster=await scan.flatten({background:"white"}).toColourspace("srgb").png().toBuffer();
    const id=hash(raster);
    if (pages.has(id) || raster.length>12*1024*1024) throw new Error("duplicate or oversized page");
    pages.add(id);
    const bytes=pinned(join(root,extraction+".json"),extraction);
    const data=JSON.parse(bytes.toString("utf8"));
    if (!revision(data,meta.width,meta.height)) throw new Error("invalid extraction");
    objects.set(id,raster);objects.set(extraction,bytes);
    statements.push(`INSERT INTO line_pages
      (id,split,stream,handwriting,rights,screened,manifest_sha256,admission_sha256,extraction_sha256,width,height,original_count)
      VALUES (${[id,"train",stream,Number(kind==="handwriting"),rights,Number(clean),pin,proof,extraction,
        meta.width,meta.height,data.lines.length].map(lit).join(",")});`);
    if([...objects.values()].reduce((s,b)=>s+b.length,0)>128*1024*1024)throw new Error("split this bundle");
  }
  return {objects,statements,stream};
}

// The custodian's original manifest remains private. Its row and source indices preserve
// capture lineage, exact polygons and status. No approval for downstream training is implied.
export async function prepareHandwriting(dir:string,pin:string,receipt:string,proof:string) {
  const root=openPath(dir);assertOpenSource(root);assertOpenSource(openPath(receipt));
  const raw=pinned(join(root,"TRAIN.jsonl"),pin,8*1024*1024);
  const approval=pinned(receipt,proof),scope=JSON.parse(approval.toString("utf8"));
  if(scope.split!=="TRAIN" || scope.audience!=="signed_in_owner_only" || scope.public!==false ||
     scope.train_allowed!==false || !Array.isArray(scope.pages))throw new Error("signed-in owner scope required");
  const objects=new Map<string,Buffer>([[pin,raw],[proof,approval]]),statements:string[]=[];
  const rows=raw.toString("utf8").trim().split("\n").map(s=>JSON.parse(s));
  if(!rows.length || rows.length>100 || scope.pages.length!==rows.length)throw new Error("scope mismatch");
  const seen=new Set<string>();
  for(const r of rows) {
    const id=r.image_sha256;
    const authority=scope.pages.find((p:{id:string})=>p.id===r.id);
    if (!authority || authority.review_only!==true || authority.split!=="TRAIN" ||
        !isPin(r.source_sha256) || r.source_sha256!==authority.source_sha256 ||
        r.split!=="TRAIN" || r.owner_only!==true || r.private!==true || r.train_allowed!==false ||
        !isPin(id) || seen.has(id) || !Number.isInteger(r.missing) || r.missing<1 ||
        !Number.isInteger(r.expected) || r.expected<1 || r.expected>500 || typeof r.requires_count_check!=="boolean" ||
        !/^images\/[\w.-]+\.jpe?g$/i.test(r.image)) throw new Error("unapproved capture");
    seen.add(id);
    const jpeg=pinned(join(root,r.image),id,12*1024*1024);
    const meta=await sharp(jpeg,{limitInputPixels:32_000_000}).metadata();
    if (meta.format!=="jpeg" || meta.exif || meta.iptc || meta.xmp || meta.comments?.length ||
        meta.width!==r.width || meta.height!==r.height) throw new Error("expected metadata-free upright JPEG");
    const sources:string[]=[];
    const lines=[r.lines,r.proposals,r.transferred].flatMap((group,i)=>group.map(
      (l:{status:string;text:string;bbox:[number,number,number,number]})=>{
        if (l.status!==(i===0?"admitted":"proposal")) throw new Error("unknown line status");
        const [x,y,a,b]=l.bbox;
        const source=sources.length;
        sources.push(["extracted","proposal","projection"][i]!);
        return {source,text:l.text,box:[[x,y],[a,y],[a,b],[x,b]]};
      }));
    const data={corners:frame(r.width,r.height),lines};
    if (!revision(data,r.width,r.height))throw new Error("invalid handoff geometry");
    const bytes=Buffer.from(JSON.stringify(data)),extraction=hash(bytes);
    const hints=JSON.stringify({sources,expected:r.expected,checkCount:r.requires_count_check});
    objects.set(id,jpeg);objects.set(extraction,bytes);
    statements.push(`INSERT INTO line_pages
      (id,split,stream,handwriting,rights,screened,manifest_sha256,admission_sha256,extraction_sha256,width,height,original_count,hints,media_type)
      VALUES (${[id,"train","owner",1,"private-train",0,pin,proof,extraction,
        r.width,r.height,lines.length,hints,"image/jpeg"].map(lit).join(",")});`);
  }
  return {objects,statements,stream:"owner"};
}

async function main() {
  const {flags}=parseArgs(process.argv.slice(2)),t=target(flags);
  const pin=str(flags,"manifest-sha256"),proof=str(flags,"admission-sha256");
  const prepare=flags["owner-handwriting"]===true?prepareHandwriting:prepareLines;
  const {objects,statements,stream}=await prepare(str(flags,"bundle"),pin,str(flags,"admission"),proof);
  console.log({pin,proof,stream,pages:statements.length});
  if(flags["dry-run"]===true)return;
  const stage=flags["stage-only"]===true, fromStage=flags["from-stage"]===true;
  if(stage && fromStage)throw new Error("choose one staging mode");
  if(!stage)await budget(t,statements.length*5);
  const tmp=mkdtempSync(join(tmpdir(),"line-import-"));
  try {
    const file=join(tmp,"content"),readback=join(tmp,"verify");
    const opts={remote:t==="production",quiet:true};
    for (const [digest,bytes] of objects) {
      const key="heocr-review-train-captures/"+lineObject(digest);
      if(!fromStage) {
        writeFileSync(file,bytes,{mode:0o600});
        wrangler(["r2","object","put",key,"--file",file,...targetFlags(t)],opts);
      }
      wrangler(["r2","object","get",key,"--file",readback,...targetFlags(t)],opts);
      if(hash(readFileSync(readback))!==digest)throw new Error("TRAIN readback failed");
    }
    if(stage){console.log("private objects verified",objects.size);return;}
    const sql=join(tmp,"pages.sql");
    const filter="manifest_sha256="+lit(pin)+" AND admission_sha256="+lit(proof);
    writeFileSync(sql,statements.join("\n")+"\nUPDATE line_pages SET active=1 WHERE "+filter+";",{mode:0o600});
    d1File(t,sql);
    if(d1Query<{n:number}>(t,"SELECT count(*) n FROM line_pages WHERE active=1 AND "+filter)[0]?.[0]?.n!==statements.length)
      throw new Error("page count mismatch");
    console.log("verified");
  }finally{rmSync(tmp,{recursive:true});}
}
if(process.argv[1] && resolve(process.argv[1])===resolve(import.meta.filename))
  main().catch(()=>{console.error("line import failed, verify pins and admission");process.exitCode=1;});
