import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import { ADULT_API, type AdultState } from "../../src/shared/adult";
import { NOTEBOOK_API, type NotebookChoices, type NotebookPage } from "../../src/shared/notebook";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";
import { codeFor, linesKey } from "../../src/shared/public-handwriting";
import { assignPack, PACK_HOLD_MS } from "../../src/worker/adult-packs";
import { contributorRoot, hash, quarantinePrefix } from "../../src/worker/contributor/config";
import { openTrainWriterId } from "../../src/worker/contributor/open-intake";
import type { Env } from "../../src/worker/env";
import { handle } from "../../src/worker/index";
import { photoFixture } from "../fixtures/ph1/photos";
import { Client } from "./helpers";

const exec = { waitUntil() {} } as unknown as ExecutionContext;
const origin = "http://localhost";
const dev = env.CONTRIBUTOR_DEV_MEDIA!, train = env.TRAIN_CAPTURE_MEDIA!;
const agree = { version: OPEN_CONSENT_VERSION, language: "en", copySha256: openConsentHash("en"), accept: true };
const migration = env.TEST_MIGRATIONS.find(m => m.name.startsWith("0071_"))!;
const line = (n: number, i: number) => `חתול דמיוני ${n} צייר ענן ${i + 1}`;
const linesOf = (n: number) => Array.from({ length: 10 }, (_, i) => line(n, i));

function call(client: Client, path: string, body?: object | Uint8Array<ArrayBuffer>, headers = {}, settings: Partial<Env> = {}) {
  const photo = body instanceof Uint8Array;
  return handle(new Request(origin + path, { method: body ? "POST" : "GET", body: photo ? body : body ? JSON.stringify(body) : undefined,
    headers: { cookie: client.cookie, origin, "content-type": photo ? "image/jpeg" : "application/json", ...headers },
  }), { ...env, OPEN_CONTRIBUTION_ENABLED: "1", RATERS_HW_ONLY: "1", ...settings }, exec);
}
async function person(name: string) {
  const client = new Client(), actor = await client.signIn(name);
  expect((await call(client, "/api/me/open-consent", agree)).status).toBe(200);
  return { client, actor, writerId: await openTrainWriterId(actor) };
}
const open = async (client: Client, settings: Partial<Env> = {}) => (await call(client, ADULT_API, undefined, {}, settings)).json() as Promise<AdultState>;
const place = (writerId: string) => env.DB.prepare("SELECT place FROM adult_pack_writers WHERE writer_id=?").bind(writerId).first<number>("place");
const send = (client: Client, kind: string, ref = "", salt = 0) => {
  const photo = photoFixture("jpg").slice();
  photo[photo.length - 3]! ^= salt;
  return call(client, ADULT_API + "/photo", photo, { "x-adult-kind": kind, "x-adult-ref": ref, "x-adult-privacy": "confirmed" });
};
const others = async (n: number, now: number) => {
  for (let i = 0; i < n; i++) await assignPack(env, { writerId: `cw-other-${now}-${i}`, actor: `rv_other_${now}_${i}` }, now);
};
const expire = (writerId: string) => env.DB.prepare("UPDATE adult_pack_writers SET assigned_at=assigned_at-?2 WHERE writer_id=?1").bind(writerId, PACK_HOLD_MS + 1).run();

// Codes 1-24 are the DEV codes the migration may take; the rest must stay out of the packs.
beforeEach(async () => {
  if (await env.DB.prepare("SELECT 1 FROM adult_pack_sheets").first()) return;
  const insert = env.DB.prepare(`INSERT INTO public_hw_codes(n,split,pdf_sha,lines_sha,issue_order,issued_at,pulled_at,sheets) VALUES (?1,?2,'p',?3,?1,?4,?5,?6)`);
  const code = async (n: number, split: string, issued: number | null = null, pulled: number | null = null, sheets = 1) => {
    const body = JSON.stringify(linesOf(n));
    await env.PUBLIC_HW_STAGING!.put(linesKey(codeFor(n)), body);
    return insert.bind(n, split, await hash(body), issued, pulled, sheets);
  };
  await env.DB.batch(await Promise.all([code(1, "train"), code(2, "dev", 5), code(3, "dev", null, 5), code(4, "dev", null, null, 2),
    ...Array.from({ length: 25 }, (_, i) => code(i + 10, "dev"))]));
  // Run the real migration's own selection against these codes.
  for (const sql of migration.queries.filter(q => /INSERT INTO adult_pack_sheets|UPDATE public_hw_codes/.test(q))) await env.DB.prepare(sql).run();
});

