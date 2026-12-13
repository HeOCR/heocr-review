import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import type { HwBatch, HwHome, HwQueue } from "../../src/shared/hw_rating";
import { HW_BATCHES_SQL, HW_EXPORT_SQL, HW_EXPORT_WITH_NOTES_SQL, OCR_EXPORT_SQL, devReferenceCorrections, hwExport,
  ocrReviewExport, type HwBatchRow, type HwExportRow, type OcrExportRow } from "../../src/tasks/hw_rating/schema";
import { handle } from "../../src/worker/index";
import { Client } from "./helpers";

const session = "hw-fixture";
const base = `/api/hw-rating/s/${session}`;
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
  await env.DB.batch([
    ...["hw_rating_answers", "hw_rating_trials", "hw_rating_items", "hw_rating_sessions", "hw_raters", "hw_rating_invites", "hw_rating_invite_claims",
      "hw_rating_batches", "hw_rater_rounds"]
      .map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare(`INSERT INTO hw_rating_sessions (id,title,manifest_sha256,status,trials,imported_at)
      VALUES (?1,'Fixture round',?2,'open',3,'2026-12-09')`).bind(session, sha(1)),
    ...["g1", "g2", "l1"].map((item, i) => env.DB.prepare(`INSERT INTO hw_rating_items (session_id,item_id,unit,r2_key,content_type,sha256,meta_json)
      VALUES (?1,?2,?3,?4,'image/png',?5,?6)`).bind(session, item, item === "l1" ? "line" : "glyph", `hw-rating/${session}/${item}.png`, sha(10 + i),
      JSON.stringify({ arm: item === "g1" ? "real" : "gen-v2" }))),
    env.DB.prepare(`INSERT INTO hw_rating_trials (session_id,position,trial_id,kind,unit,item_a,item_b,prompt)
      VALUES (?1,1,'secret-pair','pair','glyph','g1','g2','א')`).bind(session),
    env.DB.prepare(`INSERT INTO hw_rating_trials (session_id,position,trial_id,kind,unit,item_a,item_b,prompt)
      VALUES (?1,2,'score-1','score','glyph','g2',NULL,NULL)`).bind(session),
    env.DB.prepare(`INSERT INTO hw_rating_trials (session_id,position,trial_id,kind,unit,item_a,item_b,prompt)
      VALUES (?1,3,'score-2','score','line','l1',NULL,'שלום עולם')`).bind(session),
  ]);
  for (const item of ["g1", "g2", "l1"]) await env.RESTRICTED_REFERENCE_MEDIA!.put(`hw-rating/${session}/${item}.png`, `bytes-${item}`);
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
  const batch = async (who: Client) => {
    const res = await request("/api/hw-rating/batch", { who, body: {} });
    expect(res.status).toBe(200);
    return res.json<HwBatch>();
  };
  return { owner, ownerId, ben, benId, stranger, request, state, batch };
}

