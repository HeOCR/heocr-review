/** Verify one existing admitted bundle and emit its staging registry and public catalogue entry. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs, str } from "./lib/args";
import { verifyPrintPackAdmission } from "./lib/print-pack-intake";
import { printPackPdfKey } from "../src/shared/contribute-packs";

const {flags} = parseArgs(process.argv.slice(2));
const bundle = str(flags,"bundle"), out = str(flags,"out");
const download = new URL(str(flags,"download"));
if (download.protocol !== "https:" || download.username || download.password) throw new Error("expected a public HTTPS PDF URL");
const manifestBytes = readFileSync(join(bundle,"manifest.json"));
const admissionBytes = readFileSync(join(bundle,"admission.json"));
const {manifest,manifestSha256,admissionSha256,pdfSha256} = verifyPrintPackAdmission(manifestBytes,admissionBytes);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const pdf = readFileSync(join(bundle,"pack.pdf"));
if (pdf.subarray(0,5).toString("ascii") !== "%PDF-" || sha256(pdf) !== manifest.pdf_sha256) throw new Error("PDF does not match the admitted pack");
const captures = manifest.pages.filter(page => page.role === "capture");
for (const pin of new Set(captures.map(page => page.reference_sha256!))) {
  const bytes = readFileSync(join(bundle,"refs",`${pin}.json`));
  if (sha256(bytes) !== pin) throw new Error("page reference does not match the admitted pack");
  JSON.parse(bytes.toString("utf8"));
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value,null,2)+"\n");
const schema = "heocr.print_pack_registry.v1";
const prior = flags.registry ? JSON.parse(readFileSync(str(flags,"registry"),"utf8")) as {
  schema:string; packs:Record<string,{manifest_sha256:string;admission_sha256:string;pdf_sha256?:string}>;
} : {schema,packs:{}};
if (prior?.schema !== schema || !prior.packs || typeof prior.packs !== "object" || Array.isArray(prior.packs)) throw new Error("invalid prior registry");
const id = manifest.package_id, existing = prior.packs[id];
if (existing && (existing.manifest_sha256 !== manifestSha256 || existing.admission_sha256 !== admissionSha256)) {
  throw new Error("a published package id stays bound to its original manifest; assign a fresh id");
}
const entry = {manifest_sha256:manifestSha256,admission_sha256:admissionSha256,...(pdfSha256 ? {pdf_sha256:pdfSha256} : {})};
const registry = encode({schema,packs:{...prior.packs,[id]:entry}});
const verbs = {FB:"fill_form",FF:"scan_form",T:"scan_table"} as const;
const family = id.split("-")[0] as keyof typeof verbs;
const catalogue = encode({id,verb:verbs[family],size:captures.length,devices:["phone","scanner","copier"],url:download.href,
  code:id,pages:captures.length,bytes:pdf.length,split:"train",origin:manifest.origin,...entry,pdf_sha256:manifest.pdf_sha256});

mkdirSync(out,{recursive:false,mode:0o700});
for (const [key,bytes] of Object.entries({
  [`contributor-v1/print-pack-registry/${sha256(registry)}.json`]:registry,
  [`contributor-v1/print-pack-admissions/${admissionSha256}.json`]:admissionBytes,
  ...(pdfSha256 ? {[printPackPdfKey(pdfSha256)]:pdf} : {}),
  "catalogue-entry.json":catalogue,
})) {
  const path = join(out,key);
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  writeFileSync(path,bytes,{mode:0o600,flag:"wx"});
}
console.log(`${id}: ${captures.length} capture pages; registry SHA-256 ${sha256(registry)}`);
