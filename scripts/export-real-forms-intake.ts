/** Collect private custody pointers for eval. This does not read images or reference text. */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { realFormPageId, type RealFormSplit } from "../src/shared/real-forms";
import { parseArgs, str, target } from "./lib/args";
import { lit } from "./lib/sql";
import { d1Query } from "./lib/wrangler";

type Assignment = {writerId:string; taskId:string; family:number; physicalPage:number; split:RealFormSplit;
  sheetSha256:string; referenceSha256:string; expectedLines:number};
type Plan = {registrationSha256:string; manifestSha256:string; assignments:Assignment[]};
type Submission = {writer_id:string; task_id:string; split:RealFormSplit; reference_sha256:string;
  content_sha256:string; storage_key:string};

const sha = /^[a-f0-9]{64}$/;
const {flags} = parseArgs(process.argv.slice(2));
const raw = readFileSync(str(flags,"plan"));
if (createHash("sha256").update(raw).digest("hex") !== str(flags,"plan-sha256")) {
  throw new Error("prepared assignments do not match their private SHA-256 pin");
}
const plan = JSON.parse(raw.toString("utf8")) as Plan;
if (!sha.test(plan.registrationSha256) || !sha.test(plan.manifestSha256) ||
    !Array.isArray(plan.assignments) || !plan.assignments.length) throw new Error("invalid private assignment index");
const ids = new Set<string>();
const index = new Map<string,Assignment>();
for (const assignment of plan.assignments) {
  const key = `${assignment.writerId}/${assignment.taskId}`;
  if (!/^cw-[a-f0-9]{32}$/.test(assignment.writerId) || index.has(key) ||
      (assignment.split !== "dev" && assignment.split !== "eval_open") ||
      assignment.taskId !== realFormPageId(assignment.family,assignment.physicalPage) ||
      !sha.test(assignment.sheetSha256) || !sha.test(assignment.referenceSha256) ||
      !Number.isInteger(assignment.expectedLines) || assignment.expectedLines < 1) throw new Error("invalid task pointer");
  ids.add(assignment.writerId);
  index.set(key,assignment);
}
const [rows = []] = d1Query<Submission>(target(flags),`
  SELECT s.writer_id,s.task_id,e.split,s.reference_sha256,s.content_sha256,s.storage_key
  FROM contributor_submissions s JOIN contributor_enrolments e ON e.writer_id=s.writer_id
  WHERE s.kind='form' AND s.policy_licence='private_eval_only' AND e.withdrawn_at IS NULL
    AND e.purged_at IS NULL AND e.writer_id IN (${[...ids].map(id=>lit(id)).join(",")})
  ORDER BY e.split,s.writer_id,s.task_id
`);
const submissions = rows.map(row => {
  const assigned = index.get(`${row.writer_id}/${row.task_id}`);
  const prefix = `contributor-v1/quarantine/${row.writer_id}/`;
  if (!assigned || row.split !== assigned.split || row.reference_sha256 !== assigned.referenceSha256 ||
      !sha.test(row.content_sha256) || !row.storage_key?.startsWith(prefix) ||
      !/^[a-f0-9]{32}$/.test(row.storage_key.slice(prefix.length))) throw new Error("capture does not match the private assignment");
  return {...assigned,bucket:row.split === "dev" ? "CONTRIBUTOR_DEV_MEDIA" : "CONTRIBUTOR_EVAL_MEDIA",
    captureKey:row.storage_key,captureSha256:row.content_sha256,
    referenceKey:`contributor-v1/real-forms/form-references/${assigned.referenceSha256}.json`};
});
writeFileSync(str(flags,"out"),JSON.stringify({schema:"heocr.forms_inv.real_intake.v1",
  registrationSha256:plan.registrationSha256,manifestSha256:plan.manifestSha256,submissions},null,2)+"\n",
  {mode:0o600,flag:"wx"});
console.log(`${submissions.length} private capture pointers`);