it("is invisible when off or to anyone who is not a rater, and hides item identity", async () => {
  const f = await fixture();
  for (const path of [base + "/next", base + "/t/1/image/0", "/api/hw-rating/raters"]) {
    expect((await f.request(path, { enabled: false })).status).toBe(404);
    expect((await f.request(path, { who: null })).status).toBe(401);
    expect((await f.request(path, { who: f.stranger })).status).toBe(404);
  }
  expect(await (await f.request("/api/hw-rating", { who: f.stranger })).json()).toEqual({ rater: false, admin: false, sessions: [] });
  const home = await (await f.request("/api/hw-rating")).json<HwHome>();
  expect(home).toMatchObject({ rater: true, admin: true, sessions: [{ id: session, total: 3, completed: 0, status: "open" }] });
  const first = await f.state(f.request(base + "/next"));
  expect(first).toMatchObject({ total: 3, completed: 0, previous: null,
    current: { position: 1, kind: "pair", unit: "glyph", prompt: "א" }, next: { position: 2, kind: "score" } });
  expect(JSON.stringify(first)).not.toMatch(/g1|g2|secret-pair|real|gen-v2|hw-rating\/hw-fixture\//);
  const image = await f.request(first.current!.images[0]!);
  expect(image.headers.get("cache-control")).toBe("private, no-store");
  expect(["bytes-g1", "bytes-g2"]).toContain(new TextDecoder().decode(await image.arrayBuffer()));
  expect((await f.request(base + "/t/3/image/0")).status).toBe(404);
  expect((await f.request(base + "/t/2/image/1")).status).toBe(404);
});

it("admits a reviewer once with an invite, records answers in order with undo, and exports logical outcomes", async () => {
  const f = await fixture();
  const invite = await (await f.request("/api/hw-rating/invites", { body: { max_uses: 1 } })).json<{ url: string; max_uses: number }>();
  expect(invite.max_uses).toBe(1);
  expect((await f.request("/api/hw-rating/invites", { who: f.ben, body: {} })).status).toBe(404);
  const code = invite.url.split("#hw/join/")[1]!;
  expect(invite.url.startsWith("http://localhost/app/#hw/join/")).toBe(true);
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code: "x".repeat(24) } })).status).toBe(400);
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code }, origin: "https://evil.invalid" })).status).toBe(403);
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code } })).status).toBe(200);
  expect((await f.request("/api/hw-rating/join", { who: f.stranger, body: { code } })).status).toBe(400);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM hw_rating_invites WHERE invite_sha256 = ?1").bind(code).first("n")).toBe(0);
  expect(await (await f.request("/api/hw-rating", { who: f.ben })).json()).toEqual({ rater: true, admin: false, sessions: [] });
  expect((await f.request(base + "/next", { who: f.ben })).status).toBe(404);
  expect(await f.batch(f.ben)).toEqual({ session, total: 3, completed: 0 });

  const answer = (p: number, body: Record<string, unknown>, who = f.ben) => f.state(f.request(`${base}/t/${p}/answer`, { who, body }));
  expect((await f.request(`${base}/t/1/answer`, { who: f.ben, body: { revision: 0, latency_ms: 5, value: 7 } })).status).toBe(400);
  expect((await answer(2, { revision: 0, latency_ms: 5, value: 3 })).completed).toBe(0);
  const [a, b] = await Promise.all([answer(1, { revision: 0, latency_ms: 40, value: 0 }), answer(1, { revision: 0, latency_ms: 40, value: 0 })]);
  expect(a).toEqual(b);
  expect(a).toMatchObject({ completed: 1, current: { position: 2 }, previous: { position: 1, revision: 1 } });
  const undone = await f.state(f.request(`${base}/t/1/undo`, { who: f.ben, body: { revision: 1 } }));
  expect(undone).toMatchObject({ completed: 0, current: { position: 1, revision: 2 } });
  const shownFirst = new TextDecoder().decode(await (await f.request(`${base}/t/1/image/0`, { who: f.ben })).arrayBuffer());
  await answer(1, { revision: 2, latency_ms: 30, value: 0 });
  expect((await f.request(`${base}/t/2/answer`, { who: f.ben, body: { revision: 0, latency_ms: 20, value: 6 } })).status).toBe(400);
  await answer(2, { revision: 0, latency_ms: 20, value: 4 });
  // A flag may carry one reason from the list, and only with flag: true.
  for (const bad of [{ skip: true, flag_reason: "blob" }, { skip: true, flag: true, flag_reason: "ugly" }, { skip: true, flag: false, flag_reason: "other" }]) {
    expect((await f.request(`${base}/t/3/answer`, { who: f.ben, body: { revision: 0, latency_ms: 20, ...bad } })).status).toBe(400);
  }
  await answer(3, { revision: 0, latency_ms: 20, skip: true, flag: true, flag_reason: "broken_letter" });
  await f.state(f.request(`${base}/t/3/undo`, { who: f.ben, body: { revision: 1 } }));
  expect(await env.DB.prepare("SELECT flagged, flag_reason FROM hw_rating_answers WHERE rater_id=?1 AND position=3").bind(f.benId).first())
    .toEqual({ flagged: 0, flag_reason: null });
  const done = await answer(3, { revision: 2, latency_ms: 20, skip: true, flag: true, flag_reason: "blob" });
  expect(done).toMatchObject({ completed: 3, batch: 1, current: null, next: null });
  expect(await f.batch(f.ben)).toEqual({ session: null, total: 0, completed: 0 });
  await answer(1, { revision: 0, latency_ms: 50, value: 2 }, f.owner);

  // The app has no export route; scripts/export-hw-rating.ts runs these same queries against D1.
  expect((await f.request(base + "/export")).status).toBe(404);
  const meta = (await env.DB.prepare("SELECT id, title, manifest_sha256, trials FROM hw_rating_sessions WHERE id=?1").bind(session)
    .first<{ id: string; title: string; manifest_sha256: string; trials: number }>())!;
  const rows = (await env.DB.prepare(HW_EXPORT_SQL).bind(session).all<HwExportRow>()).results;
  const items = (await env.DB.prepare("SELECT item_id, unit, sha256, meta_json FROM hw_rating_items WHERE session_id=?1 ORDER BY item_id")
    .bind(session).all<{ item_id: string; unit: "glyph" | "line"; sha256: string; meta_json: string }>()).results;
  const batches = (await env.DB.prepare(HW_BATCHES_SQL).bind(session).all<HwBatchRow>()).results;
  const exported = hwExport(meta, rows, items, new Date(0).toISOString(), batches) as unknown as
    { schema: string; raters: string[]; items: unknown[]; answers: Record<string, unknown>[]; batches: Record<string, unknown>[] };
  expect(exported.batches).toEqual([expect.objectContaining({ rater: f.benId, batch: 1, first_position: 1, last_position: 3, answered: 3 })]);
  expect(exported.schema).toBe("hw_ratings_export.v1");
  expect(exported.raters).toEqual([f.benId, f.ownerId].sort());
  expect(exported.items).toContainEqual({ item_id: "g1", unit: "glyph", sha256: sha(10), meta: { arm: "real" } });
  const ben = exported.answers.filter((r) => r.rater === f.benId);
  const winner = shownFirst === "bytes-g1" ? "g1" : "g2";
  expect(ben[0]).toMatchObject({ trial_id: "secret-pair", kind: "pair", outcome: winner === "g1" ? "a" : "b", winner_item_id: winner,
    shown_first: winner, score: null, skipped: false, flagged: false, flag_reason: null, latency_ms: 30, rater_role: "rater", batch: 1 });
  expect(ben[1]).toMatchObject({ trial_id: "score-1", kind: "score", outcome: null, score: 4 });
  expect(ben[2]).toMatchObject({ trial_id: "score-2", unit: "line", skipped: true, flagged: true, flag_reason: "blob", score: null, prompt: "שלום עולם" });
  expect(exported.answers.find((r) => r.rater === f.ownerId)).toMatchObject({ outcome: "tie", winner_item_id: null, rater_role: "admin", batch: null });

  const roster = await (await f.request("/api/hw-rating/raters")).json<{ raters: { id: string; answers: number }[] }>();
  expect(roster.raters).toEqual([expect.objectContaining({ id: f.benId, answers: 3 })]);
  await f.request(`/api/hw-rating/raters/${f.benId}`, { method: "DELETE", body: {} });
  expect((await f.request(base + "/next", { who: f.ben })).status).toBe(404);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM hw_rating_answers WHERE rater_id=?1").bind(f.benId).first("n")).toBe(3);
});

