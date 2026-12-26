import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { photoFixture } from "../fixtures/ph1/photos";
import { hash } from "../../src/worker/contributor/config";
import type { Env } from "../../src/worker/env";
import { handle } from "../../src/worker/index";
import { contributeEvent, plainName, plainPdf } from "../../src/worker/contribute";

const origin = "https://review.heocr.org";
const preview = "invented-preview-key-0123456789";
const token = "heocr_contrib_v1_" + "c".repeat(43);
const settings = { event: "contrib-fixture", daily_cap: 4, per_code_daily: 3,
  consent: { version: "contrib-fixture-1", text: { he: "נוסח הסכמה מומצא לבדיקה", en: "Invented fixture consent" } },
  adult: { he: "שורת גיל מומצאת", en: "Invented age line" } };
const legacyHandwriting = { consent: { version: "contrib-fixture-hw-1", text: { he: "הסכמת כתב יד מומצאת", en: "Invented handwriting consent" } },
  thanks: { he: "תודה מומצאת לכתב יד", en: "Invented handwriting thanks" } };
const hw = { "x-contrib-package": "W-05-10" };
const code = "ABCDE23456", other = "XYZ2345678";
const bucket = env.TRAIN_CAPTURE_MEDIA!;
const sealed = env.SEALED_HANDWRITING_MEDIA!;
const exec = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const pdf = (body = "1 0 obj << /Type /Catalog >> endobj") =>
  new TextEncoder().encode(`%PDF-1.7\n${body}\n${"%".repeat(64)}\ntrailer << /Root 1 0 R >>\n%%EOF\n`);
let config: Env;

beforeEach(async () => {
  for (const b of [bucket, sealed]) {
    const listed = await b.list({ prefix: "contrib/" });
    if (listed.objects.length) await b.delete(listed.objects.map(o => o.key));
  }
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T08:30:00+02:00"));
  config = { ...env, ENVIRONMENT: "production", CONTRIB_ENABLED: "1", CONTRIB_PREVIEW_SHA256: await hash(preview),
    CONTRIB_OPERATOR_SHA256: await hash(token), CONTRIB_CONFIG: JSON.stringify(settings),
    // Cloudflare's limiter keeps its count across tests; each test gets one that lets everything through.
    CONTRIB_LIMITER: { limit: async () => ({ success: true }) } };
});
afterEach(() => vi.useRealTimers());

const get = (path: string, bearer?: string, overrides: Partial<Env> = {}) =>
  handle(new Request(origin + path, { headers: bearer ? { authorization: "Bearer " + bearer } : {} }), { ...config, ...overrides }, exec);
const send = (bytes: Uint8Array = photoFixture("jpg"), headers: Record<string, string> = {}, overrides: Partial<Env> = {}) =>
  handle(new Request(origin + "/api/contribute/upload", { method: "POST", body: bytes, headers: { origin,
    "content-type": "application/octet-stream", "x-contrib-code": code, "x-contrib-package": "P-10-03",
    "x-contrib-consent": "confirmed", "x-contrib-consent-version": settings.consent.version, "x-contrib-consent-language": "he",
    "x-contrib-adult": "confirmed", "x-contrib-filename": "IMG_0001.jpg", ...headers } }), { ...config, ...overrides }, exec);

it("redirects older contribution page links and preserves their query strings", async () => {
  for (const path of ["/app/contributor", "/app/contribute/", "/app/contribution/old", "/upload",
    "/upload/", "/uploads", "/upload.html", "/app/upload"]) {
    const query = "?package=W-05-10&lang=en&key=%2f%2B&lang=he";
    const response = await get(path + query);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/contribute" + query);
    expect(response.headers.get("cache-control")).toContain("no-store");
  }
  const head = await handle(new Request(origin + "/app/contributor", { method: "HEAD" }), config, exec);
  expect(head.status).toBe(302);
  expect(head.headers.get("location")).toBe("/contribute");
  const response = await get("/app/contributor?package=W-05-10&lang=en");
  const page = await (await get(response.headers.get("location")!)).text();
  expect(page).toContain('data-package="W-05-10"');
  expect(page).toContain('<html lang="en" dir="ltr">');
});

