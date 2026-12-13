/**
 * Reissue one issued, not yet received public handwriting code with more sheets (docs/runbooks/public-handwriting.md).
 *
 * The code keeps its number, split, upload token and its own ten lines (sheet 1). Each further sheet takes the ten
 * screened lines of a donor code: a registered code of the same split that was never issued. The donor is pulled
 * (never issued) and its prompt hashes move to the reissued code, so no line is ever given to two codes.
 *
 *   tsx scripts/public-handwriting/reissue.ts prepare --code HW0001 --donors HW0326,HW0327 --out DIR
 *   python3 scripts/public-handwriting/render.py --reissue-code HW0001 --reissue-token TOKEN \
 *     --reissue-lines DIR/lines.json --out DIR/render
 *   tsx scripts/public-handwriting/reissue.ts apply --bundle DIR --yes-production
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "../lib/args";
import { d1File, d1Query, wrangler } from "../lib/wrangler";
import { CODE, LINES_PER_SHEET, MAX_SHEETS, codeFor, linesKey, pdfKey } from "../../src/shared/public-handwriting";
// Same bucket as register.ts (importing that script would run it).
const stagingBucket = "heocr-review-public-hw-staging";

const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const promptHash = (line: string) => hash(line.normalize("NFC").trim().replace(/\s+/gu, " "));
const numberOf = (code: string) => {
  const m = CODE.exec(code);
  if (!m || codeFor(Number(m[1])) !== code) throw new Error(`bad code ${code}`);
  return Number(m[1]);
};
type Row = { n: number; split: string; lines_sha: string; issued_at: number | null; received_at: number | null;
  pulled_at: number | null; outcome: string | null; delete_pending: string | null; sheets: number; slots: number };
type Plan = { code: string; donors: string[]; lines_sha256: string; sheets: number };

function rows(numbers: number[]): Map<number, Row> {
  const [found] = d1Query<Row>("production", `SELECT c.n, c.split, c.lines_sha, c.issued_at, c.received_at, c.pulled_at,
    c.outcome, c.delete_pending, c.sheets, (SELECT COUNT(*) FROM public_hw_slots s WHERE s.n=c.n) AS slots
    FROM public_hw_codes c WHERE c.n IN (${numbers.join(",")})`);
  return new Map((found ?? []).map((row) => [row.n, row]));
}

/** The code must be issued and untouched; each donor must be registered, never issued, not pulled, same split. */
function check(code: number, donors: number[]): Map<number, Row> {
  const found = rows([code, ...donors]);
  const own = found.get(code);
  if (!own || own.issued_at === null || own.received_at !== null || own.outcome !== null || own.delete_pending !== null ||
      own.slots !== 0 || own.pulled_at !== null) {
    throw new Error(`${codeFor(code)} must be issued, with nothing uploaded or decided`);
  }
  for (const n of donors) {
    const donor = found.get(n);
    if (!donor || donor.issued_at !== null || donor.pulled_at !== null || donor.split !== own.split || donor.sheets !== 1 ||
        donor.slots !== 0) {
      throw new Error(`${codeFor(n)} must be registered, never issued, not pulled, one sheet, split ${own.split}`);
    }
  }
  return found;
}

function stagedLines(code: string, expectedSha: string, dir: string): string[] {
  const file = join(dir, `${code}.lines.json`);
  wrangler(["r2", "object", "get", `${stagingBucket}/${linesKey(code)}`, "--file", file, "--remote"], { remote: true, quiet: true });
  const body = readFileSync(file);
  rmSync(file);
  if (hash(body) !== expectedSha) throw new Error(`${code}: staged lines differ from the registered checksum`);
  const lines: unknown = JSON.parse(body.toString("utf8"));
  if (!Array.isArray(lines) || lines.length % LINES_PER_SHEET || lines.some((x) => typeof x !== "string")) {
    throw new Error(`${code}: staged lines are not whole sheets`);
  }
  return lines as string[];
}

