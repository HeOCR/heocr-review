import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import type { BatchSummary, MeResponse } from "../../src/shared/api";
import { handle } from "../../src/worker/index";
import { Client } from "./helpers";

const exec = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

it("with RATERS_HW_ONLY, a non-admin gets no review batches and no batch by link; the admin keeps them", async () => {
  const admin = new Client();
  const adminId = await admin.signIn("hw-only-admin");
  await admin.acceptTerms();
  const rater = new Client();
  await rater.signIn("hw-only-rater");
  await rater.acceptTerms();
  const call = (who: Client, path: string, on = "1") =>
    handle(new Request("http://localhost" + path, { headers: { cookie: who.cookie, origin: "http://localhost" } }),
      { ...env, RATERS_HW_ONLY: on, ADMIN_REVIEWER_IDS: adminId }, exec);

  const all = (await (await call(admin, "/api/batches")).json<{ batches: BatchSummary[] }>()).batches;
  expect(all.length).toBeGreaterThan(0);
  expect((await (await call(admin, "/api/me")).json<MeResponse>()).hwOnly).toBeUndefined();

  expect(await (await call(rater, "/api/batches")).json()).toEqual({ batches: [] });
  expect((await (await call(rater, "/api/me")).json<MeResponse>()).hwOnly).toBe(true);
  expect((await call(rater, `/api/batches/${encodeURIComponent(all[0]!.id)}/next`)).status).toBe(404);

  // Off: the same rater sees the batches again.
  expect((await (await call(rater, "/api/batches", "0")).json<{ batches: BatchSummary[] }>()).batches.length).toBeGreaterThan(0);
  expect((await (await call(rater, "/api/me", "0")).json<MeResponse>()).hwOnly).toBeUndefined();
});