it("stops answers on a closed round and lets the admin reopen it", async () => {
  const f = await fixture();
  expect((await f.request(base + "/status", { body: { status: "closed" } })).status).toBe(200);
  expect((await f.request(base + "/next")).status).toBe(404);
  expect((await f.request(`${base}/t/1/answer`, { body: { revision: 0, latency_ms: 1, value: 0 } })).status).toBe(404);
  const home = await (await f.request("/api/hw-rating")).json<HwHome>();
  expect(home.sessions[0]).toMatchObject({ status: "closed" });
  expect((await f.request(base + "/status", { body: { status: "open" } })).status).toBe(200);
  expect((await f.state(f.request(base + "/next"))).current).toMatchObject({ position: 1 });
});

it("admits up to max_uses different raters with one link, once each, and never a removed rater again", async () => {
  const f = await fixture();
  expect((await f.request("/api/hw-rating/invites", { body: { max_uses: 0 } })).status).toBe(400);
  expect((await f.request("/api/hw-rating/invites", { body: { max_uses: 101 } })).status).toBe(400);
  const standard = await (await f.request("/api/hw-rating/invites", { body: {} })).json<{ max_uses: number }>();
  expect(standard.max_uses).toBe(30);
  const invite = await (await f.request("/api/hw-rating/invites", { body: { max_uses: 2 } })).json<{ url: string }>();
  const code = invite.url.split("#hw/join/")[1]!;
  const third = new Client();
  await third.signIn("hw-third");
  await third.acceptTerms();
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code } })).status).toBe(200);
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code } })).status).toBe(200);
  expect((await f.request("/api/hw-rating/join", { who: f.stranger, body: { code } })).status).toBe(200);
  expect((await f.request("/api/hw-rating/join", { who: third, body: { code } })).status).toBe(400);
  expect(await env.DB.prepare("SELECT uses FROM hw_rating_invites WHERE max_uses=2").first("uses")).toBe(2);
  await f.batch(f.stranger);
  expect((await f.state(f.request(base + "/next", { who: f.stranger }))).current).toMatchObject({ position: 1 });

  const roomy = await (await f.request("/api/hw-rating/invites", { body: { max_uses: 5 } })).json<{ url: string }>();
  await f.request(`/api/hw-rating/raters/${f.benId}`, { method: "DELETE", body: {} });
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code } })).status).toBe(400);
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code: roomy.url.split("#hw/join/")[1]! } })).status).toBe(200);
  const [both] = await Promise.all([
    f.request("/api/hw-rating/join", { who: third, body: { code: roomy.url.split("#hw/join/")[1]! } }),
    f.request("/api/hw-rating/join", { who: third, body: { code: roomy.url.split("#hw/join/")[1]! } }),
  ]);
  expect(both.status).toBe(200);
  expect(await env.DB.prepare("SELECT uses FROM hw_rating_invites WHERE max_uses=5").first("uses")).toBe(2);
});

