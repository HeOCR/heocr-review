/**
 * Import a reference correction round (docs/runbooks/ref-correct.md).
 *
 *   npx tsx scripts/import-ref-correct.ts --round <dir>/round.json --reviewer <rv_…|from-secrets>
 *     [--target local|production --yes-production] [--dry-run]
 *
 * round.json (heocr.ref_correct.round.v1) lists each page's image and its readers' line-aligned files
 * (heocr.ref_correct.reader.v1), paths relative to round.json. Images are checked against their SHA-256, put in the
 * protected bucket at ref-correct/<round>/<sha256>.<ext> and read back. An existing round id is refused. Nothing from
 * the pages is printed: the dry run reports counts only.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { analysePage, validateReader, validateRound, type AnalysedLine, type ReaderInfo } from "../src/shared/ref-correct";
import { parseArgs, str, target } from "./lib/args";
import { lit } from "./lib/sql";
import { d1File, d1Query, targetFlags, wrangler } from "./lib/wrangler";

const BUCKET = "heocr-review-protected";
const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** PNG or JPEG type and pixel size from the file's own header. */
export function imageInfo(bytes: Buffer): { type: "image/png" | "image/jpeg"; ext: string; width: number; height: number } {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && bytes.toString("latin1", 12, 16) === "IHDR") {
    return { type: "image/png", ext: "png", width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let at = 2; at + 9 < bytes.length;) {
      if (bytes[at] !== 0xff) break;
      const marker = bytes[at + 1]!;
      const length = bytes.readUInt16BE(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: "image/jpeg", ext: "jpg", width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
      }
      at += 2 + length;
    }
  }
  throw new Error("page images must be PNG or JPEG");
}

export interface PreparedPage {
  pageId: string; file: string; key: string; type: string; sha256: string; width: number; height: number;
  readers: ReaderInfo[]; lines: AnalysedLine[];
}

export function preparePages(roundPath: string) {
  const bytes = readFileSync(roundPath);
  const round = validateRound(JSON.parse(bytes.toString("utf8")));
  const dir = dirname(roundPath);
  const pages: PreparedPage[] = round.pages.map((p) => {
    const file = resolve(dir, p.image);
    if (statSync(file).size > MAX_IMAGE_BYTES) throw new Error(`${p.page_id}: image is larger than ${MAX_IMAGE_BYTES} bytes`);
    const image = readFileSync(file);
    if (sha256(image) !== p.image_sha256) throw new Error(`${p.page_id}: image does not match image_sha256`);
    const info = imageInfo(image);
    const readers = p.readers.map((r) => validateReader(JSON.parse(readFileSync(resolve(dir, r), "utf8")), p.page_id, p.image_sha256));
    const analysed = analysePage(readers);
    for (const line of analysed.lines) {
      const box = line.box;
      if (box && (box[2] > info.width || box[3] > info.height)) throw new Error(`${p.page_id} line ${line.n}: box is outside the image`);
    }
    return { pageId: p.page_id, file, key: `ref-correct/${round.round}/${p.image_sha256}.${info.ext}`, type: info.type,
      sha256: p.image_sha256, width: info.width, height: info.height, ...analysed };
  });
  return { round, manifestSha256: sha256(bytes), pages };
}

export function roundSql(roundId: string, title: string, manifestSha256: string, reviewer: string, pages: PreparedPage[], at: string): string[] {
  return [
    `INSERT INTO ref_correct_rounds (id,title,manifest_sha256,reviewer_id,status,imported_at) VALUES (${[roundId, title, manifestSha256, reviewer, "open", at].map(lit).join(",")});`,
    ...pages.flatMap((p, i) => [
      `INSERT INTO ref_correct_pages (round_id,page_id,position,image_key,image_type,image_sha256,width,height,readers_json) VALUES (${
        [roundId, p.pageId, i + 1, p.key, p.type, p.sha256, p.width, p.height, JSON.stringify(p.readers)].map(lit).join(",")});`,
      ...p.lines.map((l) => `INSERT INTO ref_correct_lines (round_id,page_id,n,kind,box_json,variants_json,proposed,status,spread) VALUES (${
        [roundId, p.pageId, l.n, l.kind, l.box ? JSON.stringify(l.box) : null, JSON.stringify(l.variants), l.proposed, l.status, l.spread].map(lit).join(",")});`),
    ]),
  ];
}

function reviewerId(value: string): string {
  const id = value === "from-secrets"
    ? (JSON.parse(readFileSync(join(homedir(), ".config", "heocr", "heocr-review.secrets.json"), "utf8")) as Record<string, string>).RESTRICTED_REFERENCE_REVIEWER_ID ?? ""
    : value;
  if (!/^rv_[0-9a-f]{8}$/.test(id)) throw new Error("--reviewer must be rv_ and 8 hex, or from-secrets");
  return id;
}

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const t = target(flags);
  const { round, manifestSha256, pages } = preparePages(resolve(str(flags, "round")));
  const reviewer = reviewerId(str(flags, "reviewer"));
  const tally = (p: PreparedPage, s: AnalysedLine["status"]) => p.lines.filter((l) => l.status === s).length;
  for (const p of pages) {
    console.log(`${p.pageId}: ${p.lines.length} lines, ${p.readers.length} readers; numbers ${tally(p, "numbers")}, text ${tally(p, "text")}, ` +
      `single ${tally(p, "single")}, agreed ${tally(p, "agreed")}`);
  }
  console.log(`round ${round.round}: ${pages.length} pages, ${pages.reduce((s, p) => s + p.lines.length, 0)} lines, manifest ${manifestSha256}`);
  if (flags["dry-run"] === true) return;

  const [[existing] = []] = d1Query<{ n: number }>(t, `SELECT COUNT(*) AS n FROM ref_correct_rounds WHERE id=${lit(round.round)}`);
  if (existing?.n) throw new Error(`round ${round.round} already exists; import under a new round id`);
  const temp = mkdtempSync(join(tmpdir(), "ref-correct-import-"));
  try {
    const back = join(temp, "readback");
    for (const p of pages) {
      wrangler(["r2", "object", "put", `${BUCKET}/${p.key}`, "--file", p.file, "--content-type", p.type, ...targetFlags(t)], { remote: t !== "local", quiet: true });
      wrangler(["r2", "object", "get", `${BUCKET}/${p.key}`, "--file", back, ...targetFlags(t)], { remote: t !== "local", quiet: true });
      if (sha256(readFileSync(back)) !== p.sha256) throw new Error(`${p.pageId}: image read-back differs`);
      rmSync(back);
    }
    const sqlFile = join(temp, "round.sql");
    writeFileSync(sqlFile, roundSql(round.round, round.title, manifestSha256, reviewer, pages, new Date().toISOString()).join("\n"), { mode: 0o600 });
    d1File(t, sqlFile);
    const [[check] = []] = d1Query<{ pages: number; lines: number }>(t, `SELECT
      (SELECT COUNT(*) FROM ref_correct_pages WHERE round_id=${lit(round.round)}) AS pages,
      (SELECT COUNT(*) FROM ref_correct_lines WHERE round_id=${lit(round.round)}) AS lines`);
    const lines = pages.reduce((s, p) => s + p.lines.length, 0);
    if (check?.pages !== pages.length || check?.lines !== lines) throw new Error("round read-back counts differ");
    console.log(`imported ${round.round}: ${pages.length} pages, ${lines} lines, images read back`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  try { main(); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
