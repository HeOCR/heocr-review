/**
 * Import a handwriting rating round (docs/runbooks/hw-rating.md).
 *
 *   npx tsx scripts/import-hw-rating.ts --bundle <dir> --manifest-sha256 <pin> [--target local|production --yes-production]
 *     --public-admission <receipt> --public-admission-sha256 <pin> [--dry-run] [--stage]
 *
 * The bundle holds `manifest.json` (hw_rating_manifest.v1) and the images under `images/`. Every image is checked
 * against its SHA-256, type and release receipt. A public round is
 * opened by default. Use --private for a restricted round. Trials keep the manifest's order. An existing round id is refused.
 */
import sharp from "sharp";
import { uploadTaskObjects } from "./import-public-tasks";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentTypeOf, HW_MAX_IMAGE_BYTES, parseManifest, type HwManifest } from "../src/tasks/hw_rating/schema";
import { publicOrigin, publicRatingKey } from "../src/shared/public-round";
import { parseArgs, str, target, type Target } from "./lib/args";
import { lit } from "./lib/sql";
import { budget, openPath } from "./lib/synth-realism-import";
import { d1File, d1Migrate, d1Query, loadCredentials, targetFlags } from "./lib/wrangler";

const BUCKET = "heocr-review-protected";
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const MAGIC: Record<string, (b: Buffer) => boolean> = {
  "image/png": (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/webp": (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};

export interface PreparedItem { item_id: string; unit: string; file: string; key: string; contentType: string; sha256: string; meta: string }

export function prepare(bundle: string, manifest: HwManifest): PreparedItem[] {
  return manifest.items.map((item) => {
    const file = join(bundle, item.path);
    const size = statSync(file).size;
    if (size > HW_MAX_IMAGE_BYTES) throw new Error(`${item.path} is larger than ${HW_MAX_IMAGE_BYTES} bytes`);
    const bytes = readFileSync(file);
    const contentType = contentTypeOf(item.path)!;
    if (sha256(bytes) !== item.sha256) throw new Error(`${item.path} does not match its sha256`);
    if (!MAGIC[contentType]!(bytes)) throw new Error(`${item.path} is not a ${contentType} file`);
    if (manifest.mode === "paint" && (bytes.length < 33 || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR" ||
        bytes.readUInt32BE(16) !== item.meta?.width || bytes.readUInt32BE(20) !== item.meta?.height)) {
      throw new Error(`${item.path} does not match its pinned crop dimensions`);
    }
    const ext = item.path.slice(item.path.lastIndexOf(".")).toLowerCase();
    return { item_id: item.item_id, unit: item.unit, file, key: `hw-rating/${manifest.session_id}/${item.sha256}${ext}`,
      contentType, sha256: item.sha256, meta: JSON.stringify(item.meta ?? {}) };
  });
}

/** Eval's exact-byte admission binds the entire round and every image's allowed origin. */
export function readPublicAdmission(bytes: Buffer, admissionPin: string, manifest: HwManifest, pin: string): string | null {
  if (!/^[0-9a-f]{64}$/.test(admissionPin) || sha256(bytes) !== admissionPin) throw new Error("public admission SHA-256 mismatch");
  if (manifest.mode === "paint") throw new Error("paint rounds are private");
  const split=manifest.split ?? (manifest.mode==="error_triage"?"dev":"train");
  if (split!=="train" || manifest.items.some(i=>i.meta?.split!==undefined && i.meta.split!=="train"))
    throw new Error("Public ratings require TRAIN throughout");
  const letters=manifest.trials.some(t => t.kind === "letter");
  const syntheticLines = split==="train" && !manifest.mode && manifest.items.every(i => i.unit==="line" && i.meta?.synthetic===true && i.meta.split==="train");
  const credits=new Set<string>();
  const admission = JSON.parse(bytes.toString("utf8")) as {
    schema?: string; session_id?: string; manifest_sha256?: string; items?: Record<string,{sha256:string;origin:string;attribution?:string}>;
  } | null;
  if (admission?.schema !== "heocr.public_round_admission.v1" || admission.session_id !== manifest.session_id ||
      admission.manifest_sha256 !== pin || !admission.items || Object.keys(admission.items).length !== manifest.items.length ||
      !manifest.items.every(item => {
        const proof = admission.items![item.item_id];
        if (proof?.attribution) credits.add(proof.attribution);
        return proof?.sha256===item.sha256 &&
          (!(letters || syntheticLines) || (proof.origin==="synthetic" && item.meta?.synthetic===true && split==="train")) &&
          publicOrigin(proof.origin,split,proof.attribution);
      })) throw new Error("eval must admit every image in this exact round before it can be public");
  return [...credits].join(" · ") || null;
}

export function importSql(manifest: HwManifest, pin: string, items: PreparedItem[], status: "staged" | "open", now: string, painter?: string): string[] {
  const s = manifest.session_id;
  if (manifest.mode === "paint" ? !painter || !/^rv_[0-9a-f]{8}$/.test(painter) : painter !== undefined) {
    throw new Error("--paint-reviewer must be a reviewer pseudonym and is required only for paint rounds");
  }
  return [
    `INSERT INTO hw_rating_sessions (id,title,manifest_sha256,status,trials,imported_at,mode,notes_enabled,paint_reviewer_id,paint_cohort_sha256) VALUES (${[s, manifest.title, pin, status, manifest.trials.length, now, manifest.mode ?? "rating", manifest.notes ? 1 : 0, painter, manifest.cohort_sha256].map(lit).join(",")});`,
    ...items.map((i) => `INSERT INTO hw_rating_items (session_id,item_id,unit,r2_key,content_type,sha256,meta_json) VALUES (${[s, i.item_id, i.unit, i.key, i.contentType, i.sha256, i.meta].map(lit).join(",")});`),
    ...manifest.trials.map((t, n) => {
      const unit = items.find((i) => i.item_id === t.item_a)!.unit;
      return `INSERT INTO hw_rating_trials (session_id,position,trial_id,kind,unit,item_a,item_b,prompt,reference_text,blind_letter) VALUES (${[s, n + 1, t.trial_id, t.kind === "letter" ? "score" : t.kind, unit, t.item_a, t.item_b ?? null, t.prompt ?? null, t.reference ?? null, t.kind === "letter" ? 1 : 0].map(lit).join(",")});`;
    }),
  ];
}

/** One `wrangler r2 object put` per image, a few at a time. The token stays in the children's environment. */
async function upload(t: Target, items: PreparedItem[], bucket: string, concurrency = 1) {
  const creds = t === "local" ? {} : loadCredentials();
  const env: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: "false" };
  if (t !== "local") {
    env.CLOUDFLARE_ACCOUNT_ID = creds.CLOUDFLARE_ACCOUNT_ID;
    env.CLOUDFLARE_API_TOKEN = creds.CLOUDFLARE_API_TOKEN;
  }
  let next = 0, done = 0;
  const one = (item: PreparedItem) => new Promise<void>((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "r2", "object", "put", `${bucket}/${item.key}`, "--file", item.file,
      "--content-type", item.contentType, ...targetFlags(t)], { env, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d: Buffer) => { err += d.toString(); });
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`upload of ${item.item_id} failed: ${err
      .split(creds.CLOUDFLARE_API_TOKEN || "\u0000").join("[redacted]").slice(-800)}`)));
  });
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      await one(items[next++]!);
      if (++done % 50 === 0) console.log(`uploaded ${done}/${items.length}`);
    }
  }));
}

