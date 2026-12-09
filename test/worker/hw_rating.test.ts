import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import type { HwHome, HwQueue } from "../../src/shared/hw_rating";
import { handle } from "../../src/worker/index";
import { Client } from "./helpers";

const round = "hw-fixture";
const base = `/api/hw-rating/r/${round}`;
const exec = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const sha = (n: number) => n.toString(16).padStart(64, "0");

async function fixture() {
  const owner = new Client();
  const ownerId = await owner.signIn("hw-owner");
  await owner.acceptTerms();
  const ben = new Client();
  const benId = await ben.signIn("hw-ben");
  await ben.acceptTerms();
  const stranger = new Client();
  await stranger.signIn("hw-stranger");
  await stranger.acceptTerms();
  const images = [["img/p1-a.png", 900, 100], ["img/p1-b.png", 900, 100], ["img/l1.png", 800, 120], ["img/s1.png", 400, 400]] as const;
  await env.DB.batch([
    ...["hw_rating_answers", "hw_rating_order", "hw_rating_trials", "hw_rating_images", "hw_rating_rounds", "hw_raters", "hw_rating_invites"]
      .map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare(`INSERT INTO hw_rating_rounds (id,title,round_sha256,manifest_sha256,status,trials,imported_at)
      VALUES (?1,'Fixture round',?2,'mf-1','open',4,'2026-12-09')`).bind(round, sha(1)),
    ...images.map(([path, w, h], i) => env.DB.prepare(`INSERT INTO hw_rating_images (round_id,path,r2_key,content_type,sha256,width,height)
      VALUES (?1,?2,?3,'image/png',?4,?5,?6)`).bind(round, path, `hw-rating/${round}/${sha(10 + i)}.png`, sha(10 + i), w, h)),
    env.DB.prepare(`INSERT INTO hw_rating_trials (round_id,position,task_id,repeat,type,image_a,image_b,text,meta_json)
      VALUES (?1,1,'secret-pair',0,'pair','img/p1-a.png','img/p1-b.png','שורת יעד','{"question":"realism"}')`).bind(round),
    env.DB.prepare(`INSERT INTO hw_rating_trials (round_id,position,task_id,repeat,type,image_a,text,meta_json)
      VALUES (?1,2,'line-1',0,'line','img/l1.png','שלום עולם','{"anchor":"real"}')`).bind(round),
    env.DB.prepare(`INSERT INTO hw_rating_trials (round_id,position,task_id,repeat,type,image_a,cells,grid_cols,grid_rows,labels,cell_order)
      VALUES (?1,3,'sheet-1',0,'sheet','img/s1.png',4,2,2,'["א","ב","ג","ד"]','rtl')`).bind(round),
    env.DB.prepare(`INSERT INTO hw_rating_trials (round_id,position,task_id,repeat,type,image_a,image_b,text,meta_json)
      VALUES (?1,4,'secret-pair',1,'pair','img/p1-a.png','img/p1-b.png','שורת יעד','{"question":"realism"}')`).bind(round),
  ]);
  for (let i = 0; i < images.length; i++) await env.RESTRICTED_REFERENCE_MEDIA!.put(`hw-rating/${round}/${sha(10 + i)}.png`, `bytes-${images[i]![0]}`);
  const request = (path: string, opts: { who?: Client | null; enabled?: boolean; body?: unknown; method?: string; origin?: string } = {}) =>
    handle(new Request("http://localhost" + path, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"), body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      headers: { cookie: opts.who === null ? "" : (opts.who ?? owner).cookie, origin: opts.origin ?? "http://localhost", "content-type": "application/json" },
    }), { ...env, HW_RATING_ENABLED: opts.enabled === false ? "0" : "1", ADMIN_REVIEWER_IDS: ownerId }, exec);
  const state = async (r: Promise<Response>) => {
    const res = await r;
    expect(res.status).toBe(200);
    return res.json<HwQueue>();
  };
  /** The rater's order as task ids by step, read from D1. */
  const order = async (rater: string) => (await env.DB.prepare(`SELECT o.step, t.task_id, t.repeat, t.type FROM hw_rating_order o
      JOIN hw_rating_trials t ON t.round_id=o.round_id AND t.position=o.position WHERE o.round_id=?1 AND o.rater_id=?2 ORDER BY o.step`)
    .bind(round, rater).all<{ step: number; task_id: string; repeat: number; type: string }>()).results;
  return { owner, ownerId, ben, benId, stranger, request, state, order };
}

