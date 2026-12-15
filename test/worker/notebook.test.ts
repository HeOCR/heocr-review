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
const prompts: NotebookPrompt[] = ["story", "poem"].flatMap(genre =>
  Array.from({length:3}, (_, i) => ({ page_id:genre + i, genre, title:"טקסט דמיוני", author:"מחבר דמיוני",
    source: { edition:"invented fixture", rights:"public-domain" }, lines:lineFixture })));

async function stage(sources = prompts, split = "TRAIN", admittedPin?: string, rosterOverride?: string) {
  const catalogSha256 = await hash(JSON.stringify(sources));
  const genres = [...new Set(sources.map(p => p.genre))].map(id => ({id,title:{he:id,en:id}}));
  const blocks = [];
  for (const {id:genre} of genres) {
    const group = sources.filter(p => p.genre === genre);
    for (let start=0; start<group.length; start+=32) {
      const pages = group.slice(start,start+32);
      const bytes = JSON.stringify(pages), sha256 = await hash(bytes);
      await bucket.put(`${contributorRoot}notebook/blocks/${sha256}.json`, bytes);
      blocks.push({genre,sha256,ids:pages.map(p => p.page_id)});
    }
  }
  const index = JSON.stringify({schema:"heocr.notebook_index.v2", manifest_sha256:catalogSha256, split, public:true, genres, blocks});
  const indexSha256 = await hash(index);
  const admission = JSON.stringify({schema:"heocr.notebook_admission.v2",manifest_sha256:admittedPin ?? catalogSha256,
    kept:sources.length,keep_ids_sha256:"a".repeat(64),units_sha256:"b".repeat(64),receipt_sha256:"c".repeat(64),
    source_commit:"d".repeat(40),roster_sha256:rosterOverride ?? await hash(sources.map(p => p.page_id).sort().join("\n")+"\n"),
    index_sha256:indexSha256,origin:"train_pd",scope:"writer_prompt_catalog_only"});
  const admissionSha256 = await hash(admission);
  await bucket.put(`${contributorRoot}notebook/indexes/${indexSha256}.json`, index);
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
  expect((await call(settings, guest, "/write/print?lang=en&size=10")).headers.get("location")).toBe("/app/?lang=en#print-handwriting/10");
  expect((await call(settings, guest, "/write")).headers.get("location")).toBe("/app/?lang=he#print-handwriting");
  const issue = () => call(settings, alice, `${NOTEBOOK_API}/pages`,
    { genre:"story", mode:"notebook", count:1, catalogSha256: settings.NOTEBOOK_CATALOG_SHA256 });
  const [firstIssue, duplicateIssue] = await Promise.all([issue(), issue()]);
  expect(firstIssue.status).toBe(200);
  expect(duplicateIssue.status).toBe(200);
  const page = (await firstIssue.json<NotebookPage[]>())[0]!;
  expect(page.genre).toBe("story");
  expect((await duplicateIssue.json<NotebookPage[]>())[0]!.page_id).not.toEqual(page.page_id);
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
  expect(stored?.customMetadata).toMatchObject({ page_id:page.page_id, mode:"notebook", screening: "pending", expectedLines: "32", detectedLines: "13",
    manifestSha256: await hash(persisted!), sha256: await hash(new Uint8Array(sanitizePhoto(photo, true).bytes)) });
  await env.DB.prepare("UPDATE contributor_enrolments SET withdrawn_at='2026-12-14' WHERE writer_id=?").bind(writerId).run();
  expect((await upload()).status).toBe(404);
});

it("never reissues a writer’s page across modes, mixed, races or catalog revisions", async () => {
  const client = new Client();
  await client.signIn("catalog-v2");
  let settings = await stage();
  await call(settings, client, "/api/me/open-consent", agree);
  const issue = (genre:string, count = 1, mode = "print") => call(settings, client, NOTEBOOK_API + "/pages",
    {genre, mode, count, catalogSha256:settings.NOTEBOOK_CATALOG_SHA256});
  expect((await issue("bogus")).status).toBe(404);
  expect((await issue("story", 5)).status).toBe(409);
  const pack = await (await issue("story",2)).json<NotebookPage[]>();
  expect(pack).toHaveLength(2);
  expect(pack.every(p => p.genre === "story" && p.mode === "print")).toBe(true);
  expect(await (await call(settings,client,NOTEBOOK_API + "/pages/" + pack[0]!.code)).json()).toEqual(pack[0]);
  const upload = await call(settings,client,NOTEBOOK_API + "/pages/" + pack[1]!.code + "/photo",photoFixture("jpg"),
    {"x-notebook-privacy":"confirmed"});
  expect(upload.status).toBe(201);
  const next = await Promise.all([issue("story"), issue("story",1,"notebook")]);
  expect(next.map(r => r.status).sort()).toEqual([200,409]);
  const final = await next.find(r => r.status === 200)!.json<NotebookPage[]>();
  expect(new Set([...pack,...final].map(p => p.page_id)).size).toBe(3);
  settings = await stage([...prompts].reverse());
  expect((await issue("story")).status).toBe(409);
  const mixed = await (await issue("mixed",2)).json<NotebookPage[]>();
  expect(mixed.map(p => p.genre)).toEqual(["poem","poem"]);
  expect((await issue("mixed")).status).toBe(200);
  expect((await issue("mixed")).status).toBe(409);
});