/** Project an already screened synthetic rating into the public stream, once per distinct image.
 * The original trial positions stay in D1. No target or source metadata is included in the media. */
export async function ratingStream(manifest: HwManifest, pin: string, items: PreparedItem[], receipt: string, credit: string | null) {
  const letters = manifest.trials.every(t => t.kind === "letter");
  const lines = manifest.trials.every(t => t.kind === "score" && t.prompt === undefined && t.reference === undefined) &&
    manifest.items.every(i => i.unit === "line");
  if ((!letters && !lines) || manifest.mode || manifest.notes || manifest.split === "dev" ||
      !manifest.items.every(i => i.meta?.synthetic === true && i.meta.split === "train")) return null;
  const buffers: Buffer[] = [], statements: string[] = [];
  const round = manifest.session_id;
  let offset = 0;
  for (const item of items) {
    const positions = manifest.trials.flatMap((t, i) => t.item_a === item.item_id ? [i + 1] : []);
    const data = readFileSync(item.file);
    if (!positions.length || sha256(data) !== item.sha256 || offset + data.length > 250 * 1024 * 1024) {
      throw new Error("missing trial, changed bytes or oversized stream");
    }
    const info = await sharp(data, {limitInputPixels:8_000_000}).metadata();
    if (info.format !== "png" || info.exif || info.xmp || info.iptc || info.comments?.length || (info.pages ?? 1) > 1) {
      throw new Error("public streams require single PNGs without identifying metadata");
    }
    const id = sha256(Buffer.from(pin + "/" + item.sha256));
    const media = JSON.stringify([{offset, length:data.length, sha256:item.sha256}]);
    const values = [id,round,letters ? "glyph" : "handwriting",media,credit,JSON.stringify(positions)].map(lit).join(",");
    statements.push(`INSERT INTO public_task_items(id,round_id,kind,media,attribution,positions,synthetic,origin) VALUES (${values},1,'synthetic');`);
    buffers.push(data);
    offset += data.length;
  }
  const bytes = Buffer.concat(buffers), bundle = sha256(bytes);
  const fields = [round,pin,bundle,items.length,"train",pin].map(lit).join(",");
  statements.unshift(`INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total,split,rating_manifest_sha256) VALUES (${fields});`);
  statements.push(`UPDATE public_task_rounds SET admission_sha256=${lit(receipt)} WHERE id=${lit(round)};`);
  return {bytes,bundle,statements};
}