it("gives invited raters one batch at a time, unrated batches first, newest round first, and keeps them inside it", async () => {
  const f = await fixture();
  const big = "hw-big", bigBase = `/api/hw-rating/s/${big}`;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO hw_rating_sessions (id,title,manifest_sha256,status,trials,imported_at) VALUES (?1,'Big',?2,'open',100,'2026-12-10')`)
      .bind(big, sha(2)),
    env.DB.prepare(`INSERT INTO hw_rating_items (session_id,item_id,unit,r2_key,content_type,sha256) VALUES (?1,'x','line','hw-rating/hw-big/x.png','image/png',?2)`)
      .bind(big, sha(30)),
    ...Array.from({ length: 100 }, (_, i) => env.DB.prepare(`INSERT INTO hw_rating_trials (session_id,position,trial_id,kind,unit,item_a)
      VALUES (?1,?2,?3,'score','line','x')`).bind(big, i + 1, `s${i + 1}`)),
  ]);
  await env.RESTRICTED_REFERENCE_MEDIA!.put("hw-rating/hw-big/x.png", "bytes-x");
  const invite = await (await f.request("/api/hw-rating/invites", { body: {} })).json<{ url: string }>();
  const code = invite.url.split("#hw/join/")[1]!;
  const raters = [f.ben, f.stranger];
  for (const name of ["hw-third", "hw-fourth"]) {
    const c = new Client();
    await c.signIn(name);
    await c.acceptTerms();
    raters.push(c);
  }
  for (const r of raters) expect((await f.request("/api/hw-rating/join", { who: r, body: { code } })).status).toBe(200);
  const [r1, r2, r3, r4] = raters as [Client, Client, Client, Client];

  expect((await f.request("/api/hw-rating/batch", { body: {} })).status).toBe(404);
  expect(await f.batch(r1)).toEqual({ session: big, total: 40, completed: 0 });
  expect(await f.batch(r1)).toEqual({ session: big, total: 40, completed: 0 });
  expect(await f.batch(r2)).toEqual({ session: big, total: 40, completed: 0 });
  expect(await f.batch(r3)).toEqual({ session: big, total: 20, completed: 0 });
  expect(await f.batch(r4)).toEqual({ session, total: 3, completed: 0 });
  expect((await f.state(f.request(bigBase + "/next", { who: r2 }))).current).toMatchObject({ position: 41 });
  expect((await f.state(f.request(bigBase + "/next", { who: r3 }))).next).toMatchObject({ position: 82 });
  expect((await f.request(bigBase + "/next", { who: r4 })).status).toBe(404);
  expect((await f.request(bigBase + "/t/1/image/0", { who: r2 })).status).toBe(404);
  expect((await f.request(bigBase + "/t/41/image/0", { who: r2 })).status).toBe(200);
  // The admin still sees and rates the whole round.
  expect(await f.state(f.request(bigBase + "/next"))).toMatchObject({ total: 100, batch: null, current: { position: 1 } });

  let state = await f.state(f.request(bigBase + "/next", { who: r1 }));
  expect(state).toMatchObject({ total: 40, completed: 0, batch: 1, previous: null });
  for (let p = 1; p <= 40; p++) {
    state = await f.state(f.request(`${bigBase}/t/${p}/answer`, { who: r1, body: { revision: 0, latency_ms: 5, value: 3 } }));
  }
  expect(state).toMatchObject({ completed: 40, current: null, next: null, previous: { position: 40 } });
  expect(await f.state(f.request(`${bigBase}/t/41/answer`, { who: r1, body: { revision: 0, latency_ms: 5, value: 3 } })))
    .toMatchObject({ completed: 40, current: null });
  expect(await f.state(f.request(`${bigBase}/t/40/undo`, { who: r1, body: { revision: 1 } }))).toMatchObject({ completed: 39, current: { position: 40 } });
  expect(await f.batch(r1)).toEqual({ session: big, total: 40, completed: 39 });
  await f.state(f.request(`${bigBase}/t/40/answer`, { who: r1, body: { revision: 2, latency_ms: 5, value: 4 } }));

  // Every batch now has one rater; r1's second batch is the newest round's first one they have not had.
  expect(await f.batch(r1)).toEqual({ session: big, total: 40, completed: 0 });
  expect(await f.state(f.request(bigBase + "/next", { who: r1 }))).toMatchObject({ batch: 2, previous: null, current: { position: 41 } });
  expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM hw_rating_answers WHERE rater_id=?1 AND answered_at IS NOT NULL").bind(f.benId).first("n"))).toBe(40);

  // A batch in a closed round does not hold a rater back.
  expect((await f.request(bigBase + "/status", { body: { status: "closed" } })).status).toBe(200);
  expect(await f.batch(r1)).toEqual({ session, total: 3, completed: 0 });
});

it("returns a batch to the pool after a day unless it is finished, or half done and touched in the last day", async () => {
  const f = await fixture();
  const big = "hw-big", bigBase = `/api/hw-rating/s/${big}`;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO hw_rating_sessions (id,title,manifest_sha256,status,trials,imported_at) VALUES (?1,'Big',?2,'open',120,'2026-12-10')`)
      .bind(big, sha(2)),
    env.DB.prepare(`INSERT INTO hw_rating_items (session_id,item_id,unit,r2_key,content_type,sha256) VALUES (?1,'x','line','hw-rating/hw-big/x.png','image/png',?2)`)
      .bind(big, sha(30)),
    ...Array.from({ length: 120 }, (_, i) => env.DB.prepare(`INSERT INTO hw_rating_trials (session_id,position,trial_id,kind,unit,item_a)
      VALUES (?1,?2,?3,'score','line','x')`).bind(big, i + 1, `s${i + 1}`)),
    env.DB.prepare("UPDATE hw_rating_sessions SET status='closed' WHERE id=?1").bind(session),
  ]);
  const invite = await (await f.request("/api/hw-rating/invites", { body: {} })).json<{ url: string }>();
  const code = invite.url.split("#hw/join/")[1]!;
  const raters = [f.ben, f.stranger];
  for (const name of ["hw-r3", "hw-r4", "hw-r5", "hw-r6"]) {
    const c = new Client();
    await c.signIn(name);
    await c.acceptTerms();
    raters.push(c);
  }
  for (const r of raters) expect((await f.request("/api/hw-rating/join", { who: r, body: { code } })).status).toBe(200);
  const [r1, r2, r3, r4, r5, r6] = raters as [Client, Client, Client, Client, Client, Client];
  const firstOf = async (who: Client) => {
    await f.batch(who);
    return (await f.state(f.request(bigBase + "/next", { who }))).current?.position;
  };
  expect(await firstOf(r1)).toBe(1);
  expect(await firstOf(r2)).toBe(41);
  expect(await firstOf(r3)).toBe(81);
  const answerAll = async (who: Client, from: number, to: number) => {
    for (let p = from; p <= to; p++) await f.state(f.request(`${bigBase}/t/${p}/answer`, { who, body: { revision: 0, latency_ms: 5, value: 3 } }));
  };
  await answerAll(r1, 1, 19); // under half
  await answerAll(r2, 41, 60); // half
  await answerAll(r3, 81, 120); // finished
  const day = 24 * 3600 * 1000, now = Date.now();
  // All three were assigned more than a day ago; r2 also answered more than a day ago.
  await env.DB.batch([
    env.DB.prepare("UPDATE hw_rating_batches SET assigned_at=?1 WHERE session_id=?2").bind(now - day - 60_000, big),
    env.DB.prepare("UPDATE hw_rating_answers SET answered_at=?1 WHERE session_id=?2 AND position BETWEEN 41 AND 80").bind(now - day - 30_000, big),
  ]);
  // r1's batch is under half done after a day and r2's untouched for a day: both are back in the pool, earliest first.
  expect(await firstOf(r4)).toBe(1);
  expect(await firstOf(r5)).toBe(41);
  // Every batch is covered once again (r4, r5, and r3's finished one), so r6 gets a second rating of the earliest.
  expect(await firstOf(r6)).toBe(1);
  // The first raters keep their partial answers and can still finish their own batch.
  expect(await f.state(f.request(bigBase + "/next", { who: r1 }))).toMatchObject({ completed: 19, current: { position: 20 } });
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM hw_rating_answers WHERE session_id=?1 AND answered_at IS NOT NULL").bind(big).first("n")).toBe(79);
});

