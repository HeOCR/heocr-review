import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { estimateNotebookLines, NOTEBOOK_API, type NotebookPage, type NotebookPrompt } from "../../src/shared/notebook";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";
import { contributorRoot, hash, quarantinePrefix } from "../../src/worker/contributor/config";
import { openTrainWriterId } from "../../src/worker/contributor/open-intake";
import type { Env } from "../../src/worker/env";
import { handle } from "../../src/worker/index";
import { sanitizePhoto } from "../../src/worker/ph1/photo";
import { photoFixture } from "../fixtures/ph1/photos";
import { Client } from "./helpers";

const exec = { waitUntil() {} } as unknown as ExecutionContext;
const origin = "http://localhost";
const bucket = env.TRAIN_CAPTURE_MEDIA!;
const flags = { OPEN_CONTRIBUTION_ENABLED: "1", RATERS_HW_ONLY: "1" };
const lineFixture = Array.from({ length: 32 }, (_, i) => `חתול דמיוני צייר ענן ${i + 1}`);
const prompts: NotebookPrompt[] = ["cloud", "garden"].map(id => ({ id, title: { he: "טקסט דמיוני", en: id },
  source: { edition: "invented fixture", url: "https://example.invalid/text", rights: "public-domain",
    artifactSha256: "a".repeat(64), location: "1–32" }, lines: lineFixture }));

async function stage(sources = prompts, split = "TRAIN", admittedPin?: string) {
  const manifest = JSON.stringify({ schema: "heocr.notebook_catalog.v1", split, public: true, prompts: sources });
  const catalogSha256 = await hash(manifest);
  const admission = JSON.stringify({ schema: "heocr.notebook_admission.v1", manifest_sha256: admittedPin ?? catalogSha256, origin: "train_pd" });
  const admissionSha256 = await hash(admission);
  await bucket.put(`${contributorRoot}notebook/catalogs/${catalogSha256}.json`, manifest);
  await bucket.put(`${contributorRoot}notebook/admissions/${admissionSha256}.json`, admission);
  return { NOTEBOOK_CATALOG_SHA256: catalogSha256, NOTEBOOK_ADMISSION_SHA256: admissionSha256 };
}

function call(settings: Partial<Env>, client: Client, path: string, body?: object | Uint8Array<ArrayBuffer>, headers = {}) {
  const photo = body instanceof Uint8Array;
  return handle(new Request(origin + path, { method: body ? "POST" : "GET", body: photo ? body : body ? JSON.stringify(body) : undefined,
    headers: { cookie: client.cookie, origin, "content-type": photo ? "image/jpeg" : "application/json", ...headers },
  }), { ...env, ...flags, ...settings }, exec);
}

const agree = { version: OPEN_CONSENT_VERSION, language: "en", copySha256: openConsentHash("en"), accept: true };

it("gates the exact TRAIN prompts and keeps page codes, photo receipts and consent bound to the writer", async () => {
  const alice = new Client(), bob = new Client(), guest = new Client();
  const actor = await alice.signIn("notebook-fixture-one");
  await bob.signIn("notebook-fixture-two");
  const settings = await stage();
  expect((await call(settings, guest, NOTEBOOK_API)).status).toBe(401);
  expect((await call(settings, alice, NOTEBOOK_API)).status).toBe(403);
  for (const client of [alice, bob]) expect((await call(settings, client, "/api/me/open-consent", agree)).status).toBe(200);
  expect((await call(await stage(prompts, "TEST"), alice, NOTEBOOK_API)).status).toBe(404);
  expect((await call(await stage(prompts, "TRAIN", "f".repeat(64)), alice, NOTEBOOK_API)).status).toBe(404);
  expect((await call({}, alice, NOTEBOOK_API)).status).toBe(404);
  expect((await call(settings, alice, NOTEBOOK_API)).headers.get("cache-control")).toBe("private, no-store");
  const entry = await call(settings, guest, "/write/notebook?lang=en");
  expect(entry.headers.get("location")).toBe("/app/?lang=en#notebook");
  const issue = () => call(settings, alice, `${NOTEBOOK_API}/pages`,
    { promptId: "cloud", catalogSha256: settings.NOTEBOOK_CATALOG_SHA256 });
  const [firstIssue, duplicateIssue] = await Promise.all([issue(), issue()]);
  expect(firstIssue.status).toBe(200);
  expect(duplicateIssue.status).toBe(200);
  const page = await firstIssue.json<NotebookPage>();
  expect(await duplicateIssue.json()).toEqual(page);
  expect(page.lines).toEqual(lineFixture);
  const pagePath = `${NOTEBOOK_API}/pages/${page.code}`, photo = photoFixture("jpg");
  expect((await call(settings, bob, pagePath)).status).toBe(404);
  expect((await call(settings, bob, pagePath + "/photo", photo)).status).toBe(404);
  expect((await call(settings, alice, pagePath + "/photo", photo)).status).toBe(400);
  const headers = { "x-notebook-lines": "13", "x-notebook-privacy": "confirmed" };
  const upload = () => call(settings, alice, pagePath + "/photo", photo, headers);
  expect((await call(settings, alice, pagePath + "/photo", photo, { ...headers, origin: "https://example.invalid" })).status).toBe(403);
  const first = await upload();
  expect(first.status).toBe(201);
  expect(await first.json()).toEqual({ code: page.code, flag: "line_count_mismatch" });
  expect((await upload()).status).toBe(200);
  const writerId = await openTrainWriterId(actor);
  const stored = await bucket.head(`${quarantinePrefix(writerId)}notebook/${page.code}.jpg`);
  const persisted = await env.DB.prepare("SELECT manifest_json FROM notebook_pages WHERE code=?").bind(page.code).first<string>("manifest_json");
  expect(JSON.parse(persisted!)).toMatchObject({ split: "TRAIN", page, consent: { version: OPEN_CONSENT_VERSION } });
  expect(stored?.customMetadata).toMatchObject({ screening: "pending", expectedLines: "32", detectedLines: "13",
    manifestSha256: await hash(persisted!), sha256: await hash(new Uint8Array(sanitizePhoto(photo, true).bytes)) });
  await env.DB.prepare("UPDATE contributor_enrolments SET withdrawn_at='2026-12-14' WHERE writer_id=?").bind(writerId).run();
  expect((await upload()).status).toBe(404);
});

it("estimates invented ink bands without counting full-width notebook rules", () => {
  const width = 100, height = 640;
  const blank = new Uint8ClampedArray(width * height * 4).fill(255);
  expect(estimateNotebookLines(blank, width, height)).toBeNull();
  for (let y = 24; y < 600; y += 18) {
    blank.fill(0, y * width * 4, (y + 1) * width * 4);
    for (let row = y + 3; row < y + 7; row++) blank.fill(0, (row * width + 24) * 4, (row * width + 65) * 4);
  }
  expect(estimateNotebookLines(blank, width, height)).toBe(32);
});
