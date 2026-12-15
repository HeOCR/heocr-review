/** Public labels only. Operator CLI, no download endpoint or generic table argument. */
import { writeFileSync } from "node:fs";
import { parseArgs, str, target } from "./lib/args";
import { d1Query } from "./lib/wrangler";
import { lit } from "./lib/sql";

const {flags} = parseArgs(process.argv.slice(2));
const round = str(flags,"round");
const stream = str(flags,"stream");
if (!/^[a-zA-Z0-9._-]{1,100}$/.test(round) || !["tasks","ratings"].includes(stream)) {
  throw new Error("Choose --stream tasks or ratings and a --round");
}
const view = stream === "tasks" ? "public_task_export" : "public_rating_export";
const [rows] = d1Query(target(flags), `SELECT item,kind,rater_id,answer,licence,consent_version,owner_dedication${stream==="tasks"?",realism":""}
  FROM ${view} WHERE round_id=${lit(round)} AND length(rater_id)=11
  AND rater_id GLOB 'rv_[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
  ORDER BY item,rater_id`);
if (!rows?.length) throw new Error("No eligible public labels");
writeFileSync(str(flags,"out"),JSON.stringify({schema:"heocr.public_labels.v1",licence:"CC0-1.0",round,stream,labels:rows})+"\n",
  {flag:"wx",mode:0o600});
console.log(rows.length, "public labels");