/** Private review remains available for real controls, OCR checks and the assigned mask editor. */
export function requireRatingAdmission(manifest: HwManifest, admitted: boolean) {
  if (!manifest.mode && !admitted && manifest.items.every(i => i.meta?.synthetic === true)) {
    throw new Error("synthetic ratings require an admitted public TRAIN round");
  }
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const t = target(flags);
  const dry = flags["dry-run"] === true;
  const bundle = openPath(str(flags, "bundle"));
  const pin = str(flags, "manifest-sha256");
  const manifestFile = join(bundle, "manifest.json");
  if (statSync(manifestFile).size > 8 * 1024 * 1024) throw new Error("manifest.json is larger than 8 MiB");
  const bytes = readFileSync(manifestFile);
  if (sha256(bytes) !== pin) throw new Error("manifest.json does not match --manifest-sha256");
  const publicAdmission = flags["public-admission"] === undefined ? null : str(flags,"public-admission-sha256");
  if (!publicAdmission && flags["public-admission-sha256"]) throw new Error("public admission needs both file and SHA-256");
  if (!publicAdmission && flags.private!==true && !dry) throw new Error("public by default: supply the release receipt or explicitly mark --private");
  if (publicAdmission && flags.private) throw new Error("conflicting publication flags");
  let credit:string|null=null;
  let ownerBasis:string|undefined;
  const manifest = parseManifest(JSON.parse(bytes.toString("utf8")),publicAdmission !== null);
  if (!dry) requireRatingAdmission(manifest, publicAdmission !== null);
  const items = prepare(bundle, manifest);
  if (publicAdmission !== null) {
    const receipt=readFileSync(str(flags,"public-admission"));
    credit=readPublicAdmission(receipt,publicAdmission,manifest,pin);
    const origins=new Set(Object.values(JSON.parse(receipt.toString("utf8")).items as Record<string,{origin:string}>).map(i=>i.origin));
    // Mixed rights need a separate operator record. CC BY is never covered by the owner dedication.
    if (origins.size===1) ownerBasis=origins.has("synthetic")?"own":origins.has("train_pd")?"pd":origins.has("train_cc0")?"cc0":undefined;
    for (const item of items) {
      item.key = publicRatingKey(manifest.session_id,item.sha256,item.contentType)!;
      // Classify native pair/score rounds from the verified receipt too.
      if (!manifest.mode && ownerBasis==="own")
        item.meta=JSON.stringify({...JSON.parse(item.meta),synthetic:true});
    }
  }
  const stream = publicAdmission ? await ratingStream(manifest,pin,items,publicAdmission,credit) : null;
  const painter = flags["paint-reviewer"] === undefined ? undefined : str(flags, "paint-reviewer");
  const launch = flags.stage!==true && (publicAdmission!==null || flags.open===true);
  const sql = importSql(manifest, pin, items, launch && !publicAdmission ? "open" : "staged", new Date().toISOString(), painter);
  const split=manifest.split ?? (manifest.mode==="error_triage"?"dev":"train");
  if (stream) sql.push(...stream.statements);
  if (!publicAdmission) sql.push(`UPDATE hw_rating_sessions SET public=0,review_split=${lit(split)} WHERE id=${lit(manifest.session_id)};`);
  if (publicAdmission) sql.push(`UPDATE hw_rating_sessions SET public=1,review_split=${lit(split)},public_credit=${lit(credit)}, public_admission_sha256=${lit(publicAdmission)},
    status=${lit(launch ? "open" : "staged")} WHERE id=${lit(manifest.session_id)} AND manifest_sha256=${lit(pin)}
    AND (SELECT COUNT(*) FROM hw_rating_items WHERE session_id=${lit(manifest.session_id)})=${items.length}
    AND (SELECT COUNT(*) FROM hw_rating_trials WHERE session_id=${lit(manifest.session_id)})=${manifest.trials.length};`);
  if (manifest.mode==="paint") ownerBasis="own";
  if (split==="train" && ownerBasis) sql.push(`INSERT OR IGNORE INTO owner_cc0_material(manifest_sha256,basis)
    SELECT manifest_sha256,${lit(ownerBasis)} FROM hw_rating_sessions WHERE id=${lit(manifest.session_id)} AND manifest_sha256=${lit(pin)};`);
  const writes = 2 * sql.length + (stream?.statements.length ?? 0) + 10;
  const kinds = { letter: manifest.trials.filter((x) => x.kind === "letter").length, pair: manifest.trials.filter((x) => x.kind === "pair").length, score: manifest.trials.filter((x) => x.kind === "score").length };
  console.log(JSON.stringify({ session: manifest.session_id, items: items.length, trials: manifest.trials.length, ...kinds, estimated_writes: writes, target: t, dry_run: dry }));
  if (dry) return;
  if (t === "local") d1Migrate(t);
  if (d1Query(t, `SELECT 1 FROM hw_rating_sessions WHERE id=${lit(manifest.session_id)}`)[0]?.length) {
    throw new Error("this round id already exists; use a new session_id");
  }
  if (painter && !d1Query(t, `SELECT 1 FROM reviewers WHERE id=${lit(painter)} AND blocked=0`)[0]?.length) {
    throw new Error("paint reviewer does not have an active reviewer record");
  }
  if (publicAdmission || manifest.trials.some(t => t.kind === "letter") || manifest.mode !== undefined && manifest.mode !== "paint") {
    const [prior] = d1Query<{ sha256: string; source_id: string | null }>(t,
      "SELECT sha256, json_extract(meta_json, '$.source_id') AS source_id FROM hw_rating_items");
    const priorHashes = new Set(prior?.map((item) => item.sha256));
    const priorIds = new Set(prior?.map((item) => item.source_id));
    if (manifest.items.some((item) => priorHashes.has(item.sha256) || (typeof item.meta?.source_id==="string" && priorIds.has(item.meta.source_id)))) {
      throw new Error("OCR review includes an image or source ID from an earlier round");
    }
  }
  await budget(t, writes);
  await upload(t, items,publicAdmission ? "heocr-review-train-captures" : BUCKET);
  const dir = mkdtempSync(join(tmpdir(), "hw-rating-"));
  try {
    if (stream && publicAdmission) {
      uploadTaskObjects(t,dir,bundle,pin,str(flags,"public-admission"),publicAdmission,stream.bytes,stream.bundle);
    }
    const file = join(dir, "import.sql");
    writeFileSync(file, sql.join("\n") + "\n", { mode: 0o600 });
    d1File(t, file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const [[check]] = d1Query<{ trials: number; items: number; status: string; public: number }>(t, `SELECT
    (SELECT COUNT(*) FROM hw_rating_trials WHERE session_id=${lit(manifest.session_id)}) AS trials,
    (SELECT COUNT(*) FROM hw_rating_items WHERE session_id=${lit(manifest.session_id)}) AS items,
    (SELECT status FROM hw_rating_sessions WHERE id=${lit(manifest.session_id)}) AS status,
    (SELECT public FROM hw_rating_sessions WHERE id=${lit(manifest.session_id)}) AS public`) as [[{ trials: number; items: number; status: string; public: number }]];
  if (check?.trials !== manifest.trials.length || check.items !== items.length || check.public !== Number(publicAdmission !== null)) {
    throw new Error(`readback mismatch: ${JSON.stringify(check)}`);
  }
  if (stream) {
    const [rows] = d1Query<{ n: number }>(t, `SELECT count(*) n FROM public_stream_items WHERE round_id=${lit(manifest.session_id)}`);
    if (rows?.[0]?.n !== items.length) throw new Error("stream readback mismatch");
  }
  console.log(`imported ${manifest.session_id}: ${check.items} items, ${check.trials} trials, ${check.status}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e: unknown) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
