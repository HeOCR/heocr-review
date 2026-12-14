import { PACK_DIGEST, packOrigin, packRecord, type PackRecord } from "../../shared/contribute-packs";
import { gone, pinnedJSON } from "../contributor/config";

export type PackBinding = {id:string; record:PackRecord; manifestSha256:string; admissionSha256:string};

/** Only a pinned TRAIN registry and eval's exact receipt can enable a new package. */
export async function admittedPack(bucket: R2Bucket, pin: string | undefined, id: string, manifest: string) {
  const record = packRecord(id);
  if (!record || !pin || !PACK_DIGEST.test(pin) || !PACK_DIGEST.test(manifest)) throw gone();
  const registry = await pinnedJSON(bucket,"print-pack-registry",pin,64 * 1024) as {
    schema?:string; packs?:Record<string,{manifest_sha256?:string;admission_sha256?:string}>;
  } | null;
  const entry = registry?.schema === "heocr.print_pack_registry.v1" ? registry.packs?.[id] : undefined;
  const admissionSha256 = entry?.admission_sha256;
  if (entry?.manifest_sha256 !== manifest || !admissionSha256 || !PACK_DIGEST.test(admissionSha256)) throw gone();
  const admission = await pinnedJSON(bucket,"print-pack-admissions",admissionSha256,16 * 1024) as {
    schema?:string; package_id?:string; manifest_sha256?:string; split?:string; origin?:unknown;
  } | null;
  if (admission?.schema !== "heocr.print_pack_admission.v1" || admission.package_id !== id ||
      admission.manifest_sha256 !== manifest || admission.split !== "train" || !packOrigin(admission.origin)) throw gone();
  return {id,record,manifestSha256:manifest,admissionSha256} satisfies PackBinding;
}