it("keeps upload API requests and non-navigation requests outside the redirect", async () => {
  expect((await get("/api/contribute/upload")).status).toBe(404);
  const post = await handle(new Request(origin + "/upload", { method: "POST" }), config, exec);
  expect(post.headers.has("location")).toBe(false);
  expect((await send()).status).toBe(201);
});

it("opens sign-in from the bare contribution URL without redirecting print pack links", async () => {
  const enabled = {OPEN_CONTRIBUTION_ENABLED:"1", RATERS_HW_ONLY:"1"};
  for (const path of ["/contribute", "/contribute/"]) {
    const response = await get(path, undefined, enabled);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/app/#open");
    expect(response.headers.get("cache-control")).toContain("no-store");
  }
  const head = await handle(new Request(origin+"/contribute",{method:"HEAD"}),{...config,...enabled},exec);
  expect(head.headers.get("location")).toBe("/app/#open");
  const page = await get("/contribute?lang=en&package=P-02-01", undefined, enabled);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('data-package="P-02-01"');
  expect((await get("/contribute?lang=en", undefined, enabled)).status).toBe(200);
  const bookmark = await get("/upload", undefined, enabled);
  expect(bookmark.headers.get("location")).toBe("/contribute?lang=he");
  expect((await get(bookmark.headers.get("location")!,undefined,enabled)).status).toBe(200);
  expect((await get("/contribute?invite=preview", undefined, enabled)).status).toBe(404);
  expect((await send(undefined, {}, enabled)).status).toBe(201);
  expect((await get("/contribute")).status).toBe(200);
});

it("stays closed unless its settings are valid, and opens to a preview key before it opens to everyone", async () => {
  expect((await get("/contribute")).status).toBe(200);
  for (const broken of [undefined, "{}", JSON.stringify({ ...settings, event: "ph2-x" }), JSON.stringify({ ...settings, daily_cap: 0 }),
    JSON.stringify({ ...settings, adult: { he: "", en: "x" } }), JSON.stringify({ ...settings, consent: { version: "v v", text: settings.consent.text } })]) {
    expect(contributeEvent(broken)).toBeNull();
    expect((await get("/contribute", undefined, { CONTRIB_CONFIG: broken })).status).toBe(404);
  }
  const closed = { CONTRIB_ENABLED: undefined };
  expect((await get("/contribute", undefined, closed)).status).toBe(404);
  expect((await get("/contribute?key=wrong-key-but-long-enough", undefined, closed)).status).toBe(404);
  const page = await (await get(`/contribute?key=${preview}&package=P-02-01`, undefined, closed)).text();
  expect(page).toContain(`data-preview="${preview}"`);
  expect(page).toContain("P-02-01");
  expect((await send(undefined, {}, closed)).status).toBe(404);
  expect((await send(undefined, { "x-contrib-preview": preview }, closed)).status).toBe(201);
  expect((await get("/contribute", undefined, { TRAIN_CAPTURE_MEDIA: undefined })).status).toBe(404);
});

it("reads only package and lang from the address, and shows Hebrew first with English beside it", async () => {
  const he = await (await get("/contribute?package=P-10-03")).text();
  expect(he).toContain('<html lang="he" dir="rtl">');
  expect(he).toContain(settings.consent.text.he);
  expect(he).toContain(settings.consent.text.en);
  expect(he).toContain(settings.adult.he);
  expect(he).toContain('data-package="P-10-03"');
  expect(he).not.toContain("data-preview");
  expect(await (await get("/contribute?lang=en")).text()).toContain('<html lang="en" dir="ltr">');
  expect(await (await get("/contribute?package=X-99")).text()).not.toContain("data-package");
  expect((await get("/contribute?utm_source=x")).status).toBe(404);
  // three plain pickers: a mixed accept list makes Android offer only the camera or the document picker, no gallery
  expect(he).toContain('<input id="camera" type="file" accept="image/*" capture="environment">');
  expect(he).toContain('<input id="gallery" type="file" accept="image/*" multiple>');
  expect(he).toContain('<input id="files" type="file" accept="application/pdf,image/*" multiple>');
  const script = await get("/contribute/upload.js");
  expect(script.headers.get("content-type")).toContain("javascript");
  expect(await script.text()).toContain('"/api/contribute/upload"');
});

