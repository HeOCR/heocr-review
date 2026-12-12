// Reference correction routes. Every page, image and text here is invented.
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { handle } from "../../src/worker/index";
import { Client } from "./helpers";

const exec = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const round = "rc-fixture";
const base = `/api/ref-correct/r/${round}`;
const sha = (n: number) => n.toString(16).padStart(64, "0");
const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const readers = JSON.stringify([{ id: "a", label: "A", version: "1" }, { id: "b", label: "B", version: "1" }]);

async function fixture() {
  const owner = new Client(), peer = new Client();
  const ownerId = await owner.signIn("rc-owner"), peerId = await peer.signIn("rc-peer");
  await owner.acceptTerms();
  await peer.acceptTerms();
  const line = (page: string, n: number, variants: (string | null)[], proposed: string, status: string) =>
    env.DB.prepare(`INSERT INTO ref_correct_lines (round_id,page_id,n,kind,box_json,variants_json,proposed,status,spread)
      VALUES (?1,?2,?3,'text',?4,?5,?6,?7,0)`).bind(round, page, n, n === 1 ? "[0,0,10,5]" : null, JSON.stringify(variants), proposed, status);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM ref_correct_answers"), env.DB.prepare("DELETE FROM ref_correct_lines"),
    env.DB.prepare("DELETE FROM ref_correct_pages"), env.DB.prepare("DELETE FROM ref_correct_rounds"),
    env.DB.prepare(`INSERT INTO ref_correct_rounds (id,title,manifest_sha256,reviewer_id,status,imported_at)
      VALUES (?1,'Fixture round',?2,?3,'open','2026-12-12')`).bind(round, sha(1), ownerId),
    ...["A1", "B2"].map((page, i) => env.DB.prepare(`INSERT INTO ref_correct_pages
      (round_id,page_id,position,image_key,image_type,image_sha256,width,height,readers_json) VALUES (?1,?2,?3,?4,'image/png',?5,20,10,?6)`)
      .bind(round, page, i + 1, `ref-correct/${round}/${page}`, sha(i + 2), readers)),
    line("A1", 1, ["שורה מוסכמת", "שורה מוסכמת"], "שורה מוסכמת", "agreed"),
    line("A1", 2, ["מילה אחת", "מילה אחרת"], "מילה אחת", "text"),
    line("B2", 1, ["סך 40", "סך 45"], "סך 40", "numbers"),
    line("B2", 2, ["עוד שורה", "עוד שורה"], "עוד שורה", "agreed"),
  ]);
  await env.RESTRICTED_REFERENCE_MEDIA!.put(`ref-correct/${round}/A1`, image);
  const settings = { REF_CORRECT_ENABLED: "1", RESTRICTED_REFERENCE_REVIEWER_ID: ownerId, ADMIN_REVIEWER_IDS: `${ownerId},${peerId}` };
  const request = (path: string, who: Client | null, body?: unknown, over: Record<string, string | undefined> = {}, origin = "http://localhost") =>
    handle(new Request(`http://localhost${path}`, {
      method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
      headers: { cookie: who?.cookie ?? "", origin, "content-type": "application/json" },
    }), { ...env, ...settings, ...over }, exec);
  return { owner, peer, ownerId, request };
}

it("answers only the restricted reviewer who owns the round", async () => {
  const { owner, peer, ownerId, request } = await fixture();
  expect((await request(base, null)).status).toBe(401);
  for (const path of ["/api/ref-correct", base, `${base}/p/A1`, `${base}/p/A1/image`]) {
    expect((await request(path, peer)).status).toBe(404);
    expect((await request(path, owner, undefined, { REF_CORRECT_ENABLED: undefined })).status).toBe(404);
  }
  expect((await request(`${base}/p/A1/l/2`, peer, { text: "x", unreadable: false, source: "edited", revision: 0 })).status).toBe(404);
  // The owner of the round is not enough: the reviewer must also be the restricted reference reviewer.
  expect((await request(base, owner, undefined, { RESTRICTED_REFERENCE_REVIEWER_ID: "rv_00000000" })).status).toBe(404);
  await env.DB.prepare("UPDATE ref_correct_rounds SET reviewer_id='rv_00000000'").run();
  expect((await request(base, owner)).status).toBe(404);
  await env.DB.prepare("UPDATE ref_correct_rounds SET reviewer_id=?1").bind(ownerId).run();
  const me = await (await request("/api/me", owner)).json<{ refCorrect?: boolean }>();
  expect(me.refCorrect).toBe(true);
  expect((await (await request("/api/me", peer)).json<{ refCorrect?: boolean }>()).refCorrect).toBeUndefined();
});

