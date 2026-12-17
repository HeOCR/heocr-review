/**
 * Pick-one answers for one round as JSON lines, one per decided line: item_id, line_id, crop_sha256, choice, note,
 * fix (confirm-mark rounds: choice correct/wrong/unsure, and on "wrong" the fixed line if one was given; type-the-line
 * rounds: choice submit/unreadable/not_one_line, and on "submit" the typed line, NFC; else null), answered_at, source ("owner" or "public") and, for public answers, consent_version and licence (CC0-1.0).
 * Reviewer ids are never exported; answers from dropped raters are left out. Private: no endpoint serves this.
 * Refuses to overwrite an existing file.
 * npx tsx scripts/export-pick-one.ts --round ROUND --out NEW_FILE [--target production --yes-production]
 */
import {existsSync,writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {PICK_ROUND} from "../src/shared/pick-one";
import {parseArgs,str,target} from "./lib/args";
import {lit} from "./lib/sql";
import {exportSql} from "./lib/pick-export";
import {d1Query} from "./lib/wrangler";

interface Row {item_id:string; line_id:string; crop_sha256:string; choice:string; note:string; fix:string|null; answered_at:string;
  source:"owner"|"public"; consent_version:string|null; licence:string|null}

function main() {
  const {flags}=parseArgs(process.argv.slice(2)),t=target(flags);
  const round=str(flags,"round"), out=resolve(str(flags,"out"));
  if (!PICK_ROUND.test(round)) throw new Error("bad --round");
  if (existsSync(out)) throw new Error("--out exists; choose a new file");
  const slices=d1Query<{slice:number}>(t,`SELECT slice FROM pick_slices WHERE round=${lit(round)} ORDER BY slice`)[0] ?? [];
  const rows:Row[]=[];
  for (const {slice} of slices) rows.push(...(d1Query<Row>(t,exportSql(round,slice))[0] ?? []));
  writeFileSync(out,rows.map(r=>JSON.stringify(r)).join("\n")+(rows.length?"\n":""),{mode:0o600,flag:"wx"});
  const count=(f:(r:Row)=>boolean)=>rows.filter(f).length;
  console.log({round,answers:rows.length,owner:count(r=>r.source==="owner"),public:count(r=>r.source==="public"),
    choices:Object.fromEntries([...new Set(rows.map(r=>r.choice))].map(c=>[c,count(r=>r.choice===c)])),fixes:count(r=>r.fix!==null),out});
}
if (process.argv[1] && resolve(process.argv[1])===resolve(import.meta.filename)) {
  try { main(); } catch(e) { console.error("pick-one export failed:",e instanceof Error?e.message:"error"); process.exitCode=1; }
}
