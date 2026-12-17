/**
 * The owner's pick-one answers for one round as JSON lines: item_id, line_id, crop_sha256, choice, note, answered_at.
 * Private: no endpoint serves this. Refuses to overwrite an existing file.
 * npx tsx scripts/export-pick-one.ts --round ROUND --out NEW_FILE [--target production --yes-production]
 */
import {existsSync,writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {PICK_ROUND} from "../src/shared/pick-one";
import {parseArgs,str,target} from "./lib/args";
import {lit} from "./lib/sql";
import {d1Query} from "./lib/wrangler";

interface Row {item_id:string; line_id:string; crop_sha256:string; choice:string; note:string; answered_at:string}

function main() {
  const {flags}=parseArgs(process.argv.slice(2)),t=target(flags);
  const round=str(flags,"round"), out=resolve(str(flags,"out"));
  if (!PICK_ROUND.test(round)) throw new Error("bad --round");
  if (existsSync(out)) throw new Error("--out exists; choose a new file");
  const slices=d1Query<{slice:number}>(t,`SELECT slice FROM pick_slices WHERE round=${lit(round)} ORDER BY slice`)[0] ?? [];
  const rows:Row[]=[];
  for (const {slice} of slices) rows.push(...(d1Query<Row>(t,`SELECT a.item_id,i.line_id,i.crop_sha256,a.choice,a.note,a.answered_at
    FROM pick_answers a JOIN pick_items i ON i.id=a.item_id
    WHERE i.round=${lit(round)} AND i.slice=${slice}
    AND a.reviewer_id IN (SELECT reviewer_id FROM review_owner_accounts) ORDER BY i.ord`)[0] ?? []));
  writeFileSync(out,rows.map(r=>JSON.stringify(r)).join("\n")+(rows.length?"\n":""),{mode:0o600,flag:"wx"});
  const by=Object.fromEntries(["A","Gemini","neither"].map(c=>[c,rows.filter(r=>r.choice===c).length]));
  console.log({round,answers:rows.length,...by,out});
}
if (process.argv[1] && resolve(process.argv[1])===resolve(import.meta.filename)) {
  try { main(); } catch(e) { console.error("pick-one export failed:",e instanceof Error?e.message:"error"); process.exitCode=1; }
}