function prepare(flags: Record<string, string | boolean>) {
  const code = String(flags.code ?? "");
  const donorCodes = String(flags.donors ?? "").split(",").filter(Boolean);
  const out = typeof flags.out === "string" ? resolve(flags.out) : "";
  const n = numberOf(code);
  const donors = donorCodes.map(numberOf);
  if (!out || existsSync(out) || !donors.length || new Set(donors).size !== donors.length || donors.includes(n)) {
    throw new Error("use prepare --code HWnnnn --donors HWaaaa,HWbbbb --out NEW_DIR");
  }
  const found = check(n, donors);
  const own = found.get(n)!;
  if (own.sheets + donors.length > MAX_SHEETS) throw new Error(`a code has at most ${MAX_SHEETS} sheets`);
  const tmp = mkdtempSync(join(resolve("."), ".reissue-"));
  let lines: string[];
  try {
    lines = stagedLines(code, own.lines_sha, tmp);
    if (lines.length !== own.sheets * LINES_PER_SHEET) throw new Error(`${code}: line count differs from its sheets`);
    for (const donor of donors) {
      const extra = stagedLines(codeFor(donor), found.get(donor)!.lines_sha, tmp);
      if (extra.length !== LINES_PER_SHEET) throw new Error(`${codeFor(donor)} must hold one sheet`);
      lines.push(...extra);
    }
  } finally {
    rmSync(tmp, { recursive: true });
  }
  // Every line is already registered, each to the code that holds it now, and none repeats.
  const digests = lines.map(promptHash);
  if (new Set(digests).size !== digests.length) throw new Error("a line repeats");
  const [registered] = d1Query<{ sha: string; n: number }>("production",
    `SELECT sha, n FROM public_hw_prompt_hashes WHERE n IN (${[n, ...donors].join(",")})`);
  const owner = new Map((registered ?? []).map((r) => [r.sha, r.n]));
  const holders = [n, ...donors];
  digests.forEach((d, i) => {
    const expected = i < own.sheets * LINES_PER_SHEET ? n : donors[Math.floor(i / LINES_PER_SHEET) - own.sheets]!;
    if (owner.get(d) !== expected || !holders.includes(expected)) throw new Error(`line ${i + 1} is not registered to its code`);
  });
  if (owner.size !== digests.length) throw new Error("the codes hold registered lines that are not in the packet");
  const body = JSON.stringify(lines, null, 0);
  mkdirSync(out, { mode: 0o700 });
  writeFileSync(join(out, "lines.json"), body, { mode: 0o600 });
  const plan: Plan = { code, donors: donorCodes, lines_sha256: hash(body), sheets: lines.length / LINES_PER_SHEET };
  writeFileSync(join(out, "plan.json"), JSON.stringify(plan, null, 2) + "\n", { mode: 0o600 });
  console.log(`${code}: ${plan.sheets} sheets (${donorCodes.join(", ")} donate theirs); lines in ${join(out, "lines.json")}`);
}