it("stores a photo without its location in the training bucket, under the day and the visitor's code", async () => {
  const response = await send();
  expect(response.status).toBe(201);
  const listed = await bucket.list({ prefix: "contrib/contrib-fixture/2026-12-06/" + code + "/", include: ["customMetadata"] });
  expect(listed.objects).toHaveLength(1);
  const m = listed.objects[0]!.customMetadata!;
  expect(m.writer).toBe("unknown");
  expect([m.package, m.originalFilename, m.mime, m.consentLanguage, m.adult]).toEqual(["P-10-03", "IMG_0001.jpg", "image/jpeg", "he", "confirmed"]);
  expect(m.consentSha256).toBe(await hash(settings.consent.text.he));
  expect(m.adultSha256).toBe(await hash(settings.adult.he));
  expect(JSON.parse(m.removedTags!).length).toBeGreaterThan(0);
  expect(m.originalSha256).not.toBe(m.sanitizedSha256);
  for (const ext of ["png", "heic"] as const) expect((await send(photoFixture(ext), { "x-contrib-filename": "x." + ext })).status).toBe(201);
});

it("requires exact TRAIN admissions and places new packs in separate capture records", async () => {
  const packs: Record<string,{manifest_sha256:string;admission_sha256:string}> = {};
  const allowed = [["FB-02-01","forms-inv-fill"],["FF-02-01","forms-inv-prefilled"],["T-02-01","public-tables"]] as const;
  for (const [id,split,source] of [...allowed.map(([id]) => [id,"train","own_synthetic"]),
    ["FB-02-09","dev","cc0"],["T-02-09","train","private_train_only"]] as string[][]) {
    const manifest_sha256 = await hash(id!);
    const receipt = JSON.stringify({schema:"heocr.print_pack_admission.v1",package_id:id,manifest_sha256,split,origin:source});
    const admission_sha256 = await hash(receipt);
    await bucket.put(`contributor-v1/print-pack-admissions/${admission_sha256}.json`,receipt);
    packs[id!] = {manifest_sha256,admission_sha256};
  }
  const registry = JSON.stringify({schema:"heocr.print_pack_registry.v1",packs});
  const pin = await hash(registry);
  await bucket.put(`contributor-v1/print-pack-registry/${pin}.json`,registry);
  const opts = {CONTRIB_PACKS_SHA256:pin,OPEN_CONTRIBUTION_ENABLED:"1",RATERS_HW_ONLY:"1"};
  for (const id of ["FB-02-09","T-02-09"]) {
    const manifest = packs[id]!.manifest_sha256;
    expect((await get(`/contribute?package=${id}&manifest=${manifest}`,undefined,opts)).status).toBe(404);
    expect((await send(undefined,{"x-contrib-package":id,"x-contrib-manifest":manifest},opts)).status).toBe(404);
  }
  for (const [id] of allowed) {
    const manifest = packs[id]!.manifest_sha256;
    expect((await get(`/contribute?package=${id}&manifest=${manifest}`)).status).toBe(404);
    expect((await get(`/contribute?package=${id}`,undefined,opts)).status).toBe(404);
    expect((await send(undefined,{"x-contrib-package":id,"x-contrib-manifest":"0".repeat(64)},opts)).status).toBe(404);
    const page = await get(`/contribute?package=${id}&manifest=${manifest}&lang=en`,undefined,opts);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`data-manifest="${manifest}"`);
    expect((await send(undefined,{"x-contrib-package":id,"x-contrib-manifest":manifest},opts)).status).toBe(201);
  }
  const dump = await get("/api/contribute/operator/export?day=2026-12-06",token,opts);
  const data = await dump.json<{files:{key:string;package:string;train_record:string;pack_manifest_sha256:string;download:string}[]}>();
  expect(data.files).toHaveLength(3);
  for (const [id,record] of allowed) {
    const row = data.files.find(file => file.package === id)!;
    expect(row).toMatchObject({train_record:record,pack_manifest_sha256:packs[id]!.manifest_sha256});
    expect(row.key).toContain(`/${record}/${id}/${packs[id]!.manifest_sha256}/`);
    expect((await get(row.download,token,opts)).status).toBe(200);
  }
});

