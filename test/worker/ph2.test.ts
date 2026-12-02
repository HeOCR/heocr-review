import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { photoFixture } from "../fixtures/ph1/photos";
import { hash } from "../../src/worker/contributor/config";
import type { Env } from "../../src/worker/env";
import { handle } from "../../src/worker/index";
import { ph2Event } from "../../src/worker/ph2";

const origin = "https://review.heocr.org";
const eventCode = "invented-ph2-event-code";
const token = "heocr_ph2_v1_" + "b".repeat(43);
const settings = { event: "ph2-complex-layout-fixture", opens_at: "2026-11-29T00:00:00+02:00",
  closes_at: "2026-12-01T00:00:00+02:00", cap: 3,
  consent: { version: "ph2-fixture-1", text: { he: "נוסח בדיקה מומצא", en: "Invented fixture consent" } } };
const prefix = `ph2/quarantine/${settings.event}/photos/`;
const bucket = env.RESTRICTED_REFERENCE_MEDIA!;
const exec = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
let config: Env;

beforeEach(async () => {
  const listed = await bucket.list({ prefix: "ph2/" });
  if (listed.objects.length) await bucket.delete(listed.objects.map(o => o.key));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-29T12:00:00+02:00"));
  config = { ...env, ENVIRONMENT: "production", PH2_CAPTURE_ENABLED: "1", PH2_EVENT_CODE_SHA256: await hash(eventCode),
    PH2_OPERATOR_SHA256: await hash(token), PH2_CONFIG: JSON.stringify(settings) };
});
afterEach(() => vi.useRealTimers());

const get = (path: string, bearer?: string, overrides: Partial<Env> = {}) =>
  handle(new Request(origin + path, { headers: bearer ? { authorization: "Bearer " + bearer } : {} }), { ...config, ...overrides }, exec);
const send = (bytes = photoFixture("jpg"), headers: Record<string, string> = {}) =>
  handle(new Request(origin + "/api/ph2/upload", { method: "POST", body: bytes, headers: { origin,
    "content-type": "application/octet-stream", "x-ph2-event-code": eventCode, "x-ph2-participant": "P02",
    "x-ph2-consent": "confirmed", "x-ph2-consent-version": settings.consent.version, "x-ph2-consent-language": "he",
    "x-ph2-filename": "fixture.jpg", ...headers } }), config, exec);

it("stays closed until every event setting is present and valid", async () => {
  expect((await get("/ph2")).status).toBe(200);
  for (const broken of [undefined, "{}", JSON.stringify({ ...settings, event: "ph1-x" }),
    JSON.stringify({ ...settings, cap: 401 }), JSON.stringify({ ...settings, closes_at: settings.opens_at }),
    JSON.stringify({ ...settings, consent: { version: "v", text: { he: "", en: "x" } } })]) {
    expect(ph2Event(broken)).toBeNull();
    expect((await get("/ph2", undefined, { PH2_CONFIG: broken })).status).toBe(404);
  }
  expect((await get("/ph2", undefined, { PH2_CAPTURE_ENABLED: "0" })).status).toBe(404);
  vi.setSystemTime(new Date("2026-12-01T00:00:00+02:00"));
  expect((await get("/ph2")).status).toBe(403);
});

it("serves PH2's own page and script, and stores uploads under PH2's prefix with the consent digest", async () => {
  const page = await (await get("/ph2")).text();
  expect(page).toContain('src="/ph2/upload.js"');
  expect(page).toContain(settings.consent.text.he);
  const script = await (await get("/ph2/upload.js")).text();
  expect(script).toContain('"/api/ph2/upload"');
  expect(script).not.toContain("ph1");
  expect((await send(undefined, { "x-ph2-consent-version": "old" })).status).toBe(409);
  expect((await send()).status).toBe(201);
  expect((await bucket.list({ prefix })).objects).toHaveLength(1);
  expect((await bucket.list({ prefix: "ph1/" })).objects.every(o => !o.key.includes("ph2"))).toBe(true);
});

it("exports to its own operator bearer only, and never accepts the other event's", async () => {
  expect((await send()).status).toBe(201);
  expect((await get("/api/ph2/operator/export")).status).toBe(404);
  const out = await (await get("/api/ph2/operator/export", token)).json<{ schema: string; count: number; cap: number;
    photos: { download: string }[]; consent_policy: { version: string } }>();
  expect([out.schema, out.count, out.cap, out.consent_policy.version])
    .toEqual(["heocr.ph2_phone_intake.v1", 1, 3, "ph2-fixture-1"]);
  expect((await get(out.photos[0]!.download, token)).status).toBe(200);
  for (const path of ["/api/ph1/operator/export", "/api/me", "/ph1"]) expect((await get(path, token)).status).toBe(404);
  expect((await get("/api/ph2/operator/export", "heocr_ph1_v1_" + "a".repeat(43))).status).toBe(404);
});

it("offers and accepts only the configured participant codes", async () => {
  const limited = JSON.stringify({ ...settings, participants: ["P12", "P13", "P14", "P15", "P16", "P17"] });
  const page = await (await get("/ph2", undefined, { PH2_CONFIG: limited })).text();
  expect(page).toContain("P12");
  expect(page).toContain("P17");
  expect(page).not.toContain("P02");
  expect(page).not.toContain("P18");
  const post = (participant: string) => handle(new Request(origin + "/api/ph2/upload", { method: "POST", body: photoFixture("jpg"),
    headers: { origin, "content-type": "application/octet-stream", "x-ph2-event-code": eventCode, "x-ph2-participant": participant,
      "x-ph2-consent": "confirmed", "x-ph2-consent-version": settings.consent.version, "x-ph2-consent-language": "he",
      "x-ph2-filename": "fixture.jpg" } }), { ...config, PH2_CONFIG: limited }, exec);
  expect((await post("P02")).status).toBe(400);            // a valid code that is not in this event
  expect((await post("P13")).status).toBe(201);
  // two photographers can upload the same picture bytes for the same page: each is its own receipt
  expect((await post("P14")).status).toBe(201);
  expect((await post("P13")).status).toBe(200);             // the same participant's byte-identical retry is a duplicate
  for (const broken of [[], ["P21"], ["P12", "P12"], "P12", [12]]) {
    expect(ph2Event(JSON.stringify({ ...settings, participants: broken }))).toBeNull();
  }
  expect(ph2Event(JSON.stringify(settings))!.participants).toHaveLength(20);
});
