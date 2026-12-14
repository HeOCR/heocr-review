export const TRAIN_RECORDS = {FB:"forms-inv-fill", FF:"forms-inv-prefilled", T:"public-tables"} as const;
export const NEW_PACK_ID = /^(FB|FF|T)-(02|05|10|15|20|30)-(0[1-9]|[1-9]\d)$/;
export const PACK_DIGEST = /^[0-9a-f]{64}$/;
export const PACK_ORIGINS = ["own_synthetic", "cc0", "public_domain"] as const;
export const printPackPdfKey = (sha: string) => `contributor-v1/print-pack-pdfs/${sha}.pdf`;

export type PackRecord = typeof TRAIN_RECORDS[keyof typeof TRAIN_RECORDS];
export type PackOrigin = typeof PACK_ORIGINS[number];

export function packRecord(id: string): PackRecord | undefined {
  const family = NEW_PACK_ID.exec(id)?.[1] as keyof typeof TRAIN_RECORDS | undefined;
  return family && TRAIN_RECORDS[family];
}

export function packOrigin(value: unknown): value is PackOrigin {
  return PACK_ORIGINS.some(origin => origin === value);
}