it("announces and serves only the exact admitted PDF after the open contribution launch", async () => {
  const id = "FB-05-01", fixture = new Uint8Array(pdf()), pdf_sha256 = await hash(fixture);
  const manifest_sha256 = await hash(id);
  const receipt = JSON.stringify({schema:"heocr.print_pack_admission.v1",package_id:id,manifest_sha256,
    pdf_sha256,split:"train",origin:"own_synthetic"});
  const admission_sha256 = await hash(receipt);
  const entry = {manifest_sha256,admission_sha256,pdf_sha256};
  const registry = JSON.stringify({schema:"heocr.print_pack_registry.v1",packs:{[id]:entry}});
  const pin = await hash(registry);
  await bucket.put(`contributor-v1/print-pack-admissions/${admission_sha256}.json`,receipt);
  await bucket.put(`contributor-v1/print-pack-registry/${pin}.json`,registry);
  const key = `contributor-v1/print-pack-pdfs/${pdf_sha256}.pdf`;
  await bucket.put(key,fixture);
  const opts = {CONTRIB_PACKS_SHA256:pin,OPEN_CONTRIBUTION_ENABLED:"1",RATERS_HW_ONLY:"1"};
  const url = `/contribute/packs/${id}.pdf?manifest=${manifest_sha256}`;
  expect(await (await get("/contribute/packs.json",undefined,{CONTRIB_PACKS_SHA256:pin})).json()).toEqual({packs:[]});
  const published = await get("/contribute/packs.json",undefined,opts);
  expect(published.headers.get("access-control-allow-origin")).toBe("https://heocr.org");
  expect(await published.json()).toEqual({packs:[{id,...entry}]});
  expect((await get(url)).status).toBe(404);
  expect((await get(url.replace(manifest_sha256,pdf_sha256),undefined,opts)).status).toBe(404);
  const download = await get(url,undefined,opts);
  expect(download.headers.get("content-type")).toBe("application/pdf");
  expect(new Uint8Array(await download.arrayBuffer())).toEqual(fixture);
  await bucket.put(key,"mismatched object");
  expect((await get(url,undefined,opts)).status).toBe(404);
});

it("refuses a file without consent, the age line, a valid code or a known type", async () => {
  expect((await send(undefined, { "x-contrib-consent-version": "old" })).status).toBe(409);
  expect((await send(undefined, { "x-contrib-adult": "no" })).status).toBe(409);
  expect((await send(undefined, { "x-contrib-code": "ABCDEILOU1" })).status).toBe(400);
  expect((await send(undefined, { "x-contrib-package": "P-11-01" })).status).toBe(400);
  expect((await send(new TextEncoder().encode("MZ executable, not a picture"))).status).toBe(415);
  expect((await send(undefined, {}, { CONTRIB_LIMITER: { limit: async () => ({ success: false }) } })).status).toBe(429);
  expect((await send(pdf("1 0 obj << /OpenAction 2 0 R /JavaScript (app.alert(1)) >> endobj"))).status).toBe(415);
  const cross = await handle(new Request(origin + "/api/contribute/upload", { method: "POST", body: photoFixture("jpg"),
    headers: { origin: "https://evil.example", "content-type": "application/octet-stream" } }), config, exec);
  expect(cross.status).toBe(403);
  expect((await bucket.list({ prefix: "contrib/" })).objects).toHaveLength(0);
});

