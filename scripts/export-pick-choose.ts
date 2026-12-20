/**
 * Pick 1 of 4 results for one round, combined across volunteers (one-coin Dawid-Skene, known-answer items setting each rater's
 * accuracy). One JSON line per item that has answers and is not a known-answer item: item_id, line_id, work_id, candidates,
 * answer (the winning candidate, or null for "none of these"), probability, answers (how many counted), crop_sha256, licence.
 * Items whose winner is not clear (probability under --min, default 0.9) are marked "decided": false. Reviewer ids are never
 * exported, and the printed summary shows accuracies only as a spread. Private: no endpoint serves this. Refuses to overwrite.
 * npx tsx scripts/export-pick-choose.ts --round ROUND --out NEW_FILE [--min 0.9] [--target production --yes-production]
 */
import {existsSync,writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {dawidSkene,type DSAnswer,type DSItem} from "../src/shared/dawid-skene";
import {PICK_ROUND} from "../src/shared/pick-one";
import {parseArgs,str,target} from "./lib/args";
import {lit} from "./lib/sql";
import {d1Query} from "./lib/wrangler";

interface ItemRow {id:string; line_id:string; work_id:string|null; crop_sha256:string; candidates:string; gold:string|null}
interface AnswerRow {item_id:string; reviewer_id:string; choice:string}

/** o1..o4 are candidate classes 0..3; "neither" is the last class; "unsure" counts for nothing. */
export const labelOf=(choice:string,candidates:number)=>
  choice==="neither"?candidates:/^o[1-4]$/.test(choice) && Number(choice[1])<=candidates?Number(choice[1])-1:null;

export function aggregate(items:ItemRow[],answers:AnswerRow[],min=0.9) {
  const meta=new Map(items.map(i=>[i.id,{...i,list:JSON.parse(i.candidates) as string[]}]));
  const ds:DSItem[]=items.map(i=>{ const n=meta.get(i.id)!.list.length;
    return {id:i.id,classes:n+1,...(i.gold?{gold:labelOf(i.gold,n)!}:{})}; });
  const used:DSAnswer[]=[];
  for (const a of answers) { const m=meta.get(a.item_id); const label=m?labelOf(a.choice,m.list.length):null;
    if (m && label!==null) used.push({item:a.item_id,rater:a.reviewer_id,label}); }
  const result=dawidSkene(ds,used);
  const lines=items.filter(i=>!i.gold && result.items.get(i.id)?.answers).map(i=>{
    const m=meta.get(i.id)!, r=result.items.get(i.id)!;
    return {item_id:i.id,line_id:i.line_id,work_id:i.work_id,crop_sha256:i.crop_sha256,candidates:m.list,
      answer:r.label<m.list.length?m.list[r.label]!:null,probability:Math.round(r.probability*1e4)/1e4,answers:r.answers,
      decided:r.probability>=min,licence:"CC0-1.0"};
  });
  return {lines,accuracy:[...result.accuracy.values()].sort((a,b)=>a-b)};
}

function main() {
  const {flags}=parseArgs(process.argv.slice(2)),t=target(flags);
  const round=str(flags,"round"), out=resolve(str(flags,"out")), min=typeof flags.min==="string"?Number(flags.min):0.9;
  if (!PICK_ROUND.test(round) || !(min>0 && min<=1)) throw new Error("bad --round or --min");
  if (existsSync(out)) throw new Error("--out exists; choose a new file");
  const items=d1Query<ItemRow>(t,`SELECT id,line_id,work_id,crop_sha256,candidates,gold FROM pick_items
    WHERE round=${lit(round)} AND candidates IS NOT NULL ORDER BY slice,ord`)[0] ?? [];
  const answers=d1Query<AnswerRow>(t,`SELECT a.item_id,a.reviewer_id,a.choice FROM pick_valid_answers a
    JOIN pick_items i ON i.id=a.item_id WHERE i.round=${lit(round)} AND i.candidates IS NOT NULL`)[0] ?? [];
  const {lines,accuracy}=aggregate(items,answers,min);
  writeFileSync(out,lines.map(l=>JSON.stringify(l)).join("\n")+(lines.length?"\n":""),{mode:0o600,flag:"wx"});
  const q=(p:number)=>accuracy.length?Math.round(accuracy[Math.floor((accuracy.length-1)*p)]!*100)/100:null;
  console.log({round,items:items.length,withAnswers:lines.length,decided:lines.filter(l=>l.decided).length,
    none:lines.filter(l=>l.answer===null).length,raters:accuracy.length,accuracySpread:{min:q(0),median:q(.5),max:q(1)},out});
}
if (process.argv[1] && resolve(process.argv[1])===resolve(import.meta.filename)) {
  try { main(); } catch(e) { console.error("pick-choose export failed:",e instanceof Error?e.message:"error"); process.exitCode=1; }
}
