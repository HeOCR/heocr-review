import { restrictedStaticDirectory } from "../src/tasks/restricted_reference";
import { OPEN_CONSENT_DIGEST } from "../src/shared/open-contribution";
/**
 * Deploy HeOCR Review with the credentials in ~/.config/heocr/cloudflare.env.
 *
 *   tsx scripts/deploy.ts production --yes-production   (only when the maintainer says so)
 *
 * It creates the D1 database if needed (and records its id in wrangler.jsonc), applies migrations, builds the
 * frontend, and deploys with GOOGLE_CLIENT_ID as a var and the secrets from
 * ~/.config/heocr/<worker>.secrets.json (heocr-review; generated on first deploy, mode 0600; keep it:
 * REVIEWER_ID_SECRET must never change, or every reviewer gets a new pseudonym).
 * ADMIN_REVIEWER_IDS is read from that file too; add the maintainer's rv_... id there and redeploy.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "./lib/args";
import { d1Query, loadCredentials, wrangler } from "./lib/wrangler";

const ROOT = resolve(import.meta.dirname, "..");
const CONFIG = join(ROOT, "wrangler.jsonc");

export function assertNoDevAuth(configText: string): void {
  if (/DEV_AUTH_BYPASS/.test(configText.replace(/\/\/.*$/gm, ""))) throw new Error("wrangler.jsonc must never set DEV_AUTH_BYPASS");
  if (/"ENVIRONMENT"\s*:\s*"development"/.test(configText)) throw new Error("wrangler.jsonc must never set ENVIRONMENT=development");
}

export function assertNoRestrictedStaticMedia(root: string, restrictedBatchIds: string[] = []): void {
  const media = join(root, "media");
  if (existsSync(media) && readdirSync(media).some((name) => restrictedStaticDirectory(name) || restrictedBatchIds.includes(name))) {
    throw new Error("protected review media must be absent from the Worker static asset bundle");
  }
}

/** The approved copy pin is deployment metadata, not a replacement for the maintainer's approval. */
export function assertPublicHwLaunch(configText: string, secrets: Record<string, string>, copyBytes: Buffer): void {
  const config = configText.replace(/^\s*\/\/.*$/gm, "");
  if (/"PUBLIC_HW_(?:ENABLED|ISSUING)"\s*:/.test(config)) {
    throw new Error("manage public handwriting flags in the Worker secrets file");
  }
  const provisioned = /"PUBLIC_HW_(?:COVERS|STAGING)"/.test(config);
  const active = secrets.PUBLIC_HW_ENABLED === "1" || secrets.PUBLIC_HW_ISSUING === "1";
  if (!active && !provisioned) return;
  if (!/"PUBLIC_HW_COVERS"/.test(config) || !/"PUBLIC_HW_STAGING"/.test(config) ||
      !/"crons"\s*:\s*\[\s*"\*\/5 \* \* \* \*"/.test(config)) {
    throw new Error("public handwriting needs both private buckets and five-minute maintenance");
  }
  if (secrets.PUBLIC_HW_APPROVED_COPY_SHA256 !== createHash("sha256").update(copyBytes).digest("hex")) {
    throw new Error("public handwriting copy must have the maintainer's exact approved SHA-256");
  }
  if (!active) return;
  if (secrets.PUBLIC_HW_ISSUING === "1" && secrets.PUBLIC_HW_ENABLED !== "1") {
    throw new Error("public handwriting issuing requires the public route flag");
  }
  const verifiers = [secrets.PUBLIC_HW_PRIMARY_SHA256, secrets.PUBLIC_HW_AUDIT_SHA256, secrets.PUBLIC_HW_INTAKE_SHA256];
  if ((secrets.PUBLIC_HW_KEY?.length ?? 0) < 32 ||
      verifiers.some(value => !value || !/^[0-9a-f]{64}$/.test(value)) ||
      new Set(verifiers).size !== verifiers.length) {
    throw new Error("public handwriting needs a signing key and three separate operator verifiers");
  }
}

/** A Google-only launch keeps the same approval and audience checks. */
export function configureOpenContribution(configText: string, secrets: Record<string, string>, approvedCopy?: string | true): boolean {
  if (approvedCopy !== undefined && approvedCopy !== OPEN_CONSENT_DIGEST) {
    throw new Error("open contribution needs the maintainer's exact approved consent SHA-256");
  }
  if (approvedCopy === undefined && secrets.OPEN_CONTRIBUTION_ENABLED !== "1") return false;
  if ((approvedCopy ?? secrets.OPEN_CONTRIBUTION_APPROVED_COPY_SHA256) !== OPEN_CONSENT_DIGEST ||
      !/"RATERS_HW_ONLY"\s*:\s*"1"/.test(configText)) {
    throw new Error("open contribution requires approved copy and RATERS_HW_ONLY");
  }
  if (approvedCopy === undefined || (secrets.OPEN_CONTRIBUTION_ENABLED === "1" &&
      secrets.OPEN_CONTRIBUTION_APPROVED_COPY_SHA256 === approvedCopy)) return false;
  secrets.OPEN_CONTRIBUTION_ENABLED = "1";
  secrets.OPEN_CONTRIBUTION_APPROVED_COPY_SHA256 = approvedCopy;
  return true;
}

function setDatabaseId(configText: string, dbName: string, id: string): string {
  const pattern = new RegExp(`("database_name":\\s*"${dbName}",\\s*"database_id":\\s*")([0-9a-f-]{36})(")`);
  if (!pattern.test(configText)) throw new Error(`cannot find database ${dbName} in wrangler.jsonc`);
  return configText.replace(pattern, `$1${id}$3`);
}

function githubCredentials(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  if ((statSync(path).mode & 0o777) !== 0o600) throw new Error("GitHub OAuth credential file must have mode 600");
  let value: Record<string,unknown> | null;
  try {
    value = JSON.parse(readFileSync(path,"utf8")) as Record<string,unknown> | null;
  } catch {
    throw new Error("could not read the GitHub OAuth credential file as JSON");
  }
  const keys = ["GITHUB_CLIENT_ID","GITHUB_CLIENT_SECRET"];
  if (!value || !keys.every(key => typeof value![key] === "string" && /^[A-Za-z0-9_-]+$/.test(value![key]))) {
    throw new Error("GitHub OAuth credential file needs both credentials");
  }
  return Object.fromEntries(keys.map(key => [key,value![key] as string]));
}

function main(): void {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  // Production is the only remote environment (the preview environment was removed on 2026-11-19, the maintainer's
  // decision): test on a local Worker (docs/runbooks/testing-and-imports.md).
  const envName = positional[0];
  if (envName !== "production") throw new Error("deploy production (the only remote environment; test locally with npm run dev)");
  if (flags["yes-production"] !== true) throw new Error("production needs --yes-production");
  // Production is wrangler.jsonc's top-level environment; --env= names it explicitly.
  const envFlags = ["--env="];
  const workerName = "heocr-review";
  const dbName = workerName;

  const creds = loadCredentials();
  for (const key of ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"]) {
    if (!creds[key]) throw new Error(`${key} is missing from the credentials file`);
  }
  const clientId = creds.GOOGLE_OAUTH_CLIENT_ID ?? "";
  if (!clientId) {
    if (envName === "production") throw new Error("GOOGLE_OAUTH_CLIENT_ID is missing from the credentials file");
    console.warn("GOOGLE_OAUTH_CLIENT_ID is not set yet: the deploy has no sign-in (the page says so)");
  }
  let configText = readFileSync(CONFIG, "utf8");
  assertNoDevAuth(configText);
  assertNoRestrictedStaticMedia(join(ROOT, "public"));

  // Secrets: generated once, kept outside the repo.
  // One file per Worker, never shared: heocr-review.secrets.json (production).
  const secretsPath = join(homedir(), ".config", "heocr", `${workerName}.secrets.json`);
  const secrets: Record<string, string> = existsSync(secretsPath) ? (JSON.parse(readFileSync(secretsPath, "utf8")) as Record<string, string>) : {};
  assertPublicHwLaunch(configText, secrets, readFileSync(join(ROOT, "src", "shared", "public-handwriting.he.json")));
  const github = githubCredentials(join(homedir(),".config","heocr","heocr-review-github.json"));
  const compareExistingGithub = flags["compare-existing-github-secret"] === true;
  if (compareExistingGithub && (!github.GITHUB_CLIENT_SECRET || secrets.GITHUB_CLIENT_ID || secrets.GITHUB_CLIENT_SECRET)) {
    throw new Error("GitHub comparison needs the separate credential file and must preserve the deployed GitHub credentials");
  }
  const githubDigest = github.GITHUB_CLIENT_SECRET
    ? {GITHUB_CLIENT_SECRET_SHA256:createHash("sha256").update(github.GITHUB_CLIENT_SECRET).digest("hex")}
    : {};
  let changed = configureOpenContribution(configText,secrets,flags["open-contribution-approved-copy-sha256"]);

  // D1 database
  const list = JSON.parse(wrangler(["d1", "list", "--json"], { remote: true, quiet: true })) as { name: string; uuid: string }[];
  let db = list.find((d) => d.name === dbName);
  if (!db) {
    wrangler(["d1", "create", dbName], { remote: true, quiet: true });
    const again = JSON.parse(wrangler(["d1", "list", "--json"], { remote: true, quiet: true })) as { name: string; uuid: string }[];
    db = again.find((d) => d.name === dbName);
    if (!db) throw new Error(`created ${dbName} but cannot find it`);
    console.log(`created D1 database ${dbName}`);
  }
  if (!configText.includes(db.uuid)) {
    configText = setDatabaseId(configText, dbName, db.uuid);
    writeFileSync(CONFIG, configText);
    console.log(`recorded ${dbName} id in wrangler.jsonc (commit it)`);
  }

  wrangler(["d1", "migrations", "apply", "DB", "--remote", ...envFlags], { remote: true, input: "y\n" });
  const privateBatches = d1Query<{ id: string }>("production", "SELECT id FROM batches WHERE restricted_reference=1")[0] ?? [];
  assertNoRestrictedStaticMedia(join(ROOT, "public"), privateBatches.map((row) => row.id));

  for (const key of ["SESSION_SECRET", "REVIEWER_ID_SECRET", "CONTRIBUTOR_PAYMENT_CODE_SECRET"]) {
    if (!secrets[key]) {
      secrets[key] = randomBytes(32).toString("hex");
      changed = true;
    }
  }
  if (secrets.ADMIN_REVIEWER_IDS === undefined) {
    secrets.ADMIN_REVIEWER_IDS = "";
    changed = true;
  }
  if (changed) {
    writeFileSync(secretsPath, JSON.stringify(secrets, null, 2) + "\n", { mode: 0o600 });
    console.log(`wrote ${secretsPath} (mode 0600; back it up, never commit it)`);
  }
  chmodSync(secretsPath, 0o600);

  const build = spawnSync("node", ["scripts/build-web.mjs"], { cwd: ROOT, stdio: "inherit" });
  if (build.status !== 0) throw new Error("frontend build failed");

  const staging = github.GITHUB_CLIENT_ID ? mkdtempSync(join(tmpdir(),"review-deploy-")) : null;
  try {
    const deploySecrets = staging ? join(staging,"secrets.json") : secretsPath;
    // Cloudflare preserves omitted secret bindings. Comparison uploads only the local digest, so the
    // callback can check the previous deployment's secret and report a boolean to a filtered tail.
    if (staging) writeFileSync(deploySecrets,JSON.stringify({
      ...secrets,...(compareExistingGithub ? {} : github),...githubDigest,
    }),{mode:0o600});
    wrangler(["deploy", ...envFlags, ...(clientId ? ["--var", `GOOGLE_CLIENT_ID:${clientId}`] : []), "--secrets-file", deploySecrets], {
      remote: true,
    });
  } finally {
    if (staging) rmSync(staging,{recursive:true});
  }
  const sub = creds.CLOUDFLARE_WORKERS_SUBDOMAIN;
  console.log(sub ? `deployed: https://${workerName}.${sub}.workers.dev` : `deployed ${workerName}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
