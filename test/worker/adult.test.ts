import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { ADULT_API, ADULT_SHEETS } from "../../src/shared/adult";
import { sheetPromptIds } from "../../src/worker/adult-prompts";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";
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