it("keeps notes private and distinct from judgments in a handwriting round that enables them", async () => {
  const f = await fixture();
  const first = await f.state(f.request(base + "/next"));
  expect(first.current).not.toHaveProperty("note");
  await env.DB.prepare("UPDATE hw_rating_sessions SET notes_enabled=1 WHERE id=?1").bind(session).run();
  const exportRound = async () => hwExport({ id: session, title: "Fixture round", trials: 3, manifest_sha256: sha(1) },
    (await env.DB.prepare(HW_EXPORT_WITH_NOTES_SQL).bind(session).all<HwExportRow>()).results, [], new Date(0).toISOString(), [], true);
  expect((await f.state(f.request(base + "/next"))).current).toMatchObject({ note: null });
  const payload = { revision: 0, latency_ms: 5, note: "Different pen width", note_only: true };
  const saved = await f.state(f.request(base + "/t/1/answer", { body: payload }));
  expect(saved).toMatchObject({ completed: 0, current: { position: 1, revision: 1, note: payload.note } });
  expect(await f.state(f.request(base + "/next"))).toEqual(saved);
  const draft = await exportRound();
  expect(draft.answers).toEqual([]);
  expect(draft.notes).toEqual([{ trial_id: "secret-pair", position: 1, rater: f.ownerId, note: payload.note }]);
  expect((await f.request(base + "/next", { who: f.stranger })).status).toBe(404);
  expect((await f.request(base + "/t/1/answer", { who: f.stranger, body: payload })).status).toBe(404);
  const answered = await f.state(f.request(base + "/t/1/answer", {
    body: { revision: 1, latency_ms: 10, value: 0, note: "Pen width after zooming" },
  }));
  expect(answered).toMatchObject({ completed: 1, current: { position: 2, note: null } });
  await f.state(f.request(base + "/t/2/answer", {
    body: { revision: 0, latency_ms: 10, skip: true, flag: true, flag_reason: "digits", note: "Number in scan" },
  }));
  const ratings = await exportRound();
  expect(ratings.answers).toMatchObject([{ note: "Pen width after zooming", skipped: false },
    { note: "Number in scan", skipped: true, flag_reason: "digits" }]);
  expect(ratings.notes).toMatchObject([{ position: 1, note: "Pen width after zooming" }, { position: 2, note: "Number in scan" }]);
});

