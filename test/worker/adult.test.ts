import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { ADULT_API, ADULT_DAY_MAX, ADULT_SHEETS } from "../../src/shared/adult";
import { sheetPromptIds } from "../../src/worker/adult-prompts";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";
import { CONTRIBUTOR_API } from "../../src/shared/contributor";
import { openTrainWriterId } from "../../src/worker/contributor/open-intake";
import { quarantinePrefix } from "../../src/worker/contributor/config";
import type { Env } from "../../src/worker/env";
import { handle } from "../../src/worker/index";
import { photoFixture } from "../fixtures/ph1/photos";
import { Client } from "./helpers";

const exec = { waitUntil() {} } as unknown as ExecutionContext;
const origin = "http://localhost";
const flags = { OPEN_CONTRIBUTION_ENABLED: "1", RATERS_HW_ONLY: "1" };
const agree = { version: OPEN_CONSENT_VERSION, language: "en", copySha256: openConsentHash("en"), accept: true };

function call(settings: Partial<Env>, client: Client | null, path: string, body?: object | Uint8Array<ArrayBuffer>, headers = {}) {
  const photo = body instanceof Uint8Array;
  return handle(new Request(origin + path, { method: body ? "POST" : "GET", body: photo ? body : body ? JSON.stringify(body) : undefined,
    headers: { ...(client ? { cookie: client.cookie } : {}), origin, "content-type": photo ? "image/jpeg" : "application/json", ...headers },
  }), { ...env, ...flags, ...settings }, exec);
}
const sheet = (n: string, extra = {}) => ({ "x-adult-kind": "sheet", "x-adult-ref": n, "x-adult-privacy": "confirmed", ...extra });

