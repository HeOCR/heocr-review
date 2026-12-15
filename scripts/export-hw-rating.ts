/**
 * Export a handwriting rating round (docs/runbooks/hw-rating.md) as hw_ratings_export.v1, written in mode 0600.
 *
 *   npx tsx scripts/export-hw-rating.ts --session <id> --out <file> [--target local|production --yes-production]
 *
 * It reads D1 only. The app has no export route.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { letterReport } from "../src/tasks/hw_rating/letters";
import { HW_BATCHES_SQL, HW_EXPORT_SQL, HW_EXPORT_WITH_NOTES_SQL, OCR_EXPORT_SQL, devReferenceCorrections, hwExport,
  ocrReviewExport, type HwBatchRow, type HwExportRow, type OcrExportRow } from "../src/tasks/hw_rating/schema";
import type { HwMode } from "../src/shared/hw_rating";
import { raterQuality, type QualityAnswer } from "../src/tasks/hw_rating/quality";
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
    review_split:"train"|"dev"; notes_enabled?: number }>(t, `SELECT * FROM hw_rating_sessions WHERE id=${lit(session)}`);
  if (!meta) throw new Error(`no round ${session}`);
  if (meta.mode === "paint") throw new Error("Use scripts/export-hw-paint.ts for paint rounds");
  if (correctionsOut && (meta.mode !== "error_triage" || resolve(out) === resolve(correctionsOut))) {
    throw new Error("--reference-corrections-out needs an error-triage round and a separate file");
  }
  const [owners]=d1Query<{reviewer_id:string}>(t,"SELECT reviewer_id FROM review_owner_accounts");
  const ownerIds=new Set(owners?.map(row=>row.reviewer_id));

  const [items] = d1Query<{ item_id: string; unit: "glyph" | "line"; sha256: string; meta_json: string }>(t,
    `SELECT item_id, unit, sha256, meta_json FROM hw_rating_items WHERE session_id=${lit(session)} ORDER BY item_id`);
  const exportedAt = new Date().toISOString();
  type Evidence=QualityAnswer & {position:number;consent_version:string;note_consent_version:string;dedication:string|null};
  const [qualityRows] = d1Query<Evidence>(t, `SELECT a.rater_id,t.item_a,t.item_b,t.prompt,t.reference_text,
    a.position,a.consent_version,a.note_consent_version,o.dedication,
    a.value,a.reference_wrong,a.skipped,a.answered_at,d.dropped_at FROM hw_rating_answers a
    JOIN hw_rating_trials t ON t.session_id=a.session_id AND t.position=a.position
    LEFT JOIN owner_cc0_ratings o ON o.session_id=a.session_id AND o.position=a.position AND o.rater_id=a.rater_id
    LEFT JOIN hw_rater_drops d ON d.rater_id=a.rater_id
    WHERE a.session_id=${lit(session)} AND (a.answered_at IS NOT NULL OR a.note IS NOT NULL)
    UNION ALL
    SELECT v.rater_id,t.item_a,NULL,NULL,NULL,t.position,v.consent_version,NULL,
      CASE WHEN i.synthetic=1 AND r.split='train' AND EXISTS(SELECT 1 FROM review_owner_accounts WHERE reviewer_id=v.rater_id)
        THEN 'owner-cc0-2026-12-15' END,
      CASE WHEN t.blind_letter=1 THEN v.realism ELSE CAST(v.answer AS INTEGER) END,
      0,v.answer IS NULL,v.answered_at,d.dropped_at
    FROM public_task_votes v JOIN public_stream_items i ON i.id=v.item
    JOIN public_task_rounds r ON r.id=i.round_id AND r.manifest_sha256=r.rating_manifest_sha256
    JOIN hw_rating_trials t ON t.session_id=r.id AND t.position=json_extract(i.positions,'$[0]')
    LEFT JOIN hw_rater_drops d ON d.rater_id=v.rater_id
    WHERE t.session_id=${lit(session)} AND i.kind IN ('letter','handwriting')
    ORDER BY 1,13`);
  const evidence=new Map(qualityRows?.map(row=>[row.rater_id+":"+row.position,row]));
  const label=(id:string)=>({owner_answer:ownerIds.has(id),allowed_use:meta.review_split==="dev"?"labels_only":"train"});
  const receipt=(id:string,position:number,note=false)=>{
    const row=evidence.get(id+":"+position);
    return {owner_dedication:row?.dedication??null,
      consent_version:(note?row?.note_consent_version:row?.consent_version)??"pending-consent"};
  };
  const rater_quality = raterQuality(qualityRows ?? []);
  const dropped = new Set(rater_quality.filter(row => row.dropped).map(row => row.rater));
  if (meta.mode === "rating") {
    const includeNotes = meta.notes_enabled === 1;
    const [records] = d1Query<HwExportRow>(t, inline(includeNotes ? HW_EXPORT_WITH_NOTES_SQL : HW_EXPORT_SQL, session));
    const rows=records?.map(r=>({...r,receipt:receipt(r.rater_id,r.position),noteReceipt:receipt(r.rater_id,r.position,true)}));
    const [batches] = d1Query<HwBatchRow>(t, inline(HW_BATCHES_SQL, session));
    const ratings = hwExport(meta, rows ?? [], items ?? [], exportedAt, batches ?? [], includeNotes);
    const letters = ratings.items.some(i => (i.meta as { task?: string }).task === "blind_letter");
    writePrivate(out,{...ratings,rater_quality,...(letters ? { letter_report: letterReport(ratings, dropped) } : {}),answers:ratings.answers.map(a => ({...a,...label(a.rater),rater_dropped:dropped.has(a.rater)})),
      ...(ratings.notes ? {notes:ratings.notes.map(n => ({...n,...label(n.rater),rater_dropped:dropped.has(n.rater)}))} : {})});
    console.log(`${out}: ${ratings.answers.length} answers by ${ratings.raters.length} rater(s) on ${meta.trials} trials`);
    return;
  }
  const [rows] = d1Query<OcrExportRow>(t, inline(OCR_EXPORT_SQL, session));
  const data = ocrReviewExport(meta.mode, meta, rows ?? [], items ?? [], exportedAt);
  if (correctionsOut) writePrivate(correctionsOut, devReferenceCorrections(meta, rows ?? [], items ?? [], exportedAt));
  writePrivate(out,{...data,rater_quality,judgments:data.judgments.map(a => ({...a,...label(a.reviewer),...receipt(a.reviewer,a.position),rater_dropped:dropped.has(a.reviewer)})),
    notes:data.notes.map(n => ({...n,...label(n.reviewer),...receipt(n.reviewer,n.position,true),rater_dropped:dropped.has(n.reviewer)}))});
  console.log(`${out}: ${data.judgments.length} judgments, ${data.skipped} skips and ${data.notes.length} notes on ${meta.trials} trials`);
}

function writePrivate(path: string, data: unknown) {
  writeFileSync(path, JSON.stringify(data, null, 1) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}
try { main(); } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); }
