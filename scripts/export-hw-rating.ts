/**
 * Export a handwriting rating round (docs/runbooks/hw-rating.md) as hw_ratings_export.v1, written in mode 0600.
 *
 *   npx tsx scripts/export-hw-rating.ts --session <id> --out <file> [--target local|production --yes-production]
 *
 * It reads D1 only. The app has no export route.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { HW_BATCHES_SQL, HW_EXPORT_SQL, HW_EXPORT_WITH_NOTES_SQL, OCR_EXPORT_SQL, devReferenceCorrections, hwExport,
  ocrReviewExport, type HwBatchRow, type HwExportRow, type OcrExportRow } from "../src/tasks/hw_rating/schema";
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
  const correctionsOut = str(flags, "reference-corrections-out", "");
  const [[meta] = []] = d1Query<{ id: string; title: string; manifest_sha256: string; trials: number; mode: HwMode;
    notes_enabled?: number }>(t, `SELECT * FROM hw_rating_sessions WHERE id=${lit(session)}`);
  if (!meta) throw new Error(`no round ${session}`);
  if (meta.mode === "paint") throw new Error("Use scripts/export-hw-paint.ts for paint rounds");
  if (correctionsOut && (meta.mode !== "error_triage" || resolve(out) === resolve(correctionsOut))) {
    throw new Error("--reference-corrections-out needs an error-triage round and a separate file");
  }
  const [items] = d1Query<{ item_id: string; unit: "glyph" | "line"; sha256: string; meta_json: string }>(t,
    `SELECT item_id, unit, sha256, meta_json FROM hw_rating_items WHERE session_id=${lit(session)} ORDER BY item_id`);
  const exportedAt = new Date().toISOString();
  if (meta.mode === "rating") {
    const includeNotes = meta.notes_enabled === 1;
    const [rows] = d1Query<HwExportRow>(t, inline(includeNotes ? HW_EXPORT_WITH_NOTES_SQL : HW_EXPORT_SQL, session));
    const [batches] = d1Query<HwBatchRow>(t, inline(HW_BATCHES_SQL, session));
    const ratings = hwExport(meta, rows ?? [], items ?? [], exportedAt, batches ?? [], includeNotes);
    writePrivate(out, ratings);
    console.log(`${out}: ${ratings.answers.length} answers by ${ratings.raters.length} rater(s) on ${meta.trials} trials`);
    return;
  }
  const [rows] = d1Query<OcrExportRow>(t, inline(OCR_EXPORT_SQL, session));
  const data = ocrReviewExport(meta.mode, meta, rows ?? [], items ?? [], exportedAt);
  if (correctionsOut) writePrivate(correctionsOut, devReferenceCorrections(meta, rows ?? [], items ?? [], exportedAt));
  writePrivate(out, data);
  console.log(`${out}: ${data.judgments.length} judgments, ${data.skipped} skips and ${data.notes.length} notes on ${meta.trials} trials`);
}

function writePrivate(path: string, data: unknown) {
  writeFileSync(path, JSON.stringify(data, null, 1) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}
try { main(); } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); }
