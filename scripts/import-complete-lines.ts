/** Private TRAIN storage only. No external URLs, arbitrary media keys or unreviewed public manifests. */
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import sharp from "sharp";
import {frame,isPin,lineObject,revision,uprightPoint,validQuad,type Point,type Quad} from "../src/shared/complete-lines";
import {tarEntries} from "./import-pick-one";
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

/** A data quad clamped into the image: kept as drawn when it still is one, else its bounding box, else null (off the page). */
export function fitQuad(q:unknown,w:number,h:number):{box:Quad;clipped:boolean}|null {
  if (!Array.isArray(q) || q.length!==4 || !q.every(p=>Array.isArray(p) && p.length===2 && p.every(Number.isFinite)))
    throw new Error("bad quad");
  const given=q as Point[];
  const inside=given.map(([x,y])=>[Math.min(w,Math.max(0,x)),Math.min(h,Math.max(0,y))] as Point) as Quad;
  const clipped=inside.some(([x,y],i)=>x!==given[i]![0] || y!==given[i]![1]);
  if (validQuad(inside,w,h)) return {box:inside,clipped};
  const xs=given.map(p=>Math.min(w,Math.max(0,p[0]))),ys=given.map(p=>Math.min(h,Math.max(0,p[1])));
  const box:Quad=[[Math.min(...xs),Math.min(...ys)],[Math.max(...xs),Math.min(...ys)],[Math.max(...xs),Math.max(...ys)],[Math.min(...xs),Math.max(...ys)]];
  return validQuad(box,w,h) ? {box,clipped:true} : null;
}

const oneLine=(t:unknown):t is string=>typeof t==="string" && t.length<=2000 && !/[\r\n\u2028\u2029]/u.test(t);

/**
 * Data's owner-only complete-page package (lines-100/complete SPEC v1): index.json pins every slice tar; each item
 * is a whole page, the line boxes we have and hints for the missing lines. Lines go to the owner page task: boxes as
 * extracted lines, hints with a candidate box as dashed suggestions, the rest as texts still to place. Never public.
 */