it("takes an adult photo with the adult flag, a hashed writer key, prompt ids and the free-page flag, and counts writers, not photos", async () => {
  const alice = new Client(), bob = new Client();
  const actor = await alice.signIn("adult-fixture-one");
  await bob.signIn("adult-fixture-two");
  const photo = photoFixture("jpg");
  expect((await call({ OPEN_CONTRIBUTION_ENABLED: "0" }, null, ADULT_API + "/count")).status).toBe(404);   // closed unless open contribution is on
  const count = await call({}, null, ADULT_API + "/count");
  expect(count.status).toBe(200);
  expect(await count.json()).toEqual({ goal: 40, writers: 0 });
  expect((await call({}, alice, ADULT_API)).status).toBe(403);                      // consent first
  expect((await call({}, alice, ADULT_API + "/photo", photo, sheet("3"))).status).toBe(403);
  for (const client of [alice, bob]) expect((await call({}, client, "/api/me/open-consent", agree)).status).toBe(200);

  const state = await (await call({}, alice, ADULT_API)).json() as { sheets: number; prompts: { id: string; text: string }[] };
  expect(state.sheets).toBe(ADULT_SHEETS);
  expect(state.prompts.length).toBe(290);                                              // the CC BY prompts stay on the printed sheets

  expect((await call({}, alice, ADULT_API + "/photo", photo, sheet("3", { "x-adult-privacy": "no" }))).status).toBe(400);
  expect((await call({}, alice, ADULT_API + "/photo", photo, sheet("99"))).status).toBe(400);
  expect((await call({}, alice, ADULT_API + "/photo", photo, { "x-adult-kind": "prompt", "x-adult-ref": "x", "x-adult-privacy": "confirmed" })).status).toBe(400);
  const first = await call({}, alice, ADULT_API + "/photo", photo, sheet("3"));
  expect(first.status).toBe(201);
  expect(await first.json()).toEqual({ received: true, duplicate: false });
  expect((await call({}, alice, ADULT_API + "/photo", photo, sheet("3"))).status).toBe(200);   // the same photo twice is stored once

  const writer = await openTrainWriterId(actor);
  const objects = await env.TRAIN_CAPTURE_MEDIA!.list({ prefix: quarantinePrefix(writer) + "adult/", include: ["customMetadata"] });
  expect(objects.objects).toHaveLength(1);
  expect(objects.objects[0]!.customMetadata).toMatchObject({ adult: "confirmed", writer, kind: "sheet", sheet: "3", free: "no",
    promptIds: sheetPromptIds(3).join(","), sheetVersion: "adult_drive_v1.2" });
  expect(writer).toMatch(/^cw-[0-9a-f]{32}$/);
  expect(writer).not.toContain(actor);

  const carol = new Client();
  await carol.signIn("adult-fixture-three");
  expect((await call({}, carol, "/api/me/open-consent", agree)).status).toBe(200);
  expect((await call({}, carol, ADULT_API + "/photo", photo, { "x-adult-kind": "prompt", "x-adult-ref": "ad1-005", "x-adult-privacy": "confirmed" })).status).toBe(201);
  expect((await call({}, bob, ADULT_API + "/photo", photo, { "x-adult-kind": "free", "x-adult-privacy": "confirmed" })).status).toBe(201);
  const rows = (await env.DB.prepare("SELECT writer_id, kind, free, prompt_ids FROM adult_uploads ORDER BY received_at").all()).results;
  expect(rows.map(r => r.kind).sort()).toEqual(["free", "prompt", "sheet"]);
  expect(rows.find(r => r.kind === "free")!.free).toBe(1);
  expect(JSON.parse(rows.find(r => r.kind === "prompt")!.prompt_ids as string)).toEqual(["ad1-005"]);
  expect((await (await call({}, null, ADULT_API + "/count")).json() as { writers: number }).writers).toBe(3);

  // An admin may take part too; the upload is tagged admin=1 in R2 and D1 so data decides whether it goes in.
  const admin = new Client();
  const adminId = await admin.signIn("adult-fixture-admin");
  const adminEnv = { ADMIN_REVIEWER_IDS: adminId };
  expect((await call(adminEnv, admin, "/api/me/open-consent", agree)).status).toBe(200);
  expect((await call(adminEnv, admin, ADULT_API)).status).toBe(200);
  expect((await call(adminEnv, admin, ADULT_API + "/photo", photo, sheet("4"))).status).toBe(201);
  const tagged = (await env.DB.prepare("SELECT admin FROM adult_uploads WHERE writer_id = ?1").bind(await openTrainWriterId(adminId)).all()).results;
  expect(tagged.map(r => r.admin)).toEqual([1]);
  const meta = await env.TRAIN_CAPTURE_MEDIA!.list({ prefix: quarantinePrefix(await openTrainWriterId(adminId)) + "adult/", include: ["customMetadata"] });
  expect(meta.objects[0]!.customMetadata).toMatchObject({ admin: "1" });
  expect(objects.objects[0]!.customMetadata).toMatchObject({ admin: "0" });

  // Optional details: stored when given, null when not, refused when invalid.
  const details = { "x-adult-ink": "blue", "x-adult-notebook": "yes", "x-adult-two-sided": "no" };
  const photo2 = photoFixture("jpg").slice(); photo2[photo2.length - 3]! ^= 1;
  expect((await call({}, alice, ADULT_API + "/photo", photo2, sheet("5", { "x-adult-ink": "red" }))).status).toBe(400);
  expect((await call({}, alice, ADULT_API + "/photo", photo2, sheet("5", details))).status).toBe(201);
  const row = await env.DB.prepare("SELECT ink, notebook, two_sided FROM adult_uploads WHERE writer_id = ?1 AND sheet = 5").bind(writer).first();
  expect(row).toEqual({ ink: "blue", notebook: 1, two_sided: 0 });
  const plain = await env.DB.prepare("SELECT ink, notebook, two_sided FROM adult_uploads WHERE writer_id = ?1 AND sheet = 3").bind(writer).first();
  expect(plain).toEqual({ ink: null, notebook: null, two_sided: null });
});

it("refuses a withdrawn writer's photo, also one stored while they withdraw, and a purge removes the rows and the photos", async () => {
  const client = new Client(), operator = new Client();
  const writer = await openTrainWriterId(await client.signIn("adult-fixture-withdrawn"));
  const operatorId = await operator.signIn("adult-fixture-operator");
  expect((await call({}, client, "/api/me/open-consent", agree)).status).toBe(200);
  const bucket = env.TRAIN_CAPTURE_MEDIA!, prefix = quarantinePrefix(writer);
  const kept = async () => ({ photos: (await bucket.list({ prefix })).objects.length,
    rows: await env.DB.prepare("SELECT COUNT(*) AS n FROM adult_uploads WHERE writer_id=?").bind(writer).first("n") });
  const photo = photoFixture("jpg"), other = photo.slice();
  other[other.length - 3]! ^= 1;
  expect((await call({}, client, ADULT_API + "/photo", photo, sheet("3"))).status).toBe(201);
  expect(await kept()).toEqual({ photos: 1, rows: 1 });

  const withdraw = () => env.DB.prepare("UPDATE contributor_enrolments SET withdrawn_at='2026-12-22' WHERE writer_id=?").bind(writer).run();
  const racing = new Proxy(bucket, { get(target, key) {
    if (key !== "put") { const value = Reflect.get(target, key) as unknown; return typeof value === "function" ? value.bind(target) : value; }
    return async (...args: Parameters<R2Bucket["put"]>) => { const stored = await target.put(...args); await withdraw(); return stored; };
  } });
  expect((await call({ TRAIN_CAPTURE_MEDIA: racing }, client, ADULT_API + "/photo", other, sheet("4"))).status).toBe(403);
  expect(await kept()).toEqual({ photos: 1, rows: 1 });
  const refused = await call({}, client, ADULT_API + "/photo", other, sheet("4"));
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ error: "withdrawn" });
  expect(await kept()).toEqual({ photos: 1, rows: 1 });

  const receipt = await env.DB.prepare("SELECT receipt FROM contributor_enrolments WHERE writer_id=?").bind(writer).first<string>("receipt");
  expect((await call({ CONTRIBUTOR_APP_ENABLED: "1", ADMIN_REVIEWER_IDS: operatorId }, operator,
    `${CONTRIBUTOR_API}/operator/withdrawals/${receipt}`, {})).status).toBe(200);
  expect(await kept()).toEqual({ photos: 0, rows: 0 });
  expect((await call({}, client, ADULT_API + "/photo", photo, sheet("3"))).status).toBe(403);
  expect(await kept()).toEqual({ photos: 0, rows: 0 });
});