it("takes a plain PDF as sent, once per visitor, and keeps the visitor's and the day's limits", async () => {
  expect(plainPdf(pdf())).toBe(true);
  expect(plainPdf(pdf("1 0 obj << /Type /Catalog /OpenAction [3 0 R /Fit] >> endobj"))).toBe(true);
  expect(plainPdf(pdf("1 0 obj << /Names << /EmbeddedFiles 2 0 R >> >> endobj"))).toBe(false);
  // a name that falls across the edge between two megabytes is still found
  const across = pdf("x".repeat(1024 * 1024 - 20) + " /JavaScript (x)");
  expect(plainPdf(across)).toBe(false);
  expect(plainPdf(pdf("y".repeat(3 * 1024 * 1024)))).toBe(true);
  // image data may hold any three bytes, so "/JS" alone says nothing; a script action names itself as well
  expect(plainPdf(pdf("4 0 obj << /Length 9 >> stream\n\u0001/JS\u0007(x\u0002\nendstream endobj"))).toBe(true);
  expect(plainPdf(pdf("5 0 obj << /S /JavaScript /JS (app.alert\\(1\\)) >> endobj"))).toBe(false);
  expect(plainPdf(pdf("5 0 obj << /S /Rendition /OP 0 /JS (x) >> endobj"))).toBe(false);
  for (const xfa of ["/XFA 7 0 R", "/XFA[(a) 7 0 R]"]) expect(plainPdf(pdf(`6 0 obj << /AcroForm << ${xfa} >> >> endobj`))).toBe(false);
  expect(plainPdf(pdf("\u0001/XFA\u0007"))).toBe(true);
  // a name written with escapes is the same name, also across the edge between two megabytes
  expect(plainPdf(pdf("5 0 obj << /S /J#61vaScript /JS (x) >> endobj"))).toBe(false);
  const escaped = [..."EmbeddedFiles"].map(c => "#" + c.charCodeAt(0).toString(16)).join("");
  expect(plainPdf(pdf("x".repeat(1024 * 1024 - 30) + " /" + escaped + " 2 0 R"))).toBe(false);
  expect(plainPdf(pdf("5 0 obj << /Title (page #4 of #12) >> endobj"))).toBe(true);
  expect((await send(pdf(), { "x-contrib-filename": "scan.pdf" })).status).toBe(201);
  const again = await send(pdf(), { "x-contrib-filename": "scan-again.pdf" });
  expect([again.status, (await again.json<{ duplicate: boolean }>()).duplicate]).toEqual([200, true]);
  expect((await send(photoFixture("jpg"))).status).toBe(201);
  expect((await send(photoFixture("png"))).status).toBe(201);
  expect((await send(photoFixture("heic"))).status).toBe(429);           // three files a code a day
  expect((await send(photoFixture("heic"), { "x-contrib-code": other })).status).toBe(201);
  expect((await send(photoFixture("jpg"), { "x-contrib-code": "QRSTV23456" })).status).toBe(429); // four files a day in all
  vi.setSystemTime(new Date("2026-12-07T08:30:00+02:00"));
  expect((await send(photoFixture("jpg"), { "x-contrib-code": "QRSTV23456" })).status).toBe(201);
});