/** Stored pages stay under this many pixels (phones decode the whole image); answers are scaled back on export. */
export const PAGE_MAX_PIXELS = 24_000_000;
export async function prepareCompletePage(dir:string,pin:string,maxPixels=PAGE_MAX_PIXELS) {
  const root=openPath(dir);assertOpenSource(root);
  const raw=pinned(join(root,"index.json"),pin);
  const index=JSON.parse(raw.toString("utf8"));
  if (index.kind!=="complete-page" || index.public!==false || typeof index.round!=="string" || !/^[a-z0-9-]{3,40}$/.test(index.round) ||
      !Array.isArray(index.slices) || !index.slices.length) throw new Error("owner-only complete-page package required");
  const objects=new Map<string,Buffer>([[pin,raw]]),statements:string[]=[],pages=new Set<string>(),items=new Set<string>();
  let proof:string|undefined;
  for (const slice of index.slices) {
    if (typeof slice.tar!=="string" || !/^slice-\d{2,3}\.tar$/.test(slice.tar) || !isPin(slice.sha256)) throw new Error("bad slice");
    const tar=pinned(join(root,slice.tar),slice.sha256,1024*1024*1024);
    const files=new Map(tarEntries(tar).map(e=>[e.name,tar.subarray(e.offset,e.offset+e.size)]));
    const jsonl=files.get(slice.tar.replace(/\.tar$/,".jsonl"));
    if (!jsonl) throw new Error("slice without its jsonl");
    const rows=jsonl.toString("utf8").trim().split("\n").map(l=>JSON.parse(l));
    if (rows.length!==slice.items) throw new Error("slice item count");
    for (const item of rows) {
      const [w,h]=Array.isArray(item.page_size_px)?item.page_size_px:[];
      if (item.kind!=="complete-page" || item.public!==false || item.round!==index.round || item.split!=="TRAIN" ||
          typeof item.item_id!=="string" || !item.item_id.startsWith(index.round+"-") || !/-\d{5}$/.test(item.item_id) || items.has(item.item_id) ||
          !isPin(item.page_image_sha256) || item.page_image!==`pages/${item.page_image_sha256}.${String(item.page_image).split(".").pop()}` ||
          !/\.(jpe?g|png)$/.test(item.page_image) || !Number.isInteger(w) || !Number.isInteger(h) || w<1 || h<1 || w>12000 || h>12000 ||
          !Number.isInteger(item.expected_lines) || item.expected_lines<1 || item.expected_lines>500 ||
          !Array.isArray(item.boxes) || !Array.isArray(item.missing_hints) ||
          (item.gate_receipt!==undefined && item.gate_receipt!=="" && !isPin(item.gate_receipt))) throw new Error("ineligible page item");
      // The gate receipt, when the package has one, is the admission; without one the index pin stands in. Never mixed.
      const receipt=isPin(item.gate_receipt)?item.gate_receipt:pin;
      if (proof!==undefined && proof!==receipt) throw new Error("mixed gate receipts");
      items.add(item.item_id);proof=receipt;
      const image=files.get(item.page_image);
      if (!image || hash(image)!==item.page_image_sha256) throw new Error("page image changed");
      const meta=await sharp(image,{limitInputPixels:64_000_000}).metadata();
      // Sizes and geometry are in the raw pixels; a rotated phone photo is stored upright. Mirrored ones are refused.
      const o=meta.orientation??1;
      if (!["jpeg","png"].includes(meta.format??"") || (meta.pages??1)!==1 || ![1,3,6,8].includes(o) || meta.width!==w || meta.height!==h)
        throw new Error("expected a page of the stated size");
      const [uw,uh]=o===6||o===8?[h,w]:[w,h],up=uprightPoint(o,w,h);
      // Whole private photos: keep no camera, location or editing metadata, and nothing bigger than a phone can draw.
      const tagged=Boolean(meta.exif || meta.iptc || meta.xmp || meta.comments?.length || meta.icc);
      const scale=Math.min(1,Math.sqrt(maxPixels/(uw*uh)));
      const W=Math.max(1,Math.round(uw*scale)),H=Math.max(1,Math.round(uh*scale)),sx=W/uw,sy=H/uh;
      let media=meta.format==="png"?"image/png":"image/jpeg",stored=Buffer.from(image);
      if (tagged || scale<1 || o!==1) {
        const pipe=sharp(image,{limitInputPixels:64_000_000}).rotate().resize(W,H,{fit:"fill"});
        stored=meta.format==="jpeg"?await pipe.jpeg({quality:95}).toBuffer():await pipe.png().toBuffer();
      }
      if (stored.length>12*1024*1024 && media==="image/png") { stored=await sharp(stored).jpeg({quality:92}).toBuffer();media="image/jpeg"; }
      const id=hash(stored);
      const at=(q:unknown)=>Array.isArray(q)?q.map(p=>{
        if (!Array.isArray(p) || p.length!==2) return p;
        const [x,y]=up([p[0],p[1]]);
        return [x*sx,y*sy];
      }):q;
      if (pages.has(id) || stored.length>12*1024*1024) throw new Error("duplicate or oversized page");
      pages.add(id);
      const lines:{source:number;text:string;box:Quad}[]=[],sources:("extracted"|"proposal")[]=[],refs:string[]=[];
      const reasons:("edge_clip"|null)[]=[],missing:string[]=[];
      let outside=0;
      for (const b of item.boxes) {
        if (b?.status!=="admitted" || typeof b.box_id!=="string" || !oneLine(b.text)) throw new Error("bad box");
        const fit=fitQuad(at(b.quad),W,H);
        if (!fit) { outside++; continue; }
        lines.push({source:lines.length,text:b.text,box:fit.box});sources.push("extracted");refs.push(b.box_id);reasons.push(fit.clipped?"edge_clip":null);
      }
      for (const m of [...item.missing_hints].sort((a,b)=>a.slot-b.slot)) {
        if (typeof m?.hint_id!=="string" || !oneLine(m.expected_text) || !m.expected_text.trim()) throw new Error("bad hint");
        const c=m.candidate_bbox;
        const fit=Array.isArray(c) && c.length===4 ? fitQuad(at([[c[0],c[1]],[c[2],c[1]],[c[2],c[3]],[c[0],c[3]]]),W,H) : null;
        if (!fit) { missing.push(m.expected_text); continue; }
        lines.push({source:lines.length,text:m.expected_text,box:fit.box});sources.push("proposal");refs.push(m.hint_id);reasons.push(fit.clipped?"edge_clip":null);
      }
      const data={corners:frame(W,H),lines};
      if (lines.length>500 || !revision(data,W,H)) throw new Error("invalid page geometry");
      const bytes=Buffer.from(JSON.stringify(data)),extraction=hash(bytes);
      const hints=JSON.stringify({sources,expected:item.expected_lines,checkCount:true,item:item.item_id,refs,
        ...(reasons.some(Boolean)?{reasons}:{}),...(missing.length?{missing}:{}),...(outside?{outside}:{}),...(scale<1 || o!==1?{sourcePx:[w,h]}:{}),...(o!==1?{orientation:o}:{})});
      objects.set(id,stored);objects.set(extraction,bytes);
      statements.push(`INSERT INTO line_pages
      (id,split,stream,handwriting,rights,screened,manifest_sha256,admission_sha256,extraction_sha256,width,height,original_count,hints,media_type)
      VALUES (${[id,"train","owner",1,"private-train",0,pin,proof,extraction,W,H,lines.length,hints,media].map(lit).join(",")});`);
    }
  }
  if (!statements.length || !proof) throw new Error("empty package");
  return {objects,statements,stream:"owner",proof};
}

async function main() {
  const {flags}=parseArgs(process.argv.slice(2)),t=target(flags);
  const pin=str(flags,"manifest-sha256");
  const prepare=flags["owner-handwriting"]===true?prepareHandwriting:prepareLines;
  // A complete-page package carries its gate receipt in every item; no separate admission file.
  const {objects,statements,stream,proof}=flags["complete-page"]===true ? await prepareCompletePage(str(flags,"bundle"),pin)
    : {...await prepare(str(flags,"bundle"),pin,str(flags,"admission"),str(flags,"admission-sha256")),proof:str(flags,"admission-sha256")};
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