it("lists pages by disagreement, serves the page and its private image", async () => {
  const { owner, request } = await fixture();
  expect(await (await request("/api/ref-correct", owner)).json()).toEqual({ rounds: [
    { id: round, title: "Fixture round", status: "open", pages: 2, lines: 4, reviewed: 0 }] });
  const queue = await (await request(base, owner)).json<{ pages: { pageId: string; numberMismatches: number; agreedOpen: number }[] }>();
  expect(queue.pages.map((p) => [p.pageId, p.numberMismatches, p.agreedOpen])).toEqual([["B2", 1, 1], ["A1", 0, 1]]);
  const page = await (await request(`${base}/p/A1`, owner)).json<{ lines: { n: number; variants: string[]; box: number[] | null; answer: unknown }[]; next: string }>();
  expect(page.lines).toMatchObject([{ n: 1, box: [0, 0, 10, 5], answer: null }, { n: 2, variants: ["מילה אחת", "מילה אחרת"], answer: null }]);
  expect(page.next).toBe("B2");
  const img = await request(`${base}/p/A1/image`, owner);
  expect(img.status).toBe(200);
  expect(img.headers.get("cache-control")).toBe("private, no-store");
  expect(new Uint8Array(await img.arrayBuffer())).toEqual(image);
  expect((await request(`${base}/p/B2/image`, owner)).status).toBe(404);
  expect((await request(`${base}/p/ZZ`, owner)).status).toBe(404);
});

it("autosaves with revisions, cleans the text and refuses stale or invalid saves", async () => {
  const { owner, request } = await fixture();
  const save = (body: Record<string, unknown>, n = 2, origin?: string) => request(`${base}/p/A1/l/${n}`, owner,
    { text: "מילה  אחרת\n\n שורה שנוספה ", unreadable: false, source: "chip", revision: 0, ...body }, {}, origin);
  const first = await save({});
  expect(await first.json()).toEqual({ revision: 1, text: "מילה אחרת\nשורה שנוספה" });
  expect((await save({})).status).toBe(409);
  expect(await (await save({ text: "", unreadable: true, source: "edited", revision: 1 })).json()).toMatchObject({ revision: 2, text: "" });
  expect((await save({ revision: 1 })).status).toBe(409);
  expect((await save({ source: "bulk", revision: 2 })).status).toBe(400);
  expect((await save({ text: 7, revision: 2 })).status).toBe(400);
  expect((await save({ text: "a\u0000b", revision: 2 })).status).toBe(400);
  expect((await save({}, 9)).status).toBe(404);
  expect((await save({ revision: 2 }, 2, "https://elsewhere.example")).status).toBe(403);
  const page = await (await request(`${base}/p/A1`, owner)).json<{ lines: { answer: unknown }[] }>();
  expect(page.lines[1]!.answer).toEqual({ text: "", unreadable: true, source: "edited", revision: 2 });
  await env.DB.prepare("UPDATE ref_correct_rounds SET status='closed'").run();
  expect((await save({ revision: 2 })).status).toBe(409);
  expect((await request(`${base}/p/A1/accept-agreed`, owner, {})).status).toBe(409);
});

it("accepts the agreed lines of one page in bulk, once", async () => {
  const { owner, request } = await fixture();
  expect(await (await request(`${base}/p/A1/accept-agreed`, owner, {})).json()).toEqual({ accepted: 1 });
  expect(await (await request(`${base}/p/A1/accept-agreed`, owner, {})).json()).toEqual({ accepted: 0 });
  const page = await (await request(`${base}/p/A1`, owner)).json<{ lines: { answer: unknown }[]; next: string }>();
  expect(page.lines.map((l) => l.answer)).toEqual([{ text: "שורה מוסכמת", unreadable: false, source: "bulk", revision: 1 }, null]);
  const queue = await (await request(base, owner)).json<{ round: { reviewed: number }; pages: { pageId: string; reviewed: number }[] }>();
  expect(queue.round.reviewed).toBe(1);
  expect(queue.pages.find((p) => p.pageId === "B2")!.reviewed).toBe(0);
});