it("keeps the withdrawal record through a purge, so withdraw, purge, upload stays refused", async () => {
  const client = new Client(), operator = new Client();
  const writer = await openTrainWriterId(await client.signIn("adult-fixture-purged"));
  const operatorId = await operator.signIn("adult-fixture-operator");
  expect((await call({}, client, "/api/me/open-consent", agree)).status).toBe(200);
  const photo = photoFixture("jpg"), other = photo.slice();
  other[other.length - 3]! ^= 1;
  expect((await call({}, client, ADULT_API + "/photo", photo, sheet("3"))).status).toBe(201);
  const record = () => env.DB.prepare("SELECT receipt, withdrawn_at, purged_at FROM contributor_enrolments WHERE writer_id=?").bind(writer)
    .first<{ receipt: string; withdrawn_at: string | null; purged_at: string | null }>();

  await env.DB.prepare("UPDATE contributor_enrolments SET withdrawn_at='2026-12-22T10:00:00.000Z' WHERE writer_id=?").bind(writer).run();
  const { receipt } = (await record())!;
  for (let i = 0; i < 2; i++) {   // a repeated purge changes nothing
    expect((await call({ CONTRIBUTOR_APP_ENABLED: "1", ADMIN_REVIEWER_IDS: operatorId }, operator,
      `${CONTRIBUTOR_API}/operator/withdrawals/${receipt}`, {})).status).toBe(200);
    expect(await record()).toEqual({ receipt, withdrawn_at: "2026-12-22T10:00:00.000Z", purged_at: expect.any(String) as string });
  }

  await call({}, client, "/api/me/open-consent", agree);   // accepting the terms again does not undo a withdrawal
  for (const image of [photo, other]) {
    const refused = await call({}, client, ADULT_API + "/photo", image, sheet("3"));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "withdrawn" });
  }
  expect((await env.TRAIN_CAPTURE_MEDIA!.list({ prefix: quarantinePrefix(writer) })).objects).toHaveLength(0);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM adult_uploads WHERE writer_id=?").bind(writer).first("n")).toBe(0);
});

it("stops one writer's photos at the daily limit, and starts again the next day", async () => {
  const client = new Client();
  const writer = await openTrainWriterId(await client.signIn("adult-fixture-busy"));
  expect((await call({}, client, "/api/me/open-consent", agree)).status).toBe(200);
  const photo = photoFixture("jpg"), other = photo.slice();
  other[other.length - 3]! ^= 1;
  expect((await call({}, client, ADULT_API + "/photo", photo, sheet("3"))).status).toBe(201);
  const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const row = env.DB.prepare(`INSERT INTO adult_uploads(id,writer_id,kind,sheet,prompt_ids,free,sha256,r2_key,received_at)
    VALUES (?1,?2,'free',NULL,'[]',1,?1,?1,?3)`);
  await env.DB.batch(Array.from({ length: ADULT_DAY_MAX - 1 }, (_, i) => row.bind(`busy-${i}`, writer, today)));
  const refused = await call({}, client, ADULT_API + "/photo", other, sheet("4"));
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(await refused.json()).toMatchObject({ error: "daily_limit" });
  expect((await env.TRAIN_CAPTURE_MEDIA!.list({ prefix: quarantinePrefix(writer) })).objects).toHaveLength(1);
  await env.DB.prepare("UPDATE adult_uploads SET received_at=? WHERE writer_id=? AND id LIKE 'busy-%'").bind(today - 1, writer).run();
  expect((await call({}, client, ADULT_API + "/photo", other, sheet("4"))).status).toBe(201);
});
