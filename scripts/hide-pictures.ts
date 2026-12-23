/**
 * Take single pictures out of the public task queue. Items, votes and exports are not touched.
 *
 *   npx tsx scripts/hide-pictures.ts --list <json array of picture SHA-256> --expect <count> [--target production --yes-production]
 *
 * Every picture must already be in a public task item, so a wrong list stops before anything is written. Keep the list
 * and the reason out of this repository. Showing a picture again needs the maintainer's yes.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, str, target } from "./lib/args";
import { d1File, d1Query } from "./lib/wrangler";

export function readList(text: string, expected: number): string[] {
  const list: unknown = JSON.parse(text);
  if (!Array.isArray(list) || !list.every((s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s))) {
    throw new Error("the list must be a JSON array of SHA-256 values");
  }
  if (new Set(list).size !== list.length || list.length !== expected) throw new Error(`expected ${expected} different pictures, got ${new Set(list).size}`);
  return list as string[];
}

export const hideSql = (list: string[], now: string) =>
  list.map((sha) => `INSERT OR IGNORE INTO hidden_pictures(sha256,hidden_at) VALUES ('${sha}','${now}');`).join("\n");

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const t = target(flags);
  const list = readList(readFileSync(str(flags, "list"), "utf8"), Number(str(flags, "expect")));
  const inList = `json_extract(m.value,'$.sha256') IN (${list.map((sha) => `'${sha}'`).join(",")})`;
  const known = d1Query<{ n: number }>(t, `SELECT COUNT(DISTINCT json_extract(m.value,'$.sha256')) AS n
    FROM public_task_items i, json_each(i.media) m WHERE ${inList}`)[0]![0]!.n;
  if (known !== list.length) throw new Error(`only ${known} of ${list.length} pictures are in public task items; nothing was hidden`);
  const count = () => d1Query<{ public: number; owner: number }>(t, `SELECT
    (SELECT COUNT(*) FROM public_task_due i WHERE EXISTS(SELECT 1 FROM json_each(i.media) m WHERE ${inList})) AS public,
    (SELECT COUNT(*) FROM admitted_task_due i WHERE EXISTS(SELECT 1 FROM json_each(i.media) m WHERE ${inList})) AS owner`)[0]![0]!;
  const before = count();
  const dir = mkdtempSync(join(tmpdir(), "hide-pictures-"));
  try {
    writeFileSync(join(dir, "hide.sql"), hideSql(list, new Date().toISOString()));
    d1File(t, join(dir, "hide.sql"));
  } finally { rmSync(dir, { recursive: true }); }
  const after = count();
  console.log(JSON.stringify({ pictures: list.length, tasks_offered: { before, after } }));
  if (after.public || after.owner) throw new Error("some listed pictures are still offered");
}

if (process.argv[1]?.endsWith("hide-pictures.ts")) main();