it("keeps OCR review private, saves notes without advancing and exports DEV reference corrections separately", async () => {
  const f = await fixture();
  const triage = "ocr-dev-fixture";
  const url = `/api/hw-rating/s/${triage}`;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO hw_rating_sessions (id,title,manifest_sha256,status,trials,imported_at,mode)
      VALUES (?1,'Dev review',?2,'open',4,'2026-12-10','error_triage')`).bind(triage, sha(2)),
    ...[1, 2, 3, 4].map((position) => env.DB.prepare(`INSERT INTO hw_rating_trials
      (session_id,position,trial_id,kind,unit,item_a,prompt,reference_text)
      VALUES (?1,?2,?3,'score','line','l1','',?4)`).bind(triage, position, `dev-${position}`, "שָׁלוֹם")),
    env.DB.prepare("INSERT INTO hw_raters(reviewer_id,added_at) VALUES (?1,0)").bind(f.benId),
  ]);
  expect(await f.batch(f.ben)).toMatchObject({ session });
  expect((await f.request(url + "/next", { who: f.ben })).status).toBe(404);
  expect((await f.request(url + "/t/1/image/0", { who: f.ben })).status).toBe(404);
  const first = await f.state(f.request(url + "/next"));
  expect(first.current).toMatchObject({ prompt: "", review: { mode: "error_triage", reference: "שָׁלוֹם" } });
  const body = { revision: 0, latency_ms: 5 };
  expect((await f.request(base + "/t/1/answer", { body: { ...body, note_only: true, note: "private" } })).status).toBe(400);
  expect((await f.request(url + "/t/1/answer", { who: f.ben, body: { ...body, note_only: true, note: "private" } })).status).toBe(404);
  expect((await f.request(url + "/t/1/answer", { body: { ...body, value: 7 } })).status).toBe(400);
  expect((await f.request(url + "/t/1/answer", { body: { ...body, value: 5, flag: true } })).status).toBe(400);
  await f.state(f.request(url + "/t/1/answer", { body: { ...body, value: 5 } }));
  await f.state(f.request(url + "/t/2/answer", { body: { ...body, skip: true, note: "Skipped note" } }));
  const draft = { ...body, note_only: true, note: "Old spelling" };
  const saved = await f.state(f.request(url + "/t/3/answer", { body: draft }));
  expect(saved).toMatchObject({ completed: 2, current: { position: 3, revision: 1, review: { note: "Old spelling" } } });
  expect(await f.state(f.request(url + "/next"))).toEqual(saved);
  expect(await f.state(f.request(url + "/t/3/answer", { body: { ...draft, note: "Stale" } }))).toEqual(saved);
  const answered = await f.state(f.request(url + "/t/3/answer", {
    body: { ...body, revision: 1, value: 6, note: "Scan has the old spelling" },
  }));
  expect(answered).toMatchObject({ completed: 3, current: { position: 4 }, previous: { position: 3, revision: 2 } });
  const undone = await f.state(f.request(url + "/t/3/undo", { body: { revision: 2 } }));
  expect(undone).toMatchObject({ completed: 2, current: { position: 3, revision: 3, review: { note: "Scan has the old spelling" } } });
  await f.state(f.request(url + "/t/3/answer", { body: { ...body, revision: 3, value: 6 } }));
  await f.state(f.request(url + "/t/4/answer", { body: { ...draft, note: "Draft only" } }));
  const rows = (await env.DB.prepare(OCR_EXPORT_SQL).bind(triage).all<OcrExportRow>()).results;
  const meta = { id: triage, title: "Dev review", manifest_sha256: sha(2), trials: 4 };
  const items = [{ item_id: "l1", unit: "line" as const, sha256: sha(3), meta_json: '{"split":"dev","source_id":"dev-line-1"}' }];
  const stamp = new Date(0).toISOString();
  const exportFile = ocrReviewExport("error_triage", meta, rows, items, stamp);
  expect(exportFile.counts).toEqual({ points: 0, final_letters: 0, order: 0, punctuation: 0, missing_line: 0, other: 1, reference_wrong: 1 });
  expect(exportFile.skipped).toBe(1);
  expect(exportFile.judgments).toMatchObject([{ trial_id: "dev-1", judgment: "other", note: null },
    { trial_id: "dev-3", judgment: "reference_wrong", note: "Scan has the old spelling" }]);
  expect(exportFile.notes).toMatchObject([{ position: 2, note: "Skipped note" }, { position: 3, note: "Scan has the old spelling" },
    { position: 4, note: "Draft only" }]);
  expect(devReferenceCorrections(meta, rows, items, stamp).corrections).toEqual([{
    source_id: "dev-line-1", crop_sha256: sha(3), trial_id: "dev-3", position: 3,
    reading: "", reference: "שָׁלוֹם", note: "Scan has the old spelling",
  }]);
  expect(() => devReferenceCorrections(meta, rows, [], stamp)).toThrow("DEV provenance");
});

it("draft check: right, wrong with a typed fix, or HeOCR right; a fix only goes with wrong and is kept over a note", async () => {
  const f = await fixture();
  const round = "draft-check-fixture";
  const url = `/api/hw-rating/s/${round}`;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO hw_rating_sessions (id,title,manifest_sha256,status,trials,imported_at,mode,notes_enabled)
      VALUES (?1,'Draft check',?2,'open',4,'2026-12-13','draft_check',1)`).bind(round, sha(4)),
    ...[["", "אבג דה"], ["אבנ דה", "אבג דה"], ["וזח", "וזה"], ["טי", "כל"]].map(([reading, draft], i) => env.DB.prepare(`INSERT INTO hw_rating_trials
      (session_id,position,trial_id,kind,unit,item_a,prompt,reference_text)
      VALUES (?1,?2,?3,'score','line','l1',?4,?5)`).bind(round, i + 1, `line-${i + 1}`, reading, draft)),
  ]);
  const first = await f.state(f.request(url + "/next"));
  expect(first.current).toMatchObject({ prompt: "", review: { mode: "draft_check", reference: "אבג דה", fix: null } });
  const body = { revision: 0, latency_ms: 5 };
  // A fix goes only with "wrong" (1), and only in a draft check.
  expect((await f.request(url + "/t/1/answer", { body: { ...body, value: 0, fix: "אבג" } })).status).toBe(400);
  expect((await f.request(url + "/t/1/answer", { body: { ...body, value: 1, fix: "x".repeat(301) } })).status).toBe(400);
  expect((await f.request(url + "/t/1/answer", { body: { ...body, value: 3 } })).status).toBe(400);
  expect((await f.request(base + "/t/1/answer", { body: { ...body, value: 1, fix: "א" } })).status).toBe(400);
  await f.state(f.request(url + "/t/1/answer", { body: { ...body, value: 0 } }));
  const kept = await f.state(f.request(url + "/t/2/answer", { body: { ...body, note_only: true, note: "faded" } }));
  expect(kept.current).toMatchObject({ position: 2, revision: 1, review: { note: "faded", fix: null } });
  const fixed = await f.state(f.request(url + "/t/2/answer", { body: { ...body, revision: 1, value: 1, fix: "  אבג דו  " } }));
  expect(fixed).toMatchObject({ completed: 2, current: { position: 3 } });
  const undone = await f.state(f.request(url + "/t/2/undo", { body: { revision: 2 } }));
  expect(undone.current).toMatchObject({ position: 2, review: { fix: null, note: "faded" } });
  await f.state(f.request(url + "/t/2/answer", { body: { ...body, revision: 3, value: 1, fix: "אבג דו" } }));
  await f.state(f.request(url + "/t/3/answer", { body: { ...body, value: 2, note: "old spelling" } }));
  await f.state(f.request(url + "/t/4/answer", { body: { ...body, value: 1 } }));
  const rows = (await env.DB.prepare(OCR_EXPORT_SQL).bind(round).all<OcrExportRow>()).results;
  const meta = { id: round, title: "Draft check", manifest_sha256: sha(4), trials: 4 };
  const items = [{ item_id: "l1", unit: "line" as const, sha256: sha(5), meta_json: '{"split":"train","source_id":"p#1"}' }];
  const out = ocrReviewExport("draft_check", meta, rows, items, new Date(0).toISOString());
  expect(out.counts).toEqual({ correct: 1, wrong: 2, reference_wrong: 1 });
  expect(out.judgments).toMatchObject([
    { trial_id: "line-1", judgment: "correct", fix: null },
    { trial_id: "line-2", judgment: "wrong", fix: "אבג דו", note: "faded" },
    { trial_id: "line-3", judgment: "reference_wrong", fix: null, note: "old spelling" },
    { trial_id: "line-4", judgment: "wrong", fix: null },
  ]);
});

