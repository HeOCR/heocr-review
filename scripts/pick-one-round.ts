/**
 * Settings of an imported pick-one round.
 * --backfill-sources reads every active slice tar back from TRAIN_CAPTURE_MEDIA, checks its sha256 and stores each
 * item's archive.org scan_url (needed before a round can go public).
 * --public --credit pby opens the round to volunteers; --private closes it (answers and votes are kept).
 * --dash-rule on|off shows or hides the dash/maqaf rule.
 * npx tsx scripts/pick-one-round.ts --round ROUND [--backfill-sources] [--public --credit pby | --private]
 *   [--dash-rule on|off] [--dry-run] [--target production --yes-production]
 */
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {PICK_ROUND,pickObject} from "../src/shared/pick-one";
import {parseArgs,str,target,type Target} from "./lib/args";
import {lit} from "./lib/sql";
import {d1File,d1Query,targetFlags,wrangler} from "./lib/wrangler";
import {CREDITS,roundSql,sourceUrl,tarEntries} from "./import-pick-one";

const sha=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");

/** UPDATE statements setting source_url for one verified slice tar. */
export function sourceSql(round:string,slice:number,tar:Uint8Array,expected:string) {
  if (sha(tar)!==expected) throw new Error(`slice ${slice}: tar sha256 differs`);
  const jsonl=tarEntries(tar).find(e=>/^slice-\d{2,3}\.jsonl$/.test(e.name));
  if (!jsonl) throw new Error(`slice ${slice}: no jsonl`);
  return Buffer.from(tar.subarray(jsonl.offset,jsonl.offset+jsonl.size)).toString("utf8").split("\n").filter(Boolean)
    .flatMap(line=>{ const it=JSON.parse(line), url=sourceUrl(it,String(it.item_id));
      return url?[`UPDATE pick_items SET source_url=${lit(url)} WHERE round=${lit(round)} AND slice=${slice} AND id=${lit(it.item_id)};`]:[]; });
}

function run(t:Target,sql:string[]) {
  const tmp=mkdtempSync(join(tmpdir(),"pick-round-"));
  try { writeFileSync(join(tmp,"r.sql"),sql.join("\n"),{mode:0o600}); d1File(t,join(tmp,"r.sql")); }
  finally { rmSync(tmp,{recursive:true}); }
}

function main() {
  const {flags}=parseArgs(process.argv.slice(2)),t=target(flags),round=str(flags,"round"),dry=flags["dry-run"]===true;
  if (!PICK_ROUND.test(round)) throw new Error("bad --round");
  if (flags.public===true && flags.private===true) throw new Error("--public or --private, not both");
  const credit=flags.public===true?str(flags,"credit"):undefined;
  if (credit!==undefined && !(credit in CREDITS)) throw new Error("--credit must be one of "+Object.keys(CREDITS).join(", "));
  const dash=flags["dash-rule"]; if (dash!==undefined && dash!=="on" && dash!=="off") throw new Error("--dash-rule on|off");
  if (flags["backfill-sources"]===true) {
    const slices=d1Query<{slice:number;tar_sha256:string}>(t,`SELECT slice,tar_sha256 FROM pick_slices WHERE round=${lit(round)} AND active=1 ORDER BY slice`)[0] ?? [];
    for (const {slice,tar_sha256} of slices) {
      const tmp=mkdtempSync(join(tmpdir(),"pick-round-"));
      try {
        wrangler(["r2","object","get","heocr-review-train-captures/"+pickObject(tar_sha256),"--file",join(tmp,"s.tar"),...targetFlags(t)],{remote:t==="production",quiet:true});
        const sql=sourceSql(round,slice,new Uint8Array(readFileSync(join(tmp,"s.tar"))),tar_sha256);
        if (!dry) run(t,sql);
        console.log(`slice ${slice}: ${sql.length} scan links${dry?" (dry run)":""}`);
      } finally { rmSync(tmp,{recursive:true}); }
    }
  }
  const missing=d1Query<{n:number}>(t,`SELECT count(*) n FROM pick_items WHERE round=${lit(round)} AND active=1 AND source_url IS NULL`)[0]?.[0]?.n ?? 0;
  if (credit && missing && !dry) throw new Error(`${missing} active items have no scan link; run --backfill-sources first`);
  const sql=[...roundSql(round,{...(credit?{public:credit as keyof typeof CREDITS}:{}),...(dash?{dashRule:dash==="on"}:{})}),
    ...(flags.private===true?[`UPDATE pick_rounds SET public=0 WHERE round=${lit(round)};`]:[])];
  if (!dry) run(t,sql);
  console.log(d1Query(t,`SELECT round,public,dash_rule,credit_en,(SELECT count(*) FROM pick_items i WHERE i.round=r.round AND i.active=1 AND i.source_url IS NULL) AS no_scan FROM pick_rounds r WHERE round=${lit(round)}`)[0]);
}
if (process.argv[1] && resolve(process.argv[1])===resolve(import.meta.filename)) {
  try { main(); } catch(e) { console.error("pick-one round failed:",e instanceof Error?e.message.slice(0,500):"error"); process.exitCode=1; }
}