it("refuses duplicate IDs, retired catalogs, damaged blocks and old PDF issuance", async () => {
  const client = new Client();
  await client.signIn("catalog-invalid");
  const settings = await stage();
  await call(settings,client,"/api/me/open-consent",agree);
  expect((await call(await stage([...prompts,prompts[0]!]),client,NOTEBOOK_API)).status).toBe(404);
  expect((await call(await stage(prompts,"TRAIN",undefined,"f".repeat(64)),client,NOTEBOOK_API)).status).toBe(404);
  const key = (pin:string) => `${contributorRoot}notebook/admissions/${pin}.json`;
  const retired = JSON.stringify({schema:"heocr.notebook_admission.v1",manifest_sha256:settings.NOTEBOOK_CATALOG_SHA256,origin:"train_pd"});
  const old = await hash(retired);
  await bucket.put(key(old), retired);
  expect((await call({...settings,NOTEBOOK_ADMISSION_SHA256:old},client,NOTEBOOK_API)).status).toBe(404);
  const sha = await hash(JSON.stringify(prompts.filter(p => p.genre === "story")));
  await bucket.put(`${contributorRoot}notebook/blocks/${sha}.json`, "[]");
  expect((await call(settings,client,NOTEBOOK_API+"/pages",{genre:"story",count:1,mode:"notebook",
    catalogSha256:settings.NOTEBOOK_CATALOG_SHA256})).status).toBe(404);
  expect((await call(settings,client,"/contribute?package=W-05-01")).status).toBe(410);
  expect((await call(settings,client,"/api/contribute/upload",{},{"x-contrib-package":"W-05-01"})).status).toBe(410);
  expect((await call(settings,client,"/api/write/pdf")).ok).toBe(false);
  expect((await call(settings,client,"/api/write/issue",{})).ok).toBe(false);
});

it("draws five pages per genre and mixed from 6,000 fixtures and issues the largest print pack", async () => {
  const source = Array.from({length:6000}, (_,i) => ({...prompts[0]!,page_id:"p"+i,genre:"g"+(i%7)}));
  const settings = await stage(source);
  const readers = [new Client(), new Client()];
  for (const [i, client] of readers.entries()) {
    await client.signIn("large-catalog-" + i);
    const language = i ? "he" : "en";
    await call(settings,client,"/api/me/open-consent",{...agree,language,copySha256:openConsentHash(language)});
    const {choices} = await (await call(settings,client,NOTEBOOK_API)).json<{choices:{id:string}[]}>();
    expect(choices).toHaveLength(8);
    const seen = new Set<string>();
    for (const {id} of choices) {
      const res = await call(settings, client, NOTEBOOK_API + "/pages",
        {genre:id,mode:"print",count:5,catalogSha256:settings.NOTEBOOK_CATALOG_SHA256});
      expect(res.status).toBe(200);
      const pages = await res.json<NotebookPage[]>();
      expect(pages).toHaveLength(5);
      for (const page of pages) {
        if (id !== "mixed") expect(page.genre).toBe(id);
        seen.add(page.page_id);
      }
    }
    expect(seen.size).toBe(40);
  }
  const printer = new Client();
  await printer.signIn("large-print");
  await call(settings,printer,"/api/me/open-consent",agree);
  const pack = await call(settings, printer, NOTEBOOK_API + "/pages",
    {genre:"mixed", mode:"print", count:30, catalogSha256:settings.NOTEBOOK_CATALOG_SHA256});
  expect(pack.status).toBe(200);
  expect(new Set((await pack.json<NotebookPage[]>()).map(p => p.page_id)).size).toBe(30);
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
