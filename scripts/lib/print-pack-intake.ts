import { createHash } from "node:crypto";
import { NEW_PACK_ID, PACK_DIGEST, packOrigin, packRecord, type PackOrigin } from "../../src/shared/contribute-packs";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const pageCode = /^[A-Z0-9]+(?:-[A-Z0-9]+){1,7}$/;

type Page = {pdf_page:number; code:string; role:"capture"|"values"|"instructions"; reference_sha256?:string};
type PrintCheck = {min_code_margin_mm:number; decoded_pages:number};
type Manifest = {schema:"heocr.print_pack_manifest.v1"; package_id:string; split:"train"; origin:PackOrigin;
  source:string; pdf_sha256:string; pages:Page[]; print_proof:{actual:PrintCheck;fit:PrintCheck}};

export function validatePrintPack(value: unknown) {
  const m = value as Manifest | null;
  const id = m && typeof m.package_id === "string" ? NEW_PACK_ID.exec(m.package_id) : null;
  if (m?.schema !== "heocr.print_pack_manifest.v1" || !id || m.split !== "train" || !packOrigin(m.origin) ||
      typeof m.source !== "string" || !m.source.trim() || !PACK_DIGEST.test(m.pdf_sha256) ||
      !Array.isArray(m.pages) || !m.pages.length || m.pages.length > 150) throw new Error("invalid TRAIN print pack manifest");
  for (const check of [m.print_proof?.actual,m.print_proof?.fit]) {
    if (!check || !Number.isFinite(check.min_code_margin_mm) || check.min_code_margin_mm < 12 ||
        check.decoded_pages !== m.pages.length) throw new Error("every physical page needs a code at least 12 mm inside the page at both print scales");
  }
  const codes = new Set<string>();
  let captures = 0, values = 0;
  for (const [i,page] of m.pages.entries()) {
    if (!page || page.pdf_page !== i + 1 || typeof page.code !== "string" || page.code.length > 80 ||
        !pageCode.test(page.code) || codes.has(page.code)) throw new Error("invalid or repeated printed page code");
    codes.add(page.code);
    if (page.role === "capture") {
      if (!PACK_DIGEST.test(page.reference_sha256 ?? "")) throw new Error("capture page missing exact reference");
      captures++;
    } else {
      if ((page.role !== "values" && page.role !== "instructions") || page.reference_sha256 !== undefined) {
        throw new Error("invalid auxiliary page");
      }
      if (page.role === "values") values++;
    }
  }
  if (captures !== Number(id[2]) || (id[1] === "FB" ? values === 0 : values !== 0)) throw new Error("pack page count or attached values do not match its kind");
  return m;
}

type Receipt = {key:string; package:string; train_record:string; pack_manifest_sha256:string; pack_admission_sha256:string;
  sanitized_sha256:string; mime:string; adult:string; consent_sha256:string};
type Export = {schema:string; bucket:string; files:Receipt[]};
type ReadPage = {key:string; file_page:number; code:string};

export function verifyPrintPackAdmission(manifestBytes: Uint8Array, admissionBytes: Uint8Array) {
  const decoder = new TextDecoder("utf-8",{fatal:true});
  const manifest = validatePrintPack(JSON.parse(decoder.decode(manifestBytes)));
  const manifestSha256 = sha256(manifestBytes), admissionSha256 = sha256(admissionBytes);
  const admission = JSON.parse(decoder.decode(admissionBytes)) as {schema:string; package_id:string;
    manifest_sha256:string; split:string; origin:PackOrigin; pdf_sha256?:string} | null;
  if (admission?.schema !== "heocr.print_pack_admission.v1" || admission.package_id !== manifest.package_id ||
      admission.manifest_sha256 !== manifestSha256 || admission.split !== "train" || admission.origin !== manifest.origin ||
      (admission.pdf_sha256 !== undefined && admission.pdf_sha256 !== manifest.pdf_sha256)) {
    throw new Error("eval admission does not match the manifest");
  }
  return {manifest,manifestSha256,admissionSha256,pdfSha256:admission.pdf_sha256};
}

/** Match an operator's decoded page codes against the exact pack that admitted each TRAIN upload. */
export function bindPrintPack(manifestBytes: Uint8Array, admissionBytes: Uint8Array, intake: Export, pageReads: ReadPage[]) {
  const {manifest,manifestSha256,admissionSha256} = verifyPrintPackAdmission(manifestBytes,admissionBytes);
  if (intake?.schema !== "heocr.contribute_intake.v1" || intake.bucket !== "train" ||
      !Array.isArray(intake.files) || !Array.isArray(pageReads)) throw new Error("expected TRAIN intake and page-code reads");
  const record = packRecord(manifest.package_id)!;
  const matching = intake.files.filter(r => r.package === manifest.package_id && r.pack_manifest_sha256 === manifestSha256);
  const files = new Map(matching.map(r => [r.key,r]));
  const pages = new Map(manifest.pages.map(p => [p.code,p]));
  const seen = new Set<string>();
  let auxiliary = 0;
  const captures = [];
  for (const read of pageReads) {
    const receipt = files.get(read.key);
    const page = pages.get(read.code.trim());
    const slot = `${read.key}/${read.file_page}`;
    if (!receipt || receipt.train_record !== record || receipt.pack_admission_sha256 !== admissionSha256 || !page ||
        !PACK_DIGEST.test(receipt.sanitized_sha256) || receipt.adult !== "confirmed" || !PACK_DIGEST.test(receipt.consent_sha256) ||
        !Number.isSafeInteger(read.file_page) || read.file_page < 1 || (receipt.mime !== "application/pdf" && read.file_page !== 1) || seen.has(slot)) {
      throw new Error("page code, consent, or TRAIN receipt does not match the admitted pack");
    }
    seen.add(slot);
    if (page.role !== "capture") { auxiliary++; continue; }
    // No sign-in on /contribute: handwriting here (a filled form) has no known writer, whatever the export says.
    captures.push({writer:"unknown", key:receipt.key, sanitized_sha256:receipt.sanitized_sha256, file_page:read.file_page, page_code:page.code,
      source_pdf_page:page.pdf_page, reference_sha256:page.reference_sha256, consent_sha256:receipt.consent_sha256});
  }
  return {schema:"heocr.print_pack_intake.v1",split:"train",train_record:record,package_id:manifest.package_id,
    manifest_sha256:manifestSha256,admission_sha256:admissionSha256,auxiliary_pages:auxiliary,captures};
}