it("refuses a PDF over 30 MiB before reading it, and takes a large plain one", async () => {
  const big = new Uint8Array(45 * 1024 * 1024);
  big.set(new TextEncoder().encode("%PDF-1.7\n"));
  big.set(new TextEncoder().encode("\n%%EOF\n"), big.length - 7);
  const refused = await send(big, { "content-length": String(big.length), "x-contrib-filename": "big.pdf" });
  expect(refused.status).toBe(413);
  const large = new Uint8Array(29 * 1024 * 1024).fill(0x20);
  large.set(new TextEncoder().encode("%PDF-1.7\n"));
  large.set(new TextEncoder().encode("\n%%EOF\n"), large.length - 7);
  expect((await send(large, { "x-contrib-filename": "large.pdf" })).status).toBe(201);
});

it("exports a day's files to its own operator bearer only", async () => {
  expect((await send()).status).toBe(201);
  expect((await send(pdf(), { "x-contrib-filename": "scan.pdf", "x-contrib-package": "P-05-10" })).status).toBe(201);
  expect((await get("/api/contribute/operator/export?day=2026-12-06")).status).toBe(404);
  expect((await get("/api/contribute/operator/export?day=2026-12-06", "heocr_ph2_v1_" + "b".repeat(43))).status).toBe(404);
  const out = await (await get("/api/contribute/operator/export?day=2026-12-06", token)).json<{ schema: string; count: number;
    files: { download: string; mime: string; metadata_stripped: boolean; package: string; code: string }[] }>();
  expect([out.schema, out.count]).toEqual(["heocr.contribute_intake.v1", 2]);
  const scan = out.files.find(f => f.mime === "application/pdf")!;
  expect([scan.metadata_stripped, scan.package, scan.code]).toEqual([false, "P-05-10", code]);
  const file = await get(scan.download, token);
  expect(file.status).toBe(200);
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(pdf());
  expect((await get("/api/contribute/operator/file?key=contrib/contrib-fixture/../x", token)).status).toBe(404);
  for (const path of ["/api/ph2/operator/export", "/api/me", "/contribute"]) expect((await get(path, token)).status).toBe(404);
});

it("keeps a device's make and model without a bracketed suffix", () => {
  expect(plainName("Pixel 8 Pro (SN 123456)")).toBe("Pixel 8 Pro");
  expect(plainName("iPhone 15 [build 22A]")).toBe("iPhone 15");
  expect(plainName(null)).toBe("");
});

it("stores handwriting uploads in training under the general consent, even without a sealed binding", async () => {
  const old = { ...hw, "x-contrib-consent-version": legacyHandwriting.consent.version };
  expect((await send(photoFixture("jpg"), old)).status).toBe(409);
  expect((await send(photoFixture("jpg"), hw, { SEALED_HANDWRITING_MEDIA: undefined })).status).toBe(201);
  expect((await send(pdf(), { ...hw, "x-contrib-filename": "scan.pdf", "x-contrib-consent-language": "en" })).status).toBe(201);
  expect((await send(photoFixture("heic"), { "x-contrib-package": "" })).status).toBe(400);
  const result = await (await get("/api/contribute/operator/export?day=2026-12-06", token)).json<{
    bucket: string; count: number; files: { package: string; consent_version: string; consent_language: "he" | "en"; consent_sha256: string }[];
  }>();
  expect([result.bucket, result.count]).toEqual(["train", 2]);
  expect(result.files.map(file => file.consent_language).sort()).toEqual(["en", "he"]);
  for (const file of result.files) expect(file).toMatchObject({ writer: "unknown" });
  for (const file of result.files) {
    expect([file.package, file.consent_version, file.consent_sha256]).toEqual(["W-05-10", settings.consent.version,
      await hash(settings.consent.text[file.consent_language])]);
  }
  expect(result).not.toHaveProperty("handwriting_consent_policy");
  expect((await sealed.list({ prefix: "contrib/" })).objects).toHaveLength(0);
});

