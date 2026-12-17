/**
 * Owner answers to one complete-page package, as JSONL for data: per page the corners, every line's quad and text in
 * the package's page pixels, which package box or hint each line came from (or "added"), and which were removed. Never image bytes.
 *
 *   npx tsx scripts/export-complete-lines.ts --manifest-sha256 <index.json pin> --out FILE --target production
 */
import {writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {isPin,rawPoint,type Quad} from "../src/shared/complete-lines";
import {parseArgs,str,target} from "./lib/args";
import {lit} from "./lib/sql";
import {d1Query} from "./lib/wrangler";

export interface AnswerRow {
  page_id:string; hints:string|null; width:number; height:number; revision:string; rectification:string|null;
  count_confirmed:number; answered_at:string;
}

export function pageRecord(row:AnswerRow) {
  const hints=JSON.parse(row.hints??"{}") as {item?:string;refs?:string[];sources?:string[];missing?:string[];
    sourcePx?:[number,number];orientation?:number};
  // Pages stored scaled down or turned upright report geometry in the package's own raw page pixels.
  const [W,H]=hints.sourcePx??[row.width,row.height],o=hints.orientation??1;
  const [uw,uh]=o===6||o===8?[H,W]:[W,H],sx=uw/row.width,sy=uh/row.height,raw=rawPoint(o,W,H);
  const back=(q:Quad)=>q.map(([x,y])=>raw([x*sx,y*sy])) as Quad;
  const revision=JSON.parse(row.revision) as {corners:Quad;lines:{source:number|null;text:string;box:Quad}[]};
  const refs=hints.refs??[],sources=hints.sources??[];
  const kept=new Set(revision.lines.map(l=>l.source).filter((n):n is number=>n!==null));
  return {
    item_id:hints.item??null, page_id:row.page_id, page_size_px:[W,H], stored_size_px:[row.width,row.height], orientation:o, corners:back(revision.corners),
    lines:revision.lines.map(l=>({ref:l.source===null?null:refs[l.source]??null,
      from:l.source===null?"added":sources[l.source]??"extracted",quad:back(l.box),text:l.text})),
    removed:refs.filter((_,i)=>!kept.has(i)),
    missing_prompts:hints.missing??[],
    count_confirmed:row.count_confirmed===1,
    /** In stored_size_px, as the page task computed it. */
    rectification:row.rectification?JSON.parse(row.rectification):null,
    answered_at:row.answered_at,
  };
}

function main() {
  const {flags}=parseArgs(process.argv.slice(2)),t=target(flags);
  const pin=str(flags,"manifest-sha256"),out=resolve(str(flags,"out"));
  if (!isPin(pin)) throw new Error("manifest pin required");
  const pages=d1Query<{n:number}>(t,`SELECT count(*) n FROM line_pages WHERE manifest_sha256=${lit(pin)}`)[0]?.[0]?.n??0;
  const rows=d1Query<AnswerRow>(t,`SELECT p.id page_id,p.hints,p.width,p.height,a.revision,a.rectification,a.count_confirmed,a.answered_at
    FROM line_answers a JOIN line_pages p ON p.id=a.page_id WHERE p.manifest_sha256=${lit(pin)} AND a.owner=1 ORDER BY p.id`)[0]??[];
  writeFileSync(out,rows.map(r=>JSON.stringify(pageRecord(r))).join("\n")+(rows.length?"\n":""),{mode:0o600});
  console.log({pages,answered:rows.length,out});
}
if (process.argv[1] && resolve(process.argv[1])===resolve(import.meta.filename)) main();