it("marks a page or a line as Arabic, reversibly, without touching saved answers", async () => {
  const { owner, peer, request } = await fixture();
  const saved = { text: "מילה אחרת", unreadable: false, source: "chip", revision: 0 };
  expect((await request(`${base}/p/A1/l/2`, owner, saved)).status).toBe(200);
  const answers = () => env.DB.prepare("SELECT page_id,n,text,source,revision FROM ref_correct_answers ORDER BY page_id,n").all();
  const before = (await answers()).results;
  type Queue = { round: { reviewed: number }; pages: { pageId: string; reviewed: number; lines: number; language: string | null; agreedOpen: number; arabicLines: number }[] };
  const queue = async () => (await request(base, owner)).json<Queue>();

  expect((await request(`${base}/p/B2/language`, peer, { language: "ara" })).status).toBe(404);
  expect((await request(`${base}/p/B2/language`, owner, { language: "heb" })).status).toBe(400);
  expect((await request(`${base}/p/ZZ/language`, owner, { language: "ara" })).status).toBe(404);
  expect(await (await request(`${base}/p/B2/language`, owner, { language: "ara" })).json()).toEqual({ language: "ara" });
  let q = await queue();
  // B2 had the number disagreement and led the queue; marked Arabic it is done and goes after A1.
  expect(q.pages.map((p) => [p.pageId, p.reviewed, p.lines, p.language, p.agreedOpen])).toEqual([["A1", 1, 2, null, 1], ["B2", 2, 2, "ara", 0]]);
  expect(q.round.reviewed).toBe(3);
  expect((await (await request("/api/ref-correct", owner)).json<{ rounds: { reviewed: number }[] }>()).rounds[0]!.reviewed).toBe(3);
  const b2 = await (await request(`${base}/p/B2`, owner)).json<{ page: { language: string } }>();
  expect(b2.page.language).toBe("ara");
  expect((await (await request(`${base}/p/A1`, owner)).json<{ next: string | null }>()).next).toBeNull();
  expect(await (await request(`${base}/p/B2/accept-agreed`, owner, {})).json()).toEqual({ accepted: 0 });
  expect(await (await request(`${base}/p/B2/language`, owner, { language: null })).json()).toEqual({ language: null });
  expect((await queue()).pages[0]).toMatchObject({ pageId: "B2", reviewed: 0, language: null });

  expect((await request(`${base}/p/A1/l/9/language`, owner, { language: "ara" })).status).toBe(404);
  expect(await (await request(`${base}/p/A1/l/1/language`, owner, { language: "ara" })).json()).toEqual({ language: "ara" });
  q = await queue();
  expect(q.pages.find((p) => p.pageId === "A1")).toMatchObject({ reviewed: 2, agreedOpen: 0, arabicLines: 1 });
  const a1 = await (await request(`${base}/p/A1`, owner)).json<{ lines: { n: number; language: string | null }[] }>();
  expect(a1.lines.map((l) => l.language)).toEqual(["ara", null]);
  expect(await (await request(`${base}/p/A1/accept-agreed`, owner, {})).json()).toEqual({ accepted: 0 });
  await request(`${base}/p/A1/l/1/language`, owner, { language: null });
  expect((await queue()).pages.find((p) => p.pageId === "A1")).toMatchObject({ reviewed: 1, agreedOpen: 1, arabicLines: 0 });
  expect((await answers()).results).toEqual(before);

  await env.DB.prepare("UPDATE ref_correct_rounds SET status='closed'").run();
  expect((await request(`${base}/p/A1/language`, owner, { language: "ara" })).status).toBe(409);
  expect((await request(`${base}/p/A1/l/1/language`, owner, { language: "ara" })).status).toBe(409);
});

it("marks a line as not on the page, reversibly, keeping its saved answer", async () => {
  const { owner, peer, request } = await fixture();
  expect((await request(`${base}/p/A1/l/2`, owner, { text: "מילה אחרת", unreadable: false, source: "chip", revision: 0 })).status).toBe(200);
  const answers = () => env.DB.prepare("SELECT page_id,n,text,source,revision FROM ref_correct_answers ORDER BY page_id,n").all();
  const before = (await answers()).results;
  const mark = (n: number, value: unknown, who = owner) => request(`${base}/p/A1/l/${n}/not-on-page`, who, { notOnPage: value });
  type Q = { pages: { pageId: string; reviewed: number; agreedOpen: number; notOnPageLines: number }[] };
  const a1 = async () => (await (await request(base, owner)).json<Q>()).pages.find((p) => p.pageId === "A1")!;

  expect((await mark(1, true, peer)).status).toBe(404);
  expect((await mark(1, "yes")).status).toBe(400);
  expect((await mark(9, true)).status).toBe(404);
  expect(await (await mark(1, true)).json()).toEqual({ notOnPage: true });
  expect(await a1()).toMatchObject({ reviewed: 2, agreedOpen: 0, notOnPageLines: 1 });
  const page = await (await request(`${base}/p/A1`, owner)).json<{ lines: { notOnPage: boolean }[] }>();
  expect(page.lines.map((l) => l.notOnPage)).toEqual([true, false]);
  expect(await (await request(`${base}/p/A1/accept-agreed`, owner, {})).json()).toEqual({ accepted: 0 });
  expect(await (await mark(2, true)).json()).toEqual({ notOnPage: true });
  expect(await (await mark(2, false)).json()).toEqual({ notOnPage: false });
  expect(await (await mark(1, false)).json()).toEqual({ notOnPage: false });
  expect(await a1()).toMatchObject({ reviewed: 1, agreedOpen: 1, notOnPageLines: 0 });
  expect((await answers()).results).toEqual(before);
  await env.DB.prepare("UPDATE ref_correct_rounds SET status='closed'").run();
  expect((await mark(1, true)).status).toBe(409);
});
