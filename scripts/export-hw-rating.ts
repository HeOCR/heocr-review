/**
 * Export a handwriting rating round (docs/runbooks/hw-rating.md) as JSONL, one row per rater and task, mode 0600.
 *
 *   npx tsx scripts/export-hw-rating.ts --round <id> --out <file.jsonl> [--target local|production --yes-production]
 *
 * It reads D1 only. An admin can download the same file in the app (Download ratings).
 */
import { chmodSync, writeFileSync } from "node:fs";
import { HW_EXPORT_SQL, hwExportLines, type HwExportRow } from "../src/tasks/hw_rating/schema";
import { parseArgs, str, target } from "./lib/args";
import { inline, lit } from "./lib/sql";
import { d1Query } from "./lib/wrangler";

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const t = target(flags);
  const round = str(flags, "round");
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(round)) throw new Error("invalid --round");
  const out = str(flags, "out");
  type Meta = { id: string; round_sha256: string; manifest_sha256: string | null; trials: number };
  const [[meta]] = d1Query<Meta>(t, `SELECT id, round_sha256, manifest_sha256, trials FROM hw_rating_rounds WHERE id=${lit(round)}`) as [[Meta]];
  if (!meta) throw new Error(`no round ${round}`);
  const [rows] = d1Query<HwExportRow>(t, inline(HW_EXPORT_SQL, round));
  const lines = hwExportLines(meta, rows ?? []);
  writeFileSync(out, lines.map((l) => l + "\n").join(""), { mode: 0o600 });
  chmodSync(out, 0o600);
  const raters = new Set((rows ?? []).map((r) => r.rater_id)).size;
  console.log(`${out}: ${lines.length} rows by ${raters} rater(s) on ${meta.trials} trials`);
}

try { main(); } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); }