it("moves one misfiled object from training to the sealed bucket for the operator only, checked, once", async () => {
  expect((await send()).status).toBe(201);
  const [item] = (await bucket.list({ prefix: "contrib/", include: ["customMetadata"] })).objects;
  const key = item!.key;
  const post = (k: string, bearer?: string, overrides: Partial<Env> = {}) => handle(new Request(origin + "/api/contribute/operator/move?key=" +
    encodeURIComponent(k), { method: "POST", headers: bearer ? { authorization: "Bearer " + bearer } : {} }), { ...config, ...overrides }, exec);
  expect((await post(key)).status).toBe(404);
  expect((await post(key, "heocr_ph2_v1_" + "b".repeat(43))).status).toBe(404);
  expect((await get("/api/contribute/operator/move?key=" + encodeURIComponent(key), token)).status).toBe(404);
  expect((await post("contrib/contrib-fixture/../x", token)).status).toBe(400);
  expect((await post(key, token, { SEALED_HANDWRITING_MEDIA: undefined })).status).toBe(503);
  const moved = await post(key, token);
  expect([moved.status, (await moved.json<{ moved: number }>()).moved]).toEqual([200, 1]);
  expect(await bucket.head(key)).toBeNull();
  const copy = await sealed.get(key);
  expect(copy!.customMetadata!.sanitizedSha256).toBe(item!.customMetadata!.sanitizedSha256);
  expect([copy!.customMetadata!.movedFrom, copy!.customMetadata!.movedReason]).toEqual(["train", "misfiled_handwriting"]);
  expect(await hash(new Uint8Array(await copy!.arrayBuffer()))).toBe(item!.customMetadata!.sanitizedSha256);
  const listed = await (await get("/api/contribute/operator/export?day=2026-12-06&bucket=sealed", token)).json<{ files: Record<string, unknown>[] }>();
  expect([listed.files[0]!.moved_from, listed.files[0]!.moved_reason]).toEqual(["train", "misfiled_handwriting"]);
  expect(listed.files[0]!.writer).toBe("unknown");
  expect(listed.files[0]!.received_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  for (const field of ["original_filename", "make", "model", "removed_tags", "download"]) expect(listed.files[0]).not.toHaveProperty(field);
  expect((await get("/api/contribute/operator/export?day=2026-12-06&bucket=sealed")).status).toBe(404);
  expect((await get("/api/contribute/operator/export?day=2026-12-06&bucket=other", token)).status).toBe(400);
  expect((await get("/api/contribute/operator/export?day=2026-12-06&bucket=sealed", token, { SEALED_HANDWRITING_MEDIA: undefined })).status).toBe(503);
  const atCap = { CONTRIB_CONFIG: JSON.stringify({ ...settings, daily_cap: 1 }) };
  expect((await send(pdf(), { ...hw, "x-contrib-filename": "scan.pdf" }, atCap)).status).toBe(429);
  const again = await post(key, token);
  expect([again.status, (await again.json<{ already: boolean }>()).already]).toEqual([200, true]);
  expect((await post(key.replace(/[0-9a-f]{64}/, "0".repeat(64)), token)).status).toBe(404);
  // nothing in the sealed bucket is ever served
  expect((await get("/api/contribute/operator/file?key=" + encodeURIComponent(key), token)).status).toBe(404);
});

it("shows the same general consent and thank-you for print and handwriting", async () => {
  const previousConfig = { CONTRIB_CONFIG: JSON.stringify({ ...settings, handwriting: legacyHandwriting }) };
  for (const [lang, thanks] of [["he", "תודה! הדפים יעזרו לאמן את HeOCR."], ["en", "Thank you! These pages will help train HeOCR."]] as const) {
    const response = await get("/contribute?package=W-05-10&lang=" + lang, undefined, previousConfig);
    expect(response.status).toBe(200);
    const page = await response.text();
    const print = await (await get("/contribute?package=P-05-10&lang=" + lang)).text();
    expect(page).toBe(print.replaceAll("P-05-10", "W-05-10"));
    expect(page).toContain('data-version="' + settings.consent.version + '"');
    expect(page).toContain(settings.consent.text[lang]);
    expect(page).toContain(thanks);
  }
});
