import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import type { PaintStroke } from "../../src/shared/hw-paint";
import type { HwQueue } from "../../src/shared/hw_rating";
import { PAINT_EXPORT_SQL, paintExportEntry, type PaintExportRow } from "../../src/tasks/hw_rating/paint-export";
import { hex } from "../../src/worker/crypto";
import { handle } from "../../src/worker/index";
import { paintPng } from "../../src/worker/paint-png";
import { Client } from "./helpers";

const id = "paint-fixture";
const base = `/api/hw-rating/s/${id}`;
const sha = (n: number) => n.toString(16).padStart(64, "0");
const exec = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

async function fixture() {
  const owner = new Client(), peer = new Client();
  const ownerId = await owner.signIn("paint-owner"), peerId = await peer.signIn("paint-peer");
  await owner.acceptTerms();
  await peer.acceptTerms();
  const bucket = env.RESTRICTED_REFERENCE_MEDIA!;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO hw_rating_sessions (id,title,manifest_sha256,status,trials,imported_at,mode,paint_reviewer_id,paint_cohort_sha256)
      VALUES (?1,'Paint Fixture',?2,'open',3,'2026-12-11','paint',?3,?4)`).bind(id, sha(1), ownerId, sha(2)),
    ...[1, 2, 3].flatMap(n => [
      env.DB.prepare(`INSERT INTO hw_rating_items VALUES (?1,?2,'line',?3,'image/png',?4,?5)`)
        .bind(id, `line-${n}`, `crop/${n}`, sha(n + 10), JSON.stringify({ width: 7, height: 4, generation: "gen6", split: "train", synthetic: true })),
      env.DB.prepare(`INSERT INTO hw_rating_trials (session_id,position,trial_id,kind,unit,item_a,item_b,prompt,reference_text) VALUES (?1,?2,?3,'score','line',?3,NULL,NULL,?4)`)
        .bind(id, n, `line-${n}`, n === 1 ? "שורה מומצאת לבדיקה" : null),
    ]),
  ]);
  await bucket.put("crop/1", await paintPng(7, 4, new Uint8Array(28)));
  const request = (path: string, who: Client | null, body?: unknown, origin = "http://localhost") => handle(new Request(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
    headers: { cookie: who?.cookie ?? "", origin, "content-type": "application/json" },
  }), { ...env, HW_RATING_ENABLED: "1", ADMIN_REVIEWER_IDS: `${ownerId},${peerId}` }, exec);
  return { owner, peer, request, bucket };
}

async function pixels(png: ArrayBuffer) {
  const view = new DataView(png);
  expect([view.getUint32(16), view.getUint32(20), view.getUint8(24), view.getUint8(25)]).toEqual([7, 4, 2, 0]);
  expect(new TextDecoder().decode(png.slice(37, 41))).toBe("IDAT");
  const input = png.slice(41, 41 + view.getUint32(33));
  const rows = new Uint8Array(await new Response(new Blob([input]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  expect(rows).toHaveLength(12);
  return Array.from({ length: 4 }, (_, y) => {
    expect(rows[y * 3]).toBe(0);
    return Array.from({ length: 7 }, (_, x) => (rows[y * 3 + 1 + (x >> 2)]! >> (6 - 2 * (x & 3))) & 3);
  });
}

it("allows only the assigned admin and round-trips native masks, clean items and skips", async () => {
  const { owner, peer, request, bucket } = await fixture();
  expect((await request(base + "/next", null)).status).toBe(401);
  for (const path of ["/next", "/t/1/image/0"]) expect((await request(base + path, peer)).status).toBe(404);
  expect((await request(base + "/t/1/answer", peer, { outcome: "clean", revision: 0 })).status).toBe(404);
  expect((await request(base + "/status", peer, { status: "closed" })).status).toBe(404);
  expect(await (await request("/api/hw-rating", peer)).json()).toMatchObject({ sessions: [] });
  expect(await (await request("/api/hw-rating", owner)).json()).toMatchObject({ sessions: [{ id }] });
  expect(await (await request(base + "/next", owner)).json<HwQueue>()).toMatchObject({ total: 3, completed: 0,
    current: { position: 1, paint: { width: 7, height: 4, text: "שורה מומצאת לבדיקה" }, images: [base + "/t/1/image/0"] } });
  expect((await request(base + "/t/1/image/0", owner)).headers.get("cache-control")).toBe("private, no-store");
  expect((await request(base + "/t/1/answer", owner, { outcome: "clean", revision: 0 }, "https://elsewhere.invalid")).status).toBe(403);
  expect((await request(base + "/t/2/answer", owner, { outcome: "clean", revision: 0 })).status).toBe(409);
  const strokes: PaintStroke[] = [
    { tool: "extra", size: 1, points: [[0, 0], [6, 0]] },
    { tool: "missing", size: 1, points: [[5, 0], [5, 2]] },
    { tool: "erase", size: 1, points: [[3, 0]] },
  ];
  const bad = { outcome: "painted", strokes: [{ tool: "extra", size: 1, points: [[7, 0]] }], revision: 0 };
  expect((await request(base + "/t/1/answer", owner, bad)).status).toBe(400);
  const payload = { outcome: "painted", strokes, note: "  Ink gap  ", revision: 0 };
  const race = await Promise.all([request(base + "/t/1/answer", owner, payload), request(base + "/t/1/answer", owner, payload)]);
  expect(race.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await race.find(r => r.ok)!.json()).toMatchObject({ completed: 1, previous: null, current: { position: 2, paint: { text: null } } });
  expect((await bucket.list({ prefix: `hw-paint/${id}/` })).objects).toHaveLength(1);
  expect((await request(base + "/t/1/undo", owner, { revision: 1 })).status).toBe(404);
  expect((await request(base + "/t/2/answer", owner, { outcome: "clean", revision: 0, note: "Explicitly clean" })).status).toBe(200);
  const skipped = await request(base + "/t/3/answer", owner, { outcome: "skip", revision: 0 });
  expect(await skipped.json()).toMatchObject({ completed: 3, current: null });
  const rows = (await env.DB.prepare(PAINT_EXPORT_SQL).bind(id).all<PaintExportRow>()).results;
  expect(rows).toHaveLength(2);
  expect((await bucket.list({ prefix: `hw-paint/${id}/` })).objects).toHaveLength(2);
  const painted = paintExportEntry(rows[0]!, id);
  const clean = paintExportEntry(rows[1]!, id);
  expect(painted).toMatchObject({ status: "painted", mask: `masks/${sha(11)}.png`, strokes, note: "Ink gap" });
  expect(clean).toMatchObject({ status: "clean", mask: `masks/${sha(12)}.png`, strokes: [], note: "Explicitly clean" });
  const saved = await (await bucket.get(rows[0]!.paint_mask_key))!.arrayBuffer();
  const blank = await (await bucket.get(rows[1]!.paint_mask_key))!.arrayBuffer();
  expect(hex(await crypto.subtle.digest("SHA-256", saved))).toBe(painted.mask_sha256);
  expect(await pixels(saved)).toEqual([[1, 1, 1, 0, 1, 2, 1], [0, 0, 0, 0, 0, 2, 0], [0, 0, 0, 0, 0, 2, 0], [0, 0, 0, 0, 0, 0, 0]]);
  expect(await pixels(blank)).toEqual(Array.from({ length: 4 }, () => new Array<number>(7).fill(0)));
});
