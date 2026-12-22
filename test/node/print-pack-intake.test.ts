import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { bindPrintPack, validatePrintPack } from "../../scripts/lib/print-pack-intake";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const fixture = () => ({schema:"heocr.print_pack_manifest.v1",package_id:"FB-02-01",split:"train",origin:"own_synthetic",
  source:"authored fixture",pdf_sha256:sha("pdf"),pages:[
    {pdf_page:1,code:"FI-A01",role:"capture",reference_sha256:sha("ref1")},
    {pdf_page:2,code:"FI-A02",role:"capture",reference_sha256:sha("ref2")},
    {pdf_page:3,code:"FI-VALUES",role:"values"},
  ], print_proof:{actual:{min_code_margin_mm:13,decoded_pages:3},fit:{min_code_margin_mm:12,decoded_pages:3}}});

it("requires separate values sheets, unique codes, and coverage at both print scales", () => {
  const valid = fixture();
  expect(validatePrintPack(valid).pages).toHaveLength(3);
  expect(() => validatePrintPack({...valid,split:"dev"})).toThrow(/TRAIN/);
  expect(() => validatePrintPack({...valid,print_proof:{...valid.print_proof,fit:{min_code_margin_mm:11.9,decoded_pages:3}}}))
    .toThrow(/12 mm/);
  expect(() => validatePrintPack({...valid,pages:[...valid.pages.slice(0,2),{...valid.pages[2],code:"FI-A01"}]})).toThrow(/repeated/);
  expect(() => validatePrintPack({...valid,pages:[...valid.pages.slice(0,2),{...valid.pages[2],role:"instructions"}]})).toThrow(/attached values/);
});

it("binds exact capture references, ignores the values sheet and rejects unknown or misrouted codes", () => {
  const manifest = fixture(), json = JSON.stringify(manifest), manifest_sha256 = sha(json);
  const admission = JSON.stringify({schema:"heocr.print_pack_admission.v1",package_id:manifest.package_id,
    manifest_sha256,split:"train",origin:manifest.origin});
  const key = "fixture/file.pdf";
  const file = {key, package:manifest.package_id, train_record:"forms-inv-fill",pack_manifest_sha256:manifest_sha256,
    pack_admission_sha256:sha(admission),sanitized_sha256:sha("capture"),mime:"application/pdf",adult:"confirmed",consent_sha256:sha("consent")};
  const intake = {schema:"heocr.contribute_intake.v1",bucket:"train",files:[file]};
  const match = (code:string, row = intake) => bindPrintPack(Buffer.from(json),Buffer.from(admission),row,[
    {key,file_page:1,code},{key,file_page:2,code:"FI-VALUES"},
  ]);
  expect(match("FI-A01")).toMatchObject({train_record:"forms-inv-fill",auxiliary_pages:1,captures:[ // the mark must survive the match
    expect.objectContaining({writer:"unknown"})]});
  expect(match("FI-A01")).toMatchObject({captures:[
    {source_pdf_page:1,reference_sha256:sha("ref1"),page_code:"FI-A01"},
  ]});
  expect(() => match("TT1-001")).toThrow(/does not match/);
  expect(() => match("FI-A01",{...intake,files:[{...file,train_record:"public-tables"}]})).toThrow(/does not match/);
  expect(() => match("FI-A01",{...intake,bucket:"sealed"})).toThrow(/TRAIN intake/);
});
