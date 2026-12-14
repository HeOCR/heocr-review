import type { ContributorSplit } from "./contributor";

const sha = /^[a-f0-9]{64}$/;
const familyId = /^[a-f0-9]{16}$/;
export type RealFormSplit = "dev" | "eval_open";
export type RealFormPart = { family: number; pageNumber: number; expectedLines: number };
export type RealFormFamily = { number: number; id: string; sheetSha256: string; pages: number; split: RealFormSplit };
export type RealFormsRound = {
  registrationSha256: string;
  statutoryCheckSha256: string;
  families: RealFormFamily[];
};
type RealFormsPlan = {realForms?:RealFormsRound; writers:{
  id:string; writerAccount:string; split:ContributorSplit;
  tasks:{kind:string; page:string; sheetSha256?:string; realForm?:RealFormPart}[];
}[]};
export const realFormLineLimit = 250;
export const realFormPageId = (family: number, page: number) => `FI-REAL-${String(family).padStart(2,"0")}-P${page}`;

export function validRealFormsRound(manifest: RealFormsPlan): boolean {
  const round = manifest.realForms;
  if (!round || !sha.test(round.registrationSha256) || !sha.test(round.statutoryCheckSha256) ||
      !Array.isArray(round.families) || round.families.length !== 16) return false;
  const families = new Map<number, RealFormFamily>();
  const ids = new Set<string>();
  for (const family of round.families) {
    if (!family || !Number.isInteger(family.number) || family.number < 1 || family.number > 16 ||
        families.has(family.number) || !familyId.test(family.id) || ids.has(family.id) ||
        !sha.test(family.sheetSha256) || !family.sheetSha256.startsWith(family.id) ||
        !Number.isInteger(family.pages) || family.pages < 1 || family.pages > 3 ||
        (family.split !== "dev" && family.split !== "eval_open") ||
        (family.number > 8 && family.split !== "eval_open")) return false;
    families.set(family.number,family);
    ids.add(family.id);
  }
  const counts = {dev:{writers:0,lines:0},eval_open:{writers:0,lines:0}};
  const covered = new Set<number>();
  const accounts = new Set<string>(), idsByWriter = new Set<string>();
  for (const writer of manifest.writers) {
    if ((writer.split !== "dev" && writer.split !== "eval_open") ||
        !/^cw-[a-f0-9]{32}$/.test(writer.id) || idsByWriter.has(writer.id) ||
        !/^rv_[a-f0-9]{8}$/.test(writer.writerAccount) || accounts.has(writer.writerAccount)) return false;
    idsByWriter.add(writer.id);
    accounts.add(writer.writerAccount);
    counts[writer.split].writers++;
    const assigned = new Set<number>();
    const pages = new Set<string>();
    for (const task of writer.tasks) {
      if (task.kind !== "form" || !task.realForm) return false;
      const part = task.realForm;
      const family = families.get(part.family);
      if (!family || writer.split !== family.split || task.sheetSha256 !== family.sheetSha256 ||
          !Number.isInteger(part.pageNumber) || part.pageNumber < 1 || part.pageNumber > family.pages ||
          task.page !== realFormPageId(part.family,part.pageNumber) || pages.has(task.page) ||
          !Number.isInteger(part.expectedLines) || part.expectedLines < 1 || part.expectedLines > 60) return false;
      assigned.add(part.family);
      pages.add(task.page);
      covered.add(part.family);
      counts[writer.split].lines += part.expectedLines;
    }
    if (assigned.size < 2 || assigned.size > 3) return false;
  }
  return covered.size === families.size &&
    Object.values(counts).every(({writers,lines}) => writers >= 4 && lines <= realFormLineLimit);
}

export function fictionalId(value: string): boolean {
  return /^[0-9]{9}$/.test(value) && [...value].reduce((sum,digit,index) => {
    const n = Number(digit) * (1 + index % 2);
    return sum + (n > 9 ? n - 9 : n);
  },0) % 10 !== 0;
}

export function validRealFormValue(kind: unknown, value: string): boolean {
  if (kind === "id") return fictionalId(value);
  if (kind === "phone") return /^000[0-9]{6}$/.test(value);
  return kind === "text" && (!/^[0-9]{9}$/.test(value) || fictionalId(value));
}
