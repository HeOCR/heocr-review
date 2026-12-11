/** Export a private hw_paint_export.v1 directory. Use a new output path for each snapshot. */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PAINT_EXPORT_SQL, paintExportEntry, type PaintExportRow } from "../src/tasks/hw_rating/paint-export";
import { parseArgs, str, target } from "./lib/args";
import { inline, lit } from "./lib/sql";
import { d1Query, targetFlags, wrangler } from "./lib/wrangler";

type PaintSession = { manifest_sha256: string; paint_cohort_sha256: string; trials: number };

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const t = target(flags);
  const session = str(flags, "session");
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(session)) throw new Error("invalid --session");
  const out = resolve(str(flags, "out"));
  if (existsSync(out)) throw new Error("--out must be a new directory");
  const [[round] = [], rows = []] = d1Query(t, `
    SELECT manifest_sha256,paint_cohort_sha256,trials FROM hw_rating_sessions WHERE id=${lit(session)} AND mode='paint';
    ${inline(PAINT_EXPORT_SQL, session)}`) as [[PaintSession] | [], PaintExportRow[]];
  if (!round) throw new Error("no paint round");
  const temp = mkdtempSync(join(dirname(out), ".paint-export-"));
  try {
    mkdirSync(join(temp, "masks"), { mode: 0o700 });
    const seen = new Set<string>();
    const items: ReturnType<typeof paintExportEntry>[] = [];
    for (const row of rows) {
      const entry = paintExportEntry(row, session);
      if (seen.has(row.crop_sha256)) throw new Error("duplicate crop SHA in paint export");
      seen.add(row.crop_sha256);
      const file = join(temp, entry.mask);
      wrangler(["r2", "object", "get", `heocr-review-protected/${row.paint_mask_key}`, "--file", file, ...targetFlags(t)],
        { remote: t !== "local", quiet: true });
      chmodSync(file, 0o600);
      const bytes = readFileSync(file);
      if (createHash("sha256").update(bytes).digest("hex") !== entry.mask_sha256 || bytes.length < 33 ||
          bytes.toString("ascii", 12, 16) !== "IHDR" || bytes.readUInt32BE(16) !== entry.width ||
          bytes.readUInt32BE(20) !== entry.height || bytes[24] !== 2 || bytes[25] !== 0) {
        throw new Error(`mask verification failed for crop ${row.crop_sha256}`);
      }
      items.push(entry);
    }
    const manifest = { schema: "hw_paint_export.v1", session_id: session, manifest_sha256: round.manifest_sha256,
      cohort_sha256: round.paint_cohort_sha256, trials: round.trials, exported_at: new Date().toISOString(), items };
    writeFileSync(join(temp, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
    if (existsSync(out)) throw new Error("output directory already exists");
    renameSync(temp, out);
    console.log(`${items.length} masks on ${round.trials} trials`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
try { main(); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exit(1); }