it("takes 24 unissued one-sheet DEV codes and no others, and keeps them from being issued elsewhere", async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const rows = (await env.DB.prepare("SELECT place,sheet,n FROM adult_pack_sheets ORDER BY place,sheet").all<{ place: number; sheet: number; n: number }>()).results;
  expect(rows.map(r => r.n)).toEqual(Array.from({ length: 24 }, (_, i) => i + 10));
  expect(rows.slice(0, 4).map(r => [r.place, r.sheet])).toEqual([[1, 1], [1, 2], [1, 3], [2, 1]]);
  const free = (await env.DB.prepare("SELECT n FROM public_hw_codes WHERE issued_at IS NULL AND pulled_at IS NULL ORDER BY n").all<{ n: number }>()).results;
  expect(free.map(r => r.n)).toEqual([1, 4, 34]);
});

it("gives a pack after sign-in and consent, keeps it, and says nothing about how it is used", async () => {
  const client = new Client(), writerId = await openTrainWriterId(await client.signIn("pack-one"));
  expect((await call(client, ADULT_API)).status).toBe(403);
  expect(await place(writerId)).toBeNull();                                          // nothing before consent
  await call(client, "/api/me/open-consent", agree);
  const response = await call(client, ADULT_API), text = await response.clone().text();
  const { pack } = await response.json<AdultState>();
  expect(pack).toEqual([10, 11, 12].map(n => ({ lines: linesOf(n), sent: false })));
  expect(text).not.toMatch(/\b(dev|train|split|place)\b|HW\d{4}/i);
  expect((await open(client)).pack).toEqual(pack);
  expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM adult_pack_writers").first("n"))).toBe(1);
});

it("records everything a pack writer sends as DEV: a pack sheet, a free page and a notebook page", async () => {
  const { client, writerId } = await person("pack-routes");
  await open(client);
  for (const [i, [kind, ref]] of ([["pack", "2"], ["free", ""], ["sheet", "3"]] as const).entries()) expect((await send(client, kind, ref, i)).status).toBe(201);
  for (const ref of ["0", "4", "x", ""]) expect((await send(client, "pack", ref)).status).toBe(400);
  expect((await open(client)).pack!.map(s => s.sent)).toEqual([false, true, false]);
  expect(await env.DB.prepare("SELECT sheet,prompt_ids FROM adult_uploads WHERE writer_id=? AND kind='pack'").bind(writerId).first())
    .toEqual({ sheet: 2, prompt_ids: JSON.stringify(Array.from({ length: 10 }, (_, i) => `HW0011-${String(i + 1).padStart(2, "0")}`)) });

  const lines = Array.from({ length: 32 }, (_, i) => `שורה מומצאת ${i + 1}`);
  const pages = [{ page_id: "story0", genre: "story", title: "טקסט דמיוני", author: "מחבר דמיוני", source: { edition: "invented", rights: "public-domain" }, lines }];
  const put = async (dir: string, value: unknown) => {
    const body = JSON.stringify(value), sha = await hash(body);
    await train.put(`${contributorRoot}notebook/${dir}/${sha}.json`, body);
    return sha;
  };
  const block = await put("blocks", pages), catalog = await hash(JSON.stringify(pages));
  const index = await put("indexes", { schema: "heocr.notebook_index.v2", manifest_sha256: catalog, split: "TRAIN", public: true,
    genres: [{ id: "story", title: { he: "story", en: "story" } }], blocks: [{ genre: "story", sha256: block, ids: ["story0"] }] });
  const admission = await put("admissions", { schema: "heocr.notebook_admission.v2", manifest_sha256: catalog, kept: 1, keep_ids_sha256: "a".repeat(64),
    units_sha256: "b".repeat(64), receipt_sha256: "c".repeat(64), source_commit: "d".repeat(40), roster_sha256: await hash("story0\n"),
    index_sha256: index, origin: "train_pd", scope: "writer_prompt_catalog_only" });
  const settings = { NOTEBOOK_CATALOG_SHA256: catalog, NOTEBOOK_ADMISSION_SHA256: admission };
  // The notebook page points to the sheets until all three are sent, and never for someone without a pack.
  const first = async (who: Client) => (await (await call(who, NOTEBOOK_API, undefined, {}, settings)).json<NotebookChoices>()).sheetsFirst;
  expect(await first(client)).toBe(true);
  const issued = await call(client, `${NOTEBOOK_API}/pages`, { genre: "story", mode: "notebook", count: 1, catalogSha256: catalog }, {}, settings);
  expect(issued.status).toBe(200);
  const [page] = await issued.json<NotebookPage[]>();
  expect((await call(client, `${NOTEBOOK_API}/pages/${page!.code}`, undefined, {}, settings)).status).toBe(200);
  expect((await call(client, `${NOTEBOOK_API}/pages/${page!.code}/photo`, photoFixture("jpg"), { "x-notebook-privacy": "confirmed" }, settings)).status).toBe(201);
  const manifest = await env.DB.prepare("SELECT manifest_json FROM notebook_pages WHERE code=?").bind(page!.code).first<string>("manifest_json");
  expect(JSON.parse(manifest!)).toMatchObject({ split: "DEV" });

  const prefix = quarantinePrefix(writerId);
  expect((await train.list({ prefix })).objects).toHaveLength(0);
  const stored = (await dev.list({ prefix, include: ["customMetadata"] })).objects;
  expect(stored).toHaveLength(4);
  expect(stored.filter(o => o.key.includes("/adult/")).map(o => o.customMetadata!.split)).toEqual(["DEV", "DEV", "DEV"]);
  expect(await env.DB.prepare("SELECT split FROM contributor_enrolments WHERE writer_id=?").bind(writerId).first("split")).toBe("dev");
  for (const ref of ["1", "3"]) expect((await send(client, "pack", ref, Number(ref) + 10)).status).toBe(201);
  expect(await first(client)).toBe(false);
  await others(7, Date.now());
  expect(await first((await person("pack-none")).client)).toBe(false);
});

