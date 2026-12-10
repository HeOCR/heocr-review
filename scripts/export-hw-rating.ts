/**
 * Export a handwriting rating round (docs/runbooks/hw-rating.md) as hw_ratings_export.v1, written in mode 0600.
 *
 *   npx tsx scripts/export-hw-rating.ts --session <id> --out <file> [--target local|production --yes-production]
 *
 * It reads D1 only. The app has no export route.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { HW_BATCHES_SQL, HW_EXPORT_SQL, hwExport, ocrReviewExport, type HwBatchRow, type HwExportRow } from "../src/tasks/hw_rating/schema";
import type { HwMode } from "../src/shared/hw_rating";
import { parseArgs, str, target } from "./lib/args";
import { inline, lit } from "./lib/sql";
import { d1Query } from "./lib/wrangler";

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const t = target(flags);
  const session = str(flags, "session");
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(session)) throw new Error("invalid --session");
  const out = str(flags, "out");
  const [[meta] = []] = d1Query<{ id: string; title: string; manifest_sha256: string; trials: number; mode: HwMode }>(t,
    `SELECT id, title, manifest_sha256, trials, mode FROM hw_rating_sessions WHERE id=${lit(session)}`);
  if (!meta) throw new Error(`no round ${session}`);
  const [rows] = d1Query<HwExportRow>(t, inline(HW_EXPORT_SQL, session));
  const [items] = d1Query<{ item_id: string; unit: "glyph" | "line"; sha256: string; meta_json: string }>(t,
    `SELECT item_id, unit, sha256, meta_json FROM hw_rating_items WHERE session_id=${lit(session)} ORDER BY item_id`);
  const [batches] = d1Query<HwBatchRow>(t, inline(HW_BATCHES_SQL, session));
  const ratings = hwExport(meta, rows ?? [], items ?? [], new Date().toISOString(), batches ?? []);
  const data = meta.mode === "rating" ? ratings : ocrReviewExport(meta.mode, ratings);
  writeFileSync(out, JSON.stringify(data, null, 1) + "\n", { mode: 0o600 });
  chmodSync(out, 0o600);
  console.log(`${out}: ${ratings.answers.length} answers by ${ratings.raters.length} rater(s) on ${meta.trials} trials`);
}

try { main(); } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); }
