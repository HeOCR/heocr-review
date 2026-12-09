/**
 * Import a handwriting rating round (docs/runbooks/hw-rating.md).
 *
 *   npx tsx scripts/import-hw-rating.ts --round <dir> --round-sha256 <sha of round.json>
 *     [--target local|production --yes-production] [--dry-run] [--open] [--repeats 0.05]
 *
 * The directory holds `round.json` and the images it names. Every image is checked (type, size, dimensions), put in
 * the private bucket at hw-rating/<round>/<sha256>.<ext>, and the round is written to D1 staged (or open with
 * --open). About 5% of the tasks (--repeats) are added again as hidden repeats. An existing round id is refused.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { contentTypeOf, HW_MAX_IMAGE_BYTES, parseRound, type HwRound } from "../src/tasks/hw_rating/schema";
import { parseArgs, str, target, type Target } from "./lib/args";
import { lit } from "./lib/sql";
import { budget, openPath } from "./lib/synth-realism-import";
import { d1File, d1Migrate, d1Query, loadCredentials, targetFlags } from "./lib/wrangler";

const BUCKET = "heocr-review-protected";
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** Width and height from the file header, or null when the bytes are not the image type the name says. */
export function dimensions(bytes: Buffer, contentType: string): { width: number; height: number } | null {
  if (contentType === "image/png") {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return null;
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (contentType === "image/jpeg") {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    for (let i = 2; i + 9 < bytes.length;) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
      }
      i += 2 + bytes.readUInt16BE(i + 2);
    }
    return null;
  }
  if (contentType === "image/webp") {
    if (bytes.length < 30 || bytes.subarray(0, 4).toString("latin1") !== "RIFF" || bytes.subarray(8, 12).toString("latin1") !== "WEBP") return null;
    const chunk = bytes.subarray(12, 16).toString("latin1");
    if (chunk === "VP8X") return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
    if (chunk === "VP8L") {
      const b = bytes.readUInt32LE(21);
      return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
    }
    if (chunk === "VP8 ") return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

export interface PreparedImage { path: string; file: string; key: string; contentType: string; sha256: string; width: number; height: number }

export function prepareImages(dir: string, round: HwRound): PreparedImage[] {
  const root = realpathSync(dir) + sep;
  return round.images.map((path) => {
    const file = realpathSync(join(dir, path));
    if (!file.startsWith(root)) throw new Error(`${path} points outside the round directory`);
    if (statSync(file).size > HW_MAX_IMAGE_BYTES) throw new Error(`${path} is larger than ${HW_MAX_IMAGE_BYTES} bytes`);
    const bytes = readFileSync(file);
    const contentType = contentTypeOf(path)!;
    const size = dimensions(bytes, contentType);
    if (!size || size.width < 1 || size.height < 1) throw new Error(`${path} is not a readable ${contentType} file`);
    const hash = sha256(bytes);
    const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
    return { path, file, key: `hw-rating/${round.round}/${hash}${ext}`, contentType, sha256: hash, ...size };
  });
}

/** The tasks repeated in secret: a fixed share, chosen by hash so a re-run picks the same ones. */
export function repeatsOf(round: HwRound, roundSha: string, share: number): string[] {
  if (!(share >= 0 && share <= 0.5)) throw new Error("--repeats must be between 0 and 0.5");
  const n = round.tasks.length;
  const k = share === 0 || n < 10 ? 0 : Math.max(1, Math.round(n * share));
  return round.tasks.map((t) => t.id).sort((a, b) => sha256(`${roundSha}:${a}`).localeCompare(sha256(`${roundSha}:${b}`))).slice(0, k);
}

export function importSql(round: HwRound, roundSha: string, images: PreparedImage[], repeats: string[], status: "staged" | "open", now: string): string[] {
  const r = round.round;
  const trials = [...round.tasks.map((t) => ({ t, repeat: 0 })), ...repeats.map((id) => ({ t: round.tasks.find((x) => x.id === id)!, repeat: 1 }))];
  return [
    `INSERT INTO hw_rating_rounds (id,title,round_sha256,manifest_sha256,status,trials,imported_at) VALUES (${[r, round.title, roundSha, round.manifest_sha256, status, trials.length, now].map(lit).join(",")});`,
    ...images.map((i) => `INSERT INTO hw_rating_images (round_id,path,r2_key,content_type,sha256,width,height) VALUES (${[r, i.path, i.key, i.contentType, i.sha256, i.width, i.height].map(lit).join(",")});`),
    ...trials.map(({ t, repeat }, n) => `INSERT INTO hw_rating_trials (round_id,position,task_id,repeat,type,image_a,image_b,text,cells,grid_cols,grid_rows,labels,cell_order,meta_json) VALUES (${[
      r, n + 1, t.id, repeat, t.type, t.a, t.b, t.text, t.sheet?.cells ?? null, t.sheet?.cols ?? null, t.sheet?.rows ?? null,
      t.sheet ? JSON.stringify(t.sheet.labels) : null, t.sheet?.order ?? null, JSON.stringify(t.meta)].map(lit).join(",")});`),
  ];
}

/** One `wrangler r2 object put` per distinct image. The token stays in the children's environment. */
async function upload(t: Target, images: PreparedImage[], concurrency = t === "local" ? 1 : 6) {
  const unique = [...new Map(images.map((i) => [i.key, i])).values()];
  const creds = t === "local" ? {} : loadCredentials();
  const env: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: "false" };
  if (t !== "local") {
    env.CLOUDFLARE_ACCOUNT_ID = creds.CLOUDFLARE_ACCOUNT_ID;
    env.CLOUDFLARE_API_TOKEN = creds.CLOUDFLARE_API_TOKEN;
  }
  let next = 0, done = 0;
  const one = (image: PreparedImage) => new Promise<void>((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "r2", "object", "put", `${BUCKET}/${image.key}`, "--file", image.file,
      "--content-type", image.contentType, ...targetFlags(t)], { env, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d: Buffer) => { err += d.toString(); });
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`upload of ${image.path} failed: ${err
      .split(creds.CLOUDFLARE_API_TOKEN || "\u0000").join("[redacted]").slice(-800)}`)));
  });
  await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, async () => {
    while (next < unique.length) {
      await one(unique[next++]!);
      if (++done % 50 === 0) console.log(`uploaded ${done}/${unique.length}`);
    }
  }));
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const t = target(flags);
  const dry = flags["dry-run"] === true;
  const dir = openPath(str(flags, "round"));
  const pin = str(flags, "round-sha256");
  const file = join(dir, "round.json");
  if (statSync(file).size > 8 * 1024 * 1024) throw new Error("round.json is larger than 8 MiB");
  const bytes = readFileSync(file);
  if (sha256(bytes) !== pin) throw new Error("round.json does not match --round-sha256");
  const round = parseRound(JSON.parse(bytes.toString("utf8")));
  const images = prepareImages(dir, round);
  const repeats = repeatsOf(round, pin, Number(str(flags, "repeats", "0.05")));
  const sql = importSql(round, pin, images, repeats, flags.open === true ? "open" : "staged", new Date().toISOString());
  const writes = 2 * sql.length + 10;
  const count = (type: string) => round.tasks.filter((x) => x.type === type).length;
  console.log(JSON.stringify({ round: round.round, tasks: round.tasks.length, pair: count("pair"), line: count("line"), sheet: count("sheet"),
    hidden_repeats: repeats.length, images: images.length, estimated_writes: writes, target: t, dry_run: dry }));
  if (dry) return;
  if (t === "local") d1Migrate(t);
  if (d1Query(t, `SELECT 1 FROM hw_rating_rounds WHERE id=${lit(round.round)}`)[0]?.length) {
    throw new Error("this round id already exists; use a new round id");
  }
  await budget(t, writes);
  await upload(t, images);
  const tmp = mkdtempSync(join(tmpdir(), "hw-rating-"));
  try {
    const out = join(tmp, "import.sql");
    writeFileSync(out, sql.join("\n") + "\n", { mode: 0o600 });
    d1File(t, out);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const id = lit(round.round);
  type Check = { trials: number; images: number; status: string };
  const [[check]] = d1Query<Check>(t, `SELECT
    (SELECT COUNT(*) FROM hw_rating_trials WHERE round_id=${id}) AS trials,
    (SELECT COUNT(*) FROM hw_rating_images WHERE round_id=${id}) AS images,
    (SELECT status FROM hw_rating_rounds WHERE id=${id}) AS status`) as [[Check]];
  if (check?.trials !== round.tasks.length + repeats.length || check.images !== images.length) throw new Error(`readback mismatch: ${JSON.stringify(check)}`);
  console.log(`imported ${round.round}: ${check.images} images, ${check.trials} trials (${repeats.length} hidden repeats), ${check.status}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e: unknown) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
