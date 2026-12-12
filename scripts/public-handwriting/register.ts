/** Stage rendered public packets, read them back, then make them available to the issuer. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "../lib/args";
import { d1File, d1Query, wrangler } from "../lib/wrangler";
import { codeFor, linesKey, pdfKey, splitForHash, splitInput } from "../../src/shared/public-handwriting";

export const stagingBucket = "heocr-review-public-hw-staging";
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
type Sheet = { code: string; split: string; pdf_sha256: string; lines_sha256: string };
const pin = /^[0-9a-f]{64}$/;
const promptHash = (line: string) => hash(line.normalize("NFC").trim().replace(/\s+/gu, " "));

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const bundle = typeof flags.bundle === "string" ? resolve(flags.bundle) : "";
  const screenSha = String(flags["screen-sha256"] ?? "");
  const dryRun = flags["dry-run"] === true;
  if (!bundle || !pin.test(screenSha) || (!dryRun && flags["yes-production"] !== true)) {
    throw new Error("use --bundle DIR --screen-sha256 SHA with --dry-run or --yes-production");
  }
  const manifest = JSON.parse(readFileSync(join(bundle, "manifest.json"), "utf8")) as {
    screen_sha256: string; local: boolean; sheets: Sheet[];
  };
  if (manifest.screen_sha256 !== screenSha || !Array.isArray(manifest.sheets) ||
      manifest.sheets.length < 1 || manifest.sheets.length > 300 || (!dryRun && manifest.local !== false)) {
    throw new Error("wrong screen pin, fixture bundle or invalid sheet count");
  }
  const first = Number(manifest.sheets[0]?.code.slice(2));
  const fileRefs: { key: string; filename: string; sha: string; type: string }[] = [];
  const codes: { n: number; row: Sheet }[] = [];
  const promptSql: string[] = [];
  const prompts = new Set<string>();
  for (const [i, row] of manifest.sheets.entries()) {
    const n = first + i;
    if (!Number.isSafeInteger(n) || n < 1 || n > 999999 || row.code !== codeFor(n) ||
        row.split !== splitForHash(hash(splitInput(n))) || !pin.test(row.pdf_sha256) || !pin.test(row.lines_sha256)) {
      throw new Error("bad code order, split or checksum");
    }
    for (const [ext, key, sha, type] of [
      ["pdf", pdfKey(row.code), row.pdf_sha256, "application/pdf"],
      ["json", linesKey(row.code), row.lines_sha256, "application/json"],
    ] as const) {
      const filename = join(bundle, `${row.code}.${ext}`);
      const bytes = readFileSync(filename);
      if (hash(bytes) !== sha || bytes.length > (ext === "pdf" ? 10 * 1024 * 1024 : 8192)) throw new Error("bad bundle file");
      fileRefs.push({ key, filename, sha, type });
    }
    const lines: unknown = JSON.parse(readFileSync(join(bundle, `${row.code}.json`), "utf8"));
    if (!Array.isArray(lines) || lines.length !== 10 || lines.some(line => typeof line !== "string" || !line.trim())) {
      throw new Error("invalid sheet prompts");
    }
    codes.push({ n, row });
    for (const line of lines as string[]) {
      const digest = promptHash(line);
      if (prompts.has(digest)) throw new Error("duplicate prompt");
      prompts.add(digest);
      promptSql.push(`INSERT INTO public_hw_prompt_hashes(sha,n) VALUES ('${digest}',${n});`);
    }
  }
  // A batch is issued TRAIN first, then DEV, each in code order, so a DEV code can still be pulled before it goes out.
  const [train, dev] = [codes.filter(c => c.row.split === "train"), codes.filter(c => c.row.split === "dev")];
  const ordered = [...train, ...dev];
  if (dryRun) {
    console.log(`Validated ${manifest.sheets.length} packets and ${prompts.size} unique prompts; ` +
      `issue order ${train.length} TRAIN then ${dev.length} DEV`);
    return;
  }

  const [existing] = d1Query<{ n: number; o: number; c: number }>("production",
    "SELECT COALESCE(MAX(n),0) AS n, COALESCE(MAX(issue_order),0) AS o, COUNT(issue_order) AS c FROM public_hw_codes");
  const last = existing?.[0];
  if (first !== (last?.n ?? 0) + 1) throw new Error("batch does not immediately follow registered codes");
  if (last?.o !== last?.c) throw new Error("registered issue order has a gap");
  const sql = [...ordered.map(({ n, row }, i) => `INSERT INTO public_hw_codes(n,split,pdf_sha,lines_sha,issue_order) ` +
    `VALUES (${n},'${row.split}','${row.pdf_sha256}','${row.lines_sha256}',${(last?.o ?? 0) + i + 1});`), ...promptSql];
  const tmp = mkdtempSync(join(bundle, ".register-"));
  try {
    const readback = join(tmp, "readback");
    for (const { key, filename, sha, type } of fileRefs) {
      const name = `${stagingBucket}/${key}`;
      wrangler(["r2", "object", "put", name, "--file", filename, "--content-type", type, "--remote"], { remote: true, quiet: true });
      wrangler(["r2", "object", "get", name, "--file", readback, "--remote"], { remote: true, quiet: true });
      if (hash(readFileSync(readback)) !== sha) throw new Error("R2 read-back checksum mismatch");
      rmSync(readback);
    }
    const registration = join(tmp, "register.sql");
    writeFileSync(registration, sql.join("\n"));
    d1File("production", registration);
    const [rows] = d1Query<{ n: number }>("production",
      `SELECT COUNT(*) AS n FROM public_hw_codes WHERE n BETWEEN ${first} AND ${first + manifest.sheets.length - 1} AND issue_order IS NOT NULL`);
    if (rows?.[0]?.n !== manifest.sheets.length) throw new Error("registration count differs on read-back");
    console.log(`Registered ${manifest.sheets.length} packets`);
  } finally {
    rmSync(tmp, { recursive: true });
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "packet registration failed");
  process.exitCode = 1;
}
