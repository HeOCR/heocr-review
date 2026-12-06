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
  adult: { he: "שורת גיל מומצאת", en: "Invented age line" },
  handwriting: { consent: { version: "contrib-fixture-hw-1", text: { he: "הסכמת כתב יד מומצאת", en: "Invented handwriting consent" } },
    thanks: { he: "תודה מומצאת לכתב יד", en: "Invented handwriting thanks" } } };
const hw = { "x-contrib-package": "W-05-10", "x-contrib-consent-version": settings.handwriting.consent.version };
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
  expect([m.package, m.originalFilename, m.mime, m.consentLanguage, m.adult]).toEqual(["P-10-03", "IMG_0001.jpg", "image/jpeg", "he", "confirmed"]);
  expect(m.consentSha256).toBe(await hash(settings.consent.text.he));
  expect(m.adultSha256).toBe(await hash(settings.adult.he));
  expect(JSON.parse(m.removedTags!).length).toBeGreaterThan(0);
  expect(m.originalSha256).not.toBe(m.sanitizedSha256);
  for (const ext of ["png", "heic"] as const) expect((await send(photoFixture(ext), { "x-contrib-filename": "x." + ext })).status).toBe(201);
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

it("stores every handwriting package in the sealed bucket, never for training, and refuses it without that bucket", async () => {
  // the general consent does not cover a handwriting package
  expect((await send(photoFixture("jpg"), { "x-contrib-package": "W-05-10" })).status).toBe(409);
  const response = await send(photoFixture("jpg"), hw);
  expect(response.status).toBe(201);
  expect((await bucket.list({ prefix: "contrib/" })).objects).toHaveLength(0);
  const kept = await sealed.list({ prefix: "contrib/contrib-fixture/2026-12-06/" + code + "/", include: ["customMetadata"] });
  expect(kept.objects).toHaveLength(1);
  const m = kept.objects[0]!.customMetadata!;
  expect([m.package, m.consentVersion]).toEqual(["W-05-10", settings.handwriting.consent.version]);
  expect(m.consentSha256).toBe(await hash(settings.handwriting.consent.text.he));
  expect((await send(pdf(), { ...hw, "x-contrib-filename": "scan.pdf" }, { SEALED_HANDWRITING_MEDIA: undefined })).status).toBe(503);
  const noHandwriting = JSON.stringify({ ...settings, handwriting: undefined });
  expect((await send(pdf(), { ...hw, "x-contrib-filename": "scan.pdf" }, { CONTRIB_CONFIG: noHandwriting })).status).toBe(503);
  expect((await bucket.list({ prefix: "contrib/" })).objects).toHaveLength(0);
  // a print package still goes to training (an empty package name is refused, as before)
  expect((await send(photoFixture("png"), { "x-contrib-package": "P-05-10" })).status).toBe(201);
  expect((await send(photoFixture("heic"), { "x-contrib-package": "" })).status).toBe(400);
  expect((await bucket.list({ prefix: "contrib/" })).objects).toHaveLength(1);
  // the operator's export reads the training bucket by default, and the sealed one by metadata only
  const out = await (await get("/api/contribute/operator/export?day=2026-12-06", token)).json<{ count: number }>();
  expect(out.count).toBe(1);
  const list = await (await get("/api/contribute/operator/export?day=2026-12-06&bucket=sealed", token)).json<{ bucket: string; count: number;
    files: Record<string, unknown>[]; handwriting_consent_policy: { version: string; sha256: { he: string } } }>();
  expect([list.bucket, list.count]).toEqual(["sealed", 1]);
  const row = list.files[0]!;
  expect([row.package, row.code, row.consent_version, row.consent_sha256]).toEqual(["W-05-10", code, settings.handwriting.consent.version,
    await hash(settings.handwriting.consent.text.he)]);
  expect(row.received_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  for (const hidden of ["original_filename", "make", "model", "removed_tags", "download"]) expect(row).not.toHaveProperty(hidden);
  expect(list.handwriting_consent_policy.version).toBe(settings.handwriting.consent.version);
  expect((await get("/api/contribute/operator/export?day=2026-12-06&bucket=sealed")).status).toBe(404);
  expect((await get("/api/contribute/operator/export?day=2026-12-06&bucket=other", token)).status).toBe(400);
  expect((await get("/api/contribute/operator/export?day=2026-12-06&bucket=sealed", token, { SEALED_HANDWRITING_MEDIA: undefined })).status).toBe(503);
  expect((await get("/api/contribute/operator/file?key=" + encodeURIComponent(kept.objects[0]!.key), token)).status).toBe(404);
  // the visitor's and the day's limits count both buckets
  expect((await send(photoFixture("heic"), hw)).status).toBe(201);
  expect((await send(pdf(), { "x-contrib-package": "P-05-10", "x-contrib-filename": "scan.pdf" })).status).toBe(429);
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
  const again = await post(key, token);
  expect([again.status, (await again.json<{ already: boolean }>()).already]).toEqual([200, true]);
  expect((await post(key.replace(/[0-9a-f]{64}/, "0".repeat(64)), token)).status).toBe(404);
  // nothing in the sealed bucket is ever served
  expect((await get("/api/contribute/operator/file?key=" + encodeURIComponent(key), token)).status).toBe(404);
});

it("shows a handwriting package its own consent and thank-you, and closes that page without them", async () => {
  const page = await (await get("/contribute?package=W-05-10")).text();
  expect(page).toContain(`data-version="${settings.handwriting.consent.version}"`);
  expect(page).toContain(settings.handwriting.consent.text.he);
  expect(page).toContain(settings.handwriting.consent.text.en);
  expect(page).toContain(settings.handwriting.thanks.he);
  expect(page).not.toContain(settings.consent.text.he);
  expect(page).toContain(settings.adult.he);
  const print = await (await get("/contribute?package=P-05-10")).text();
  expect(print).toContain(`data-version="${settings.consent.version}"`);
  expect(print).not.toContain(settings.handwriting.consent.text.he);
  expect((await get("/contribute?package=W-05-10", undefined, { CONTRIB_CONFIG: JSON.stringify({ ...settings, handwriting: undefined }) })).status).toBe(404);
  for (const broken of [{ ...settings.handwriting, thanks: { he: "", en: "x" } },
    { ...settings.handwriting, consent: { ...settings.handwriting.consent, version: settings.consent.version } }, {}])
    expect(contributeEvent(JSON.stringify({ ...settings, handwriting: broken }))).toBeNull();
});
