// The private open-leaderboard page. The page here is invented.
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { handle } from "../../src/worker/index";
import { BOARD_KEY } from "../../src/worker/private-board";
import { Client } from "./helpers";

const exec = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const page = '<!doctype html><html><head><style>td{color:red}</style></head><body><table><tr><td>Reader A</td><td>1.0%</td></tr></table><script>void 0</script></body></html>';

it("serves the board only to the restricted reviewer; everyone else, signed out included, gets 404", async () => {
  const owner = new Client(), peer = new Client();
  const ownerId = await owner.signIn("board-owner");
  await peer.signIn("board-peer");
  await owner.acceptTerms();
  await peer.acceptTerms();
  await env.RESTRICTED_REFERENCE_MEDIA!.put(BOARD_KEY("he"), page);
  const settings = { RESTRICTED_REFERENCE_REVIEWER_ID: ownerId };
  const get = (path: string, who: Client | null, over: Record<string, string | undefined> = {}) =>
    handle(new Request(`http://localhost${path}`, { headers: { cookie: who?.cookie ?? "" } }), { ...env, ...settings, ...over }, exec);
  for (const who of [null, peer]) {
    const res = await get("/api/private-board/he", who);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("Reader A");
  }
  expect((await get("/api/private-board/he", owner, { RESTRICTED_REFERENCE_REVIEWER_ID: "rv_00000000" })).status).toBe(404);
  expect((await get("/api/private-board/en", owner)).status).toBe(404);   // no page uploaded for English
  expect((await get("/api/private-board/v3", owner)).status).toBe(404);   // not a board page
  await env.RESTRICTED_REFERENCE_MEDIA!.put(BOARD_KEY("v2"), page);
  expect((await get("/api/private-board/v2", owner)).status).toBe(200);
  for (const who of [null, peer]) expect((await get("/api/private-board/v2", who)).status).toBe(404);
  expect((await get("/api/private-board/xx", owner)).status).toBe(404);
  const res = await get("/api/private-board/he", owner);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const nonce = /script-src 'nonce-([0-9a-f]{32})'/.exec(res.headers.get("content-security-policy") ?? "")?.[1];
  expect(nonce).toBeTruthy();
  const body = await res.text();
  expect(body).toContain("Reader A");
  expect(body).toContain(`<script nonce="${nonce}">`);
  expect(body).toContain(`<style nonce="${nonce}">`);
});