it("is invisible when off or to anyone who is not a rater, and hides task identity", async () => {
  const f = await fixture();
  for (const path of [base + "/next", base + "/t/1/image/0", base + "/export", "/api/hw-rating/raters"]) {
    expect((await f.request(path, { enabled: false })).status).toBe(404);
    expect((await f.request(path, { who: null })).status).toBe(401);
    expect((await f.request(path, { who: f.stranger })).status).toBe(404);
  }
  expect(await (await f.request("/api/hw-rating", { who: f.stranger })).json()).toEqual({ rater: false, admin: false, self: null, rounds: [] });
  const home = await (await f.request("/api/hw-rating")).json<HwHome>();
  expect(home).toMatchObject({ rater: true, admin: true, self: f.ownerId, rounds: [{ id: round, total: 4, completed: 0, status: "open", raters: [] }] });
  const first = await f.state(f.request(base + "/next"));
  expect(first).toMatchObject({ total: 4, completed: 0, previous: null, avg_s: null, current: { step: 1 }, next: { step: 2 } });
  expect(JSON.stringify(first)).not.toMatch(/secret-pair|line-1|sheet-1|anchor|img\/|hw-rating\/hw-fixture\//);
  const image = await f.request(first.current!.images[0]!);
  expect(image.headers.get("cache-control")).toBe("private, no-store");
  expect(image.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  expect((await f.request(base + "/t/3/image/0")).status).toBe(404);
});

it("gives each rater the whole round in their own order, with the hidden repeat after its original", async () => {
  const f = await fixture();
  await f.state(f.request(base + "/next"));
  await f.state(f.request(base + "/next"));
  const mine = await f.order(f.ownerId);
  expect(mine.map((o) => o.step)).toEqual([1, 2, 3, 4]);
  expect(mine.map((o) => `${o.task_id}:${o.repeat}`).sort()).toEqual(["line-1:0", "secret-pair:0", "secret-pair:1", "sheet-1:0"]);
  const at = (task: string, repeat: number) => mine.findIndex((o) => o.task_id === task && o.repeat === repeat);
  expect(at("secret-pair", 1)).toBeGreaterThan(at("secret-pair", 0));
});

it("records pair, line and sheet answers step by step, counts changes, and exports the JSONL rows", async () => {
  const f = await fixture();
  const invite = await (await f.request("/api/hw-rating/invites", { body: {} })).json<{ url: string }>();
  expect((await f.request("/api/hw-rating/invites", { who: f.ben, body: {} })).status).toBe(404);
  const code = invite.url.split("#hw/join/")[1]!;
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code: "x".repeat(24) } })).status).toBe(400);
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code }, origin: "https://evil.invalid" })).status).toBe(403);
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code } })).status).toBe(200);
  expect((await f.request("/api/hw-rating/join", { who: f.stranger, body: { code } })).status).toBe(400);

  let state = await f.state(f.request(base + "/next", { who: f.ben }));
  const plan = await f.order(f.benId);
  const post = (path: string, body: Record<string, unknown>) => f.request(`${base}/t/${path}`, { who: f.ben, body });
  const answers: Record<string, Record<string, unknown>> = {
    pair: { choice: 0 }, line: { readable: true, realism: 4 }, sheet: { realism: 2, bad_cells: [3, 0] },
  };
  const invalid: Record<string, Record<string, unknown>[]> = {
    pair: [{ choice: 3 }, { realism: 2 }],
    line: [{ realism: 4 }, { readable: true, realism: 6 }],
    sheet: [{ bad_cells: [1] }, { realism: 2, bad_cells: [4] }, { realism: 2, bad_cells: [1, 1] }],
  };
  let shownFirst = "";
  for (const step of plan) {
    expect(state.current).toMatchObject({ step: step.step, type: step.type });
    if (step.type === "sheet") expect(state.current!.grid).toEqual({ cells: 4, cols: 2, rows: 2, labels: ["א", "ב", "ג", "ד"], order: "rtl" });
    if (step.type === "pair") expect(state.current!.layout).toBe("stack");
    for (const body of invalid[step.type]!) expect((await post(`${step.step}/answer`, { revision: 0, latency_ms: 5, ...body })).status).toBe(400);
    // An answer for a later step is ignored.
    if (step.step < plan.length) {
      expect((await f.state(post(`${step.step + 1}/answer`, { revision: 0, latency_ms: 5, skip: true }))).completed).toBe(step.step - 1);
    } else expect((await post(`${step.step + 1}/answer`, { revision: 0, latency_ms: 5, skip: true })).status).toBe(404);
    if (step.type === "pair" && !step.repeat) {
      shownFirst = new TextDecoder().decode(await (await f.request(`${base}/t/${step.step}/image/0`, { who: f.ben })).arrayBuffer());
    }
    const body = step.repeat ? { broken: true } : answers[step.type]!;
    state = await f.state(post(`${step.step}/answer`, { revision: state.current!.revision, latency_ms: 1000, ...body }));
    expect(state.completed).toBe(step.step);
  }
  expect(state).toMatchObject({ completed: 4, current: null, avg_s: 1 });
  // Go back one step and answer again: the answer is replaced and counted as changed.
  const last = plan[3]!;
  state = await f.state(post("4/undo", { revision: state.previous!.revision }));
  expect(state).toMatchObject({ completed: 3, current: { step: 4 } });
  state = await f.state(post("4/answer", { revision: state.current!.revision, latency_ms: 700,
    ...(last.repeat ? { broken: true } : answers[last.type]!) }));
  expect(state.completed).toBe(4);

  const home = await (await f.request("/api/hw-rating", { who: f.ben })).json<HwHome>();
  expect(home.rounds[0]!.raters).toEqual([{ id: f.benId, done: 4 }]);
  const res = await f.request(base + "/export");
  expect(res.headers.get("content-type")).toContain("application/x-ndjson");
  expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  const rows = (await res.text()).trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  expect(rows).toHaveLength(4);
  const by = (task: string, repeat = false) => rows.find((r) => r.task === task && (r.repeat === true) === repeat)!;
  const left = shownFirst === "bytes-img/p1-a.png" ? "a" : "b";
  const pairRow = by("secret-pair");
  expect(pairRow).toMatchObject({ round, type: "pair", rater: f.benId, answer: left === "a" ? "A" : "B", shown_left: left,
    manifest_sha256: "mf-1", round_sha256: sha(1) });
  expect(pairRow.ts).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  expect(by("line-1")).toMatchObject({ type: "line", correct: true, realism: 4, anchor: "real" });
  expect(by("sheet-1")).toMatchObject({ type: "sheet", realism: 2, bad_cells: [0, 3] });
  expect(by("secret-pair", true)).toMatchObject({ repeat: true, skipped: true, broken: true, answer: null });
  expect(by(last.task_id, last.repeat === 1)).toMatchObject({ changed: 1, ms: 700 });
  expect(rows.filter((r) => r.changed === 0)).toHaveLength(3);

  const roster = await (await f.request("/api/hw-rating/raters")).json<{ raters: { id: string; answers: number }[] }>();
  expect(roster.raters).toEqual([expect.objectContaining({ id: f.benId, answers: 4 })]);
  await f.request(`/api/hw-rating/raters/${f.benId}`, { method: "DELETE", body: {} });
  expect((await f.request(base + "/next", { who: f.ben })).status).toBe(404);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM hw_rating_answers WHERE rater_id=?1").bind(f.benId).first("n")).toBe(4);
});

it("stops answers on a closed round and lets the admin reopen it", async () => {
  const f = await fixture();
  expect((await f.request(base + "/status", { body: { status: "closed" } })).status).toBe(200);
  expect((await f.request(base + "/next")).status).toBe(404);
  expect((await f.request(`${base}/t/1/answer`, { body: { revision: 0, latency_ms: 1, skip: true } })).status).toBe(404);
  const home = await (await f.request("/api/hw-rating")).json<HwHome>();
  expect(home.rounds[0]).toMatchObject({ status: "closed" });
  expect((await f.request(base + "/status", { body: { status: "open" } })).status).toBe(200);
  expect((await f.state(f.request(base + "/next"))).current).toMatchObject({ step: 1 });
});