function apply(flags: Record<string, string | boolean>) {
  const bundle = typeof flags.bundle === "string" ? resolve(flags.bundle) : "";
  if (!bundle || flags["yes-production"] !== true) throw new Error("use apply --bundle DIR --yes-production");
  const plan = JSON.parse(readFileSync(join(bundle, "plan.json"), "utf8")) as Plan;
  const render = JSON.parse(readFileSync(join(bundle, "render", "manifest.json"), "utf8")) as
    { reissue: string; local: boolean; sheets: number; pdf_sha256: string; lines_sha256: string };
  const n = numberOf(plan.code);
  const donors = plan.donors.map(numberOf);
  const pdf = join(bundle, "render", `${plan.code}.pdf`);
  const json = join(bundle, "render", `${plan.code}.json`);
  const pdfBytes = readFileSync(pdf);
  const jsonBytes = readFileSync(json);
  const planned = JSON.parse(readFileSync(join(bundle, "lines.json"), "utf8")) as string[];
  if (render.reissue !== plan.code || render.local !== false || render.sheets !== plan.sheets ||
      hash(pdfBytes) !== render.pdf_sha256 || hash(jsonBytes) !== render.lines_sha256 || pdfBytes.length > 10 * 1024 * 1024 ||
      JSON.stringify(JSON.parse(jsonBytes.toString("utf8"))) !== JSON.stringify(planned) || hash(JSON.stringify(planned)) !== plan.lines_sha256) {
    throw new Error("the rendered packet does not match the plan");
  }
  check(n, donors);
  const tmp = mkdtempSync(join(bundle, ".apply-"));
  try {
    const readback = join(tmp, "readback");
    for (const [key, file, sha, type] of [[pdfKey(plan.code), pdf, render.pdf_sha256, "application/pdf"],
      [linesKey(plan.code), json, render.lines_sha256, "application/json"]] as const) {
      const name = `${stagingBucket}/${key}`;
      wrangler(["r2", "object", "put", name, "--file", file, "--content-type", type, "--remote"], { remote: true, quiet: true });
      wrangler(["r2", "object", "get", name, "--file", readback, "--remote"], { remote: true, quiet: true });
      if (hash(readFileSync(readback)) !== sha) throw new Error("R2 read-back checksum mismatch");
      rmSync(readback);
    }
    const now = Date.now();
    const sql = [
      `UPDATE public_hw_codes SET pdf_sha='${render.pdf_sha256}', lines_sha='${render.lines_sha256}', sheets=${plan.sheets}
        WHERE n=${n} AND issued_at IS NOT NULL AND received_at IS NULL AND outcome IS NULL AND delete_pending IS NULL;`,
      `UPDATE public_hw_codes SET pulled_at=${now} WHERE n IN (${donors.join(",")}) AND issued_at IS NULL AND pulled_at IS NULL;`,
      `UPDATE public_hw_prompt_hashes SET n=${n} WHERE n IN (${donors.join(",")});`,
    ];
    const file = join(tmp, "reissue.sql");
    writeFileSync(file, sql.join("\n"));
    d1File("production", file);
  } finally {
    rmSync(tmp, { recursive: true });
  }
  const after = rows([n, ...donors]);
  const [moved] = d1Query<{ c: number }>("production", `SELECT COUNT(*) AS c FROM public_hw_prompt_hashes WHERE n=${n}`);
  const own = after.get(n);
  if (own?.sheets !== plan.sheets || own.lines_sha !== render.lines_sha256 || moved?.[0]?.c !== plan.sheets * LINES_PER_SHEET ||
      donors.some((d) => after.get(d)?.pulled_at === null)) {
    throw new Error("reissue read-back differs; check the code and donors by hand");
  }
  // A pulled code's two staged files go, as for any pulled code; their lines now live in the reissued packet.
  const gone = mkdtempSync(join(bundle, ".gone-"));
  try {
    for (const donor of plan.donors) {
      for (const key of [pdfKey(donor), linesKey(donor)]) {
        wrangler(["r2", "object", "delete", `${stagingBucket}/${key}`, "--remote"], { remote: true, quiet: true });
        let present = true;
        try {
          wrangler(["r2", "object", "get", `${stagingBucket}/${key}`, "--file", join(gone, "x"), "--remote"], { remote: true, quiet: true });
        } catch {
          present = false;
        }
        if (present) throw new Error(`${key} is still staged after deletion`);
      }
    }
  } finally {
    rmSync(gone, { recursive: true });
  }
  console.log(`${plan.code} reissued: ${plan.sheets} sheets, pdf ${render.pdf_sha256.slice(0, 12)}; pulled ${plan.donors.join(", ")}`);
}

try {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  if (positional[0] === "prepare") prepare(flags);
  else if (positional[0] === "apply") apply(flags);
  else throw new Error("use prepare or apply (see the comment at the top)");
} catch (error) {
  console.error(error instanceof Error ? error.message : "reissue failed");
  process.exitCode = 1;
}