it("shows everyone after the eighth place the usual page, and their photos stay TRAIN", async () => {
  await others(8, Date.now());
  expect((await env.DB.prepare("SELECT COUNT(DISTINCT place) AS n FROM adult_pack_writers").first("n"))).toBe(8);
  const { client, writerId } = await person("pack-ninth");
  const state = await open(client);
  expect(state.pack).toBeUndefined();
  expect(state.prompts.length).toBeGreaterThan(0);
  expect((await send(client, "pack", "1")).status).toBe(400);
  expect((await send(client, "free")).status).toBe(201);
  expect((await train.list({ prefix: quarantinePrefix(writerId) })).objects).toHaveLength(1);
  // A place that opens later is not for someone who already sent photos as TRAIN.
  await expire(`cw-other-${(await env.DB.prepare("SELECT MIN(assigned_at) AS t FROM adult_pack_writers").first("t"))}-0`);
  expect((await open(client)).pack).toBeUndefined();
});

it("passes a place on after 14 days without a photo, while the first writer keeps the pack and stays DEV", async () => {
  const late = await person("pack-late"), active = await person("pack-active");
  await open(late.client); await open(active.client);
  expect((await send(active.client, "free")).status).toBe(201);
  await others(6, Date.now());
  await expire(late.writerId); await expire(active.writerId);
  const next = await person("pack-next"), after = await person("pack-after");
  expect((await open(next.client)).pack).toEqual((await open(late.client)).pack);       // the same sentences may go to two people
  expect(await place(next.writerId)).toBe(await place(late.writerId));
  expect((await open(after.client)).pack).toBeUndefined();                              // the one who sent a photo kept theirs
  expect((await send(late.client, "pack", "1")).status).toBe(201);
  expect((await dev.list({ prefix: quarantinePrefix(late.writerId) })).objects).toHaveLength(1);
  expect((await train.list({ prefix: quarantinePrefix(late.writerId) })).objects).toHaveLength(0);
});

it("gives an admin no pack, and shows the usual page when a sheet's lines fail their checksum", async () => {
  const admin = await person("pack-admin");
  expect((await open(admin.client, { ADMIN_REVIEWER_IDS: admin.actor })).pack).toBeUndefined();
  expect(await place(admin.writerId)).toBeNull();
  const { client } = await person("pack-damaged");
  const key = linesKey(codeFor(11)), error = vi.spyOn(console, "error").mockImplementation(() => {});
  await env.PUBLIC_HW_STAGING!.put(key, JSON.stringify(linesOf(99)));
  expect((await open(client)).pack).toBeUndefined();
  expect(error).toHaveBeenCalledOnce();
  await env.PUBLIC_HW_STAGING!.put(key, JSON.stringify(linesOf(11)));
  expect((await open(client)).pack).toHaveLength(3);
});
