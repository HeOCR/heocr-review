/**
 * Export a reference correction round (docs/runbooks/ref-correct.md): one heocr.ref_correct.reference.v1 file per page
 * and a manifest, in a new private directory (0700, files 0600). Use a new --out for each snapshot.
 *
 *   npx tsx scripts/export-ref-correct.ts --round <id> --out <new dir> [--target local|production --yes-production]
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ROUND_ID, referenceFile, type ExportLine, type ExportPage } from "../src/shared/ref-correct";
import { parseArgs, str, target } from "./lib/args";
import { lit } from "./lib/sql";
import { d1Query } from "./lib/wrangler";

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const t = target(flags);
  const round = str(flags, "round");
  if (!ROUND_ID.test(round)) throw new Error("invalid --round");
  const out = resolve(str(flags, "out"));
  if (existsSync(out)) throw new Error("--out must be a new directory");
  const [meta = [], pages = [], lines = []] = d1Query(t, `
    SELECT id,title,manifest_sha256,status FROM ref_correct_rounds WHERE id=${lit(round)};
    SELECT round_id,page_id,image_sha256,width,height,readers_json,language FROM ref_correct_pages WHERE round_id=${lit(round)} ORDER BY position;
    SELECT l.page_id,l.n,l.kind,l.box_json,l.status,l.language,l.not_on_page,a.text,a.unreadable,a.source,a.saved_at
      FROM ref_correct_lines l LEFT JOIN ref_correct_answers a ON a.round_id=l.round_id AND a.page_id=l.page_id AND a.n=l.n
      WHERE l.round_id=${lit(round)} ORDER BY l.page_id,l.n`) as [{ id: string; title: string; manifest_sha256: string; status: string }[], ExportPage[], ExportLine[]];
  const [info] = meta;
  if (!info) throw new Error("no such round");
  const at = new Date().toISOString();
  const temp = mkdtempSync(join(dirname(out), ".ref-correct-export-"));
  try {
    const entries = pages.map((page) => {
      const file = `${page.page_id}.reference.json`;
      const reference = referenceFile(page, lines, at);
      const body = JSON.stringify(reference, null, 2) + "\n";
      writeFileSync(join(temp, file), body, { mode: 0o600 });
      return { page_id: page.page_id, image_sha256: page.image_sha256, file,
        file_sha256: createHash("sha256").update(body).digest("hex"), language: reference.language,
        hebrew_reference: reference.hebrew_reference, complete: reference.complete, coverage: reference.coverage };
    });
    writeFileSync(join(temp, "manifest.json"), JSON.stringify({ schema: "heocr.ref_correct.export.v1", round: info.id,
      manifest_sha256: info.manifest_sha256, status: info.status, exported_at: at, pages: entries }, null, 2) + "\n", { mode: 0o600 });
    renameSync(temp, out);
    const complete = entries.filter((e) => e.complete).length;
    const arabic = entries.filter((e) => !e.hebrew_reference).length;
    console.log(`${entries.length} pages exported, ${complete} complete, ${arabic} marked Arabic (not Hebrew references)`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try { main(); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