it("pointed comparison: ours, Dicta, both wrong with a typed fix, or unsure; a fix goes only with both wrong", async () => {
  const f = await fixture();
  const round = "pointed-compare-fixture";
  const url = `/api/hw-rating/s/${round}`;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO hw_rating_sessions (id,title,manifest_sha256,status,trials,imported_at,mode,notes_enabled)
      VALUES (?1,'Pointed comparison',?2,'open',4,'2026-12-13','pointed_compare',1)`).bind(round, sha(6)),
    ...[["שָׁלוֹם", "שְׁלוֹם"], ["דָּבָר", "דְּבַר"], ["סֵפֶר", "סְפַר"], ["עִיר", "עִירָ"]].map(([ours, dicta], i) => env.DB.prepare(
      `INSERT INTO hw_rating_trials (session_id,position,trial_id,kind,unit,item_a,prompt,reference_text)
      VALUES (?1,?2,?3,'score','line','l1',?4,?5)`).bind(round, i + 1, `pc-${i + 1}`, ours, dicta)),
  ]);
  const first = await f.state(f.request(url + "/next"));
  expect(first.current).toMatchObject({ prompt: "שָׁלוֹם", review: { mode: "pointed_compare", reference: "שְׁלוֹם", fix: null } });
  const body = { revision: 0, latency_ms: 5 };
  expect((await f.request(url + "/t/1/answer", { body: { ...body, value: 0, fix: "שָׁלֹום" } })).status).toBe(400);
  expect((await f.request(url + "/t/1/answer", { body: { ...body, value: 4 } })).status).toBe(400);
  await f.state(f.request(url + "/t/1/answer", { body: { ...body, value: 0 } }));
  await f.state(f.request(url + "/t/2/answer", { body: { ...body, value: 1, note: "construct state" } }));
  await f.state(f.request(url + "/t/3/answer", { body: { ...body, value: 2, fix: " סֵפֶר " } }));
  await f.state(f.request(url + "/t/4/answer", { body: { ...body, value: 3 } }));
  const rows = (await env.DB.prepare(OCR_EXPORT_SQL).bind(round).all<OcrExportRow>()).results;
  const meta = { id: round, title: "Pointed comparison", manifest_sha256: sha(6), trials: 4 };
  const items = [{ item_id: "l1", unit: "line" as const, sha256: sha(7), meta_json: '{"split":"train","source_id":"pd#1"}' }];
  const out = ocrReviewExport("pointed_compare", meta, rows, items, new Date(0).toISOString());
  expect(out.counts).toEqual({ ours: 1, dicta: 1, both_wrong: 1, unsure: 1 });
  expect(out.judgments).toMatchObject([
    { trial_id: "pc-1", judgment: "ours", fix: null },
    { trial_id: "pc-2", judgment: "dicta", fix: null, note: "construct state" },
    { trial_id: "pc-3", judgment: "both_wrong", fix: "סֵפֶר" },
    { trial_id: "pc-4", judgment: "unsure", fix: null },
  ]);
});

it("a round invite gives its volunteers batches of that OCR-review round only; general raters never get it", async () => {
  const f = await fixture();
  const round = "pointed-compare-cohort";
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO hw_rating_sessions (id,title,manifest_sha256,status,trials,imported_at,mode,notes_enabled)
      VALUES (?1,'Pointed comparison',?2,'open',2,'2026-12-14','pointed_compare',1)`).bind(round, sha(8)),
    ...[1, 2].map((i) => env.DB.prepare(`INSERT INTO hw_rating_trials (session_id,position,trial_id,kind,unit,item_a,prompt,reference_text)
      VALUES (?1,?2,?3,'score','line','l1','שָׁלוֹם','שְׁלוֹם')`).bind(round, i, `pcc-${i}`)),
  ]);
  expect((await f.request("/api/hw-rating/invites", { body: { session: session } })).status).toBe(400);
  expect((await f.request("/api/hw-rating/invites", { body: { session: "missing" } })).status).toBe(400);
  const roundInvite = await (await f.request("/api/hw-rating/invites", { body: { session: round } })).json<{ url: string }>();
  const general = await (await f.request("/api/hw-rating/invites", { body: {} })).json<{ url: string }>();
  const volunteer = new Client();
  await volunteer.signIn("hw-volunteer");
  await volunteer.acceptTerms();
  expect((await f.request("/api/hw-rating/join", { who: volunteer, body: { code: roundInvite.url.split("#hw/join/")[1]! } })).status).toBe(200);
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code: general.url.split("#hw/join/")[1]! } })).status).toBe(200);
  // The volunteer gets the round, never the handwriting round; the general rater never gets the comparison round.
  expect(await f.batch(volunteer)).toMatchObject({ session: round, total: 2, completed: 0 });
  expect(await f.batch(f.ben)).toMatchObject({ session });
  expect((await f.request(`/api/hw-rating/s/${round}/next`, { who: f.ben })).status).toBe(404);
  const url = `/api/hw-rating/s/${round}`;
  const first = await f.state(f.request(url + "/next", { who: volunteer }));
  expect(first.current).toMatchObject({ prompt: "שָׁלוֹם", review: { mode: "pointed_compare", reference: "שְׁלוֹם" } });
  await f.state(f.request(url + "/t/1/answer", { who: volunteer, body: { revision: 0, latency_ms: 4, value: 2, fix: "שָׁלֹום" } }));
  await f.state(f.request(url + "/t/2/answer", { who: volunteer, body: { revision: 0, latency_ms: 4, value: 0 } }));
  expect(await f.batch(volunteer)).toMatchObject({ session: null });
  // A general rater who also joins with the round invite is added to that round (its batches come after their open one).
  expect((await f.request("/api/hw-rating/join", { who: f.ben, body: { code: roundInvite.url.split("#hw/join/")[1]! } })).status).toBe(200);
  expect(await env.DB.prepare("SELECT session_id FROM hw_rater_rounds WHERE reviewer_id=?1").bind(f.benId).all())
    .toMatchObject({ results: [{ session_id: round }] });
});
