import { PACK_DIGEST, packOrigin, packRecord, printPackPdfKey, type PackRecord } from "../../shared/contribute-packs";
import { gone, pinnedJSON } from "../contributor/config";

export type PackBinding = {id:string; record:PackRecord; manifestSha256:string; admissionSha256:string; pdfSha256?:string};
type RegistryEntry = {manifest_sha256?:string; admission_sha256?:string; pdf_sha256?:string};

async function packRegistry(bucket: R2Bucket, pin: string | undefined) {
  if (!pin || !PACK_DIGEST.test(pin)) throw gone();
  const registry = await pinnedJSON(bucket,"print-pack-registry",pin,64 * 1024) as {
    schema?:string; packs?:Record<string,RegistryEntry>;
  } | null;
  if (registry?.schema !== "heocr.print_pack_registry.v1" || !registry.packs) throw gone();
  return registry.packs;
}

async function admittedEntry(bucket: R2Bucket, id: string, manifest: string, entry: RegistryEntry | undefined) {
  const record = packRecord(id);
  const admissionSha256 = entry?.admission_sha256;
  if (!record || !PACK_DIGEST.test(manifest) || entry?.manifest_sha256 !== manifest ||
      !admissionSha256 || !PACK_DIGEST.test(admissionSha256)) throw gone();
  const admission = await pinnedJSON(bucket,"print-pack-admissions",admissionSha256,16 * 1024) as {
    schema?:string; package_id?:string; manifest_sha256?:string; split?:string; origin?:unknown; pdf_sha256?:string;
  } | null;
  if (admission?.schema !== "heocr.print_pack_admission.v1" || admission.package_id !== id ||
      admission.manifest_sha256 !== manifest || admission.split !== "train" || !packOrigin(admission.origin)) throw gone();
  const pdfSha256 = entry.pdf_sha256;
  if (pdfSha256 !== undefined && (!PACK_DIGEST.test(pdfSha256) || admission.pdf_sha256 !== pdfSha256)) throw gone();
  return {id,record,manifestSha256:manifest,admissionSha256,pdfSha256} satisfies PackBinding;
}

/** Only a pinned TRAIN registry and eval's exact receipt can enable a new package. */
export async function admittedPack(bucket: R2Bucket, pin: string | undefined, id: string, manifest: string) {
  return admittedEntry(bucket,id,manifest,(await packRegistry(bucket,pin))[id]);
}

export async function publishedPacks(bucket: R2Bucket, pin: string | undefined) {
  if (!pin) return [];
  const registry = await packRegistry(bucket,pin);
  const checks = await Promise.allSettled(Object.entries(registry).filter(([,entry]) => entry?.pdf_sha256)
    .map(async ([id,entry]) => {
      const {manifestSha256,admissionSha256,pdfSha256} = await admittedEntry(bucket,id,entry.manifest_sha256 ?? "",entry);
      if (!pdfSha256 || !await bucket.head(printPackPdfKey(pdfSha256))) throw gone();
      return {id,manifest_sha256:manifestSha256,admission_sha256:admissionSha256,pdf_sha256:pdfSha256};
    }));
  return checks.flatMap(check => check.status === "fulfilled" ? [check.value] : []);
}
