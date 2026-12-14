/** Prepare private inventory or a cleared FORMS-INV round. No remote writes or enablement. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { realFormPageId, validRealFormsRound, validRealFormValue, type RealFormFamily, type RealFormSplit } from "../src/shared/real-forms";
import { parseArgs, str } from "./lib/args";

const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const serialize = (value: unknown) => JSON.stringify(value,null,2)+"\n";
const contributorRoot = "contributor-v1/";
type Field = {id:string; label:string; value:string; valueKind:"text"|"id"|"phone"};
type Writer = {
  id:string; account:string; split:RealFormSplit;
  families:{number:number; pages:{number:number; fields:Field[]}[]}[];
};
type Approval = {
  schema:"heocr.forms_inv.real_allocation.v1"; registrationSha256:string; statutoryCheckSha256:string;
  leadGo:string; testOnlyFamilies:number[]; rosterCheckedAgainstTrain:true; rosterCheckedAgainstInventedForms:true;
  consent:{version:string; he:string; en:string}; writers:Writer[];
};

const {flags} = parseArgs(process.argv.slice(2));
const blanks = resolve(str(flags,"blanks")), out = resolve(str(flags,"out"));
// Pass the exact restricted-eval registration in on stdin. It is never copied into the output.
const registration = readFileSync(0);
const registrationSha256 = sha(registration);
if (registrationSha256 !== str(flags,"registration-sha256")) throw new Error("registration bytes do not match the eval pin");
const matches = [...registration.toString("utf8").matchAll(
  /^\| (\d\d) \| `([0-9a-f]{16})` \| https:\/\/www\.gov\.il\/BlobFolder\/\S+\.pdf \|$/gm,
)];
if (matches.length !== 16 || matches.some((match,index) => Number(match[1]) !== index + 1)) {
  throw new Error("registration must contain the sixteen numbered government blank families");
}
const families = matches.map(match => {
  const number = Number(match[1]), id = match[2]!;
  const filename = `${match[1]}-${id}.pdf`;
  const pdf = readFileSync(join(blanks,filename));
  const sheetSha256 = sha(pdf);
  if (!sheetSha256.startsWith(id) || pdf.subarray(0,5).toString() !== "%PDF-") {
    throw new Error(`family ${number} does not match the registered blank`);
  }
  const info = execFileSync("pdfinfo",[join(blanks,filename)],{encoding:"utf8",env:{...process.env,LC_ALL:"C"}});
  const pages = Number(/^Pages:\s+(\d+)$/m.exec(info)?.[1]);
  if (![1,2,3].includes(pages)) throw new Error(`family ${number} does not have one to three physical pages`);
  return {number,id,filename,sheetSha256,pages};
});

const allocation = flags.allocation ? readFileSync(str(flags,"allocation")) : undefined;
const approval = allocation ? JSON.parse(allocation.toString("utf8")) as Approval : undefined;
if (approval && (approval.schema !== "heocr.forms_inv.real_allocation.v1" ||
    approval.registrationSha256 !== registrationSha256 || !/^[0-9a-f]{64}$/.test(approval.statutoryCheckSha256) ||
    approval.rosterCheckedAgainstTrain !== true || approval.rosterCheckedAgainstInventedForms !== true ||
    !Array.isArray(approval.testOnlyFamilies) || new Set(approval.testOnlyFamilies).size !== approval.testOnlyFamilies.length ||
    approval.testOnlyFamilies.some(n => !Number.isInteger(n) || n < 1 || n > 8))) {
  throw new Error("a cleared allocation must pin the registration and statutory check and certify TRAIN and invented-form exclusions");
}
if (existsSync(out)) throw new Error("use a new private output directory");
const stage = mkdtempSync(join(dirname(out),".real-forms-"));
function put(path: string, bytes: string | Uint8Array) {
  const target = join(stage,path);
  mkdirSync(dirname(target),{recursive:true,mode:0o700});
  if (!existsSync(target)) writeFileSync(target,bytes,{mode:0o600,flag:"wx"});
}
function escaped(value: string) {
  return value.replace(/[&<>"']/g,ch => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"})[ch]!);
}
try {
  if (!approval || !allocation) {
    put("inventory.json",serialize({
      registrationSha256, status:"awaiting_statutory_check_and_cleared_allocation", families,
      proposedSlots:{dev:[[1,2],[3,4],[5,6],[7,8]],test:[[9,10],[11,12],[13,14],[15,16]]},
    }));
  } else {
    const plan = families.map(family => ({...family,
      split:family.number > 8 || approval.testOnlyFamilies.includes(family.number) ? "eval_open" : "dev",
    } satisfies RealFormFamily & {filename:string}));
    const consent = approval.consent;
    if (!consent || !/^[A-Za-z0-9_-]{1,64}$/.test(consent.version) || !/^[A-Za-z0-9_-]{1,64}$/.test(approval.leadGo) ||
        [consent.he,consent.en].some(value => typeof value !== "string" || !value.trim() || value.length > 12000)) {
      throw new Error("supply approved bilingual private consent");
    }
    if (!Array.isArray(approval.writers) || approval.writers.length < 8 || approval.writers.length > 64) throw new Error("missing cleared roster");
    const copy = {he:{text:consent.he,sha256:sha(consent.he)},en:{text:consent.en,sha256:sha(consent.en)}};
    const rows: {writerId:string; taskId:string; family:number; physicalPage:number; split:RealFormSplit;
      sheetSha256:string; referenceSha256:string; expectedLines:number}[] = [];
    const manifest = {
      schema:"heocr.contributor.v1",approval:{evalSplitSha256:sha(allocation),leadGo:approval.leadGo},
      policy:{version:consent.version,licence:"private_eval_only",guardian:copy,assent:copy},
      realForms:{registrationSha256,statutoryCheckSha256:approval.statutoryCheckSha256,
        families:plan.map(({number,id,sheetSha256,pages,split}) => ({number,id,sheetSha256,pages,split}))},
      writers:approval.writers.map(writer => {
        if (!/^cw-[a-f0-9]{32}$/.test(writer.id) || (writer.split !== "dev" && writer.split !== "eval_open") ||
            new Set(writer.families.map(f => f.number)).size !== writer.families.length) throw new Error("invalid writer or duplicate family");
        const guides: string[] = [];
        const tasks = writer.families.flatMap(assignment => {
          const family = plan.find(f => f.number === assignment.number);
          if (!family || family.split !== writer.split || !assignment.pages.length) throw new Error("family is outside the writer's approved split");
          const base = `${writer.split}/${contributorRoot}real-forms`;
          put(`${base}/sheets/${family.sheetSha256}.pdf`,readFileSync(join(blanks,family.filename)));
          return assignment.pages.map(part => {
            if (!Number.isInteger(part.number) || part.number < 1 || part.number > family.pages ||
                !part.fields.length || part.fields.length > 60 ||
                new Set(part.fields.map(field => field.id)).size !== part.fields.length ||
                part.fields.some(field => !/^[A-Za-z0-9_-]{1,64}$/.test(field.id) ||
                  !field.label?.trim() || field.label.length > 160 ||
                  !field.value?.trim() || field.value !== field.value.trim() || field.value.length > 240 ||
                  /[\p{Cc}\p{Cf}]/u.test(field.label+field.value) ||
                  !validRealFormValue(field.valueKind,field.value))) throw new Error("invalid page or fictional field assignment");
            const page = realFormPageId(family.number,part.number);
            const reference = serialize({schema:"heocr.contributor.form_reference.v1", page,
              worksheetSha256:family.sheetSha256,fields:part.fields});
            const referenceSha256 = sha(reference);
            put(`${base}/form-references/${referenceSha256}.json`,reference);
            rows.push({writerId:writer.id,taskId:page,family:family.number,physicalPage:part.number,split:writer.split,
              sheetSha256:family.sheetSha256,referenceSha256,expectedLines:part.fields.length});
            guides.push(`<section><h2 dir="ltr">${page} · ${part.number}/${family.pages}</h2><dl>${
              part.fields.map(field => `<dt>${escaped(field.label)}</dt><dd dir="auto">${escaped(field.value)}</dd>`).join("")}</dl></section>`);
            return {id:page,page,kind:"form",pack:"FORMS-INV",variant:"worksheet",sheetSha256:family.sheetSha256,
              referenceSha256,realForm:{family:family.number,pageNumber:part.number,expectedLines:part.fields.length}} as const;
          });
        });
        put(`guides/${writer.id}.html`,`<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><title>ערכים להעתקה</title>
<style>@page{size:A4;margin:18mm}body{font:14pt sans-serif}section{break-before:page}section:first-of-type{break-before:auto}dd{margin-block-end:8pt;white-space:pre-wrap}dt{font-weight:bold}dt,dd{break-inside:avoid}</style>
<h1>ערכים להעתקה</h1><p>העתיקו רק את הערכים שמופיעים כאן לעמוד המסומן. השאירו את שאר השדות ריקים.</p>${guides.join("\n")}</html>\n`);
        return {id:writer.id,writerAccount:writer.account,guardianAccount:null,ageBand:"18_plus",split:writer.split,tasks};
      }),
    };
    if (!validRealFormsRound(manifest)) throw new Error("allocation violates the registered split, roster, family coverage or line limits");
    const raw = serialize(manifest), pin = sha(raw);
    put(`eval_open/${contributorRoot}heldout-forms/${pin}.json`,raw);
    const lineCounts = Object.fromEntries((["dev","eval_open"] as const).map(split => [split,
      rows.filter(row => row.split === split).reduce((count,row) => count+row.expectedLines,0)]));
    put("eval-receipts.json",serialize({registrationSha256,manifestSha256:pin,lineCounts,assignments:rows}));
    console.log(`Inactive manifest ${pin}; planned lines ${JSON.stringify(lineCounts)}`);
  }
  renameSync(stage,out);
} finally {
  if (existsSync(stage)) rmSync(stage,{recursive:true});
}
