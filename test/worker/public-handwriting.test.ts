import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { photoFixture } from "../fixtures/ph1/photos";
import { handle } from "../../src/worker/index";
import { hash } from "../../src/worker/contributor/config";
import { publicHwMaintenance } from "../../src/worker/public-handwriting";
import { sanitizePhoto } from "../../src/worker/ph1/photo";
import { ASSENT_SHA, LINE_SHA, copy, cleanKey, coverKey, linesKey, pdfKey, sheetKey, splitForHash, splitInput } from "../../src/shared/public-handwriting";
import type { Env } from "../../src/worker/env";

const origin = "https://review.heocr.org";
const exec = {} as ExecutionContext;
const primary = "heocr_hw3_primary_" + "p".repeat(43);
const audit = "heocr_hw3_audit_" + "a".repeat(43);
const intake = "heocr_hw3_intake_" + "i".repeat(43);
const attempt = "1".repeat(32);
const pdf = new TextEncoder().encode("%PDF-1.7\nSynthetic test packet\n%%EOF");
const given = JSON.stringify(["Invented prompts for a route test"]);
let cfg: Env;

beforeEach(async () => {
  cfg = { ...env, ENVIRONMENT: "production", PUBLIC_HW_ENABLED: "1", PUBLIC_HW_ISSUING: "1",
    PUBLIC_HW_KEY: "fixture-key-used-only-in-local-public-hw-tests",
    PUBLIC_HW_PRIMARY_SHA256: await hash(primary), PUBLIC_HW_AUDIT_SHA256: await hash(audit), PUBLIC_HW_INTAKE_SHA256: await hash(intake) };
  await cfg.DB.batch(["public_hw_slots", "public_hw_daily", "public_hw_prompt_hashes", "public_hw_codes"]
    .map(name => cfg.DB.prepare("DELETE FROM " + name)));
  for (const bucket of [cfg.PUBLIC_HW_COVERS!, cfg.PUBLIC_HW_STAGING!]) {
    const found = await bucket.list();
    await bucket.delete(found.objects.map(obj => obj.key));
  }
  for (const n of [1, 2, 3]) await cfg.DB.prepare(`INSERT INTO public_hw_codes(n,split,pdf_sha,lines_sha,issue_order)
    VALUES(?,?,?,?,?)`).bind(n, splitForHash(await hash(splitInput(n))), await hash(new Uint8Array(pdf)), await hash(given), n).run();
  await cfg.PUBLIC_HW_STAGING!.put(pdfKey("HW0001"), pdf);
  await cfg.PUBLIC_HW_STAGING!.put(linesKey("HW0001"), given);
});

const call = (path: string, options: RequestInit = {}, overrides: Partial<Env> = {}) =>
  handle(new Request(origin + path, { ...options, headers: { origin, "CF-Connecting-IP": "192.0.2.17", ...options.headers } }),
    { ...cfg, ...overrides }, exec);
const issue = (ip = "192.0.2.17", nonce = attempt) => call("/api/write/issue", { method: "POST",
  headers: { "CF-Connecting-IP": ip, "x-hw-attempt": nonce } });
const operator = (action: string, token: string, options: RequestInit = {}) =>
  call("/api/write/operator/" + action, { ...options, headers: { authorization: "Bearer " + token, ...options.headers } });
const decision = (token: string, verdict: string, reason?: string) => operator("HW0001/decision", token, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: verdict, reason }),
});
const upload = (slot: string, body: Uint8Array, token: string) => call("/api/write/upload/" + slot, { method: "POST",
  headers: { "content-type": "application/octet-stream", "x-hw-code": token }, body });
async function issueAndUpload() {
  const { token } = await (await issue()).json() as { token: string };
  expect((await upload("cover", photoFixture("jpg"), token)).status).toBe(201);
  expect((await upload("sheet", photoFixture("png"), token)).status).toBe(201);
  return token;
}

it("keeps the public flow behind the flag and displays the amendment 10B text on both pages", async () => {
  expect(await hash(copy.assent)).toBe(ASSENT_SHA);
  expect(await hash(copy.consentLine)).toBe(LINE_SHA);
  for (const path of ["/write", "/write/upload", "/write/public-hw.js"]) {
    expect((await call(path, {}, { PUBLIC_HW_ENABLED: undefined })).status).toBe(404);
  }
  for (const path of ["/write", "/write/upload"]) {
    const page = await (await call(path)).text();
    expect(page).toContain(copy.assent);
    expect(page).toContain(copy.irreversible);
  }
  expect((await call("/api/config", { headers: { authorization: "Bearer " + primary } })).status).toBe(404);
});

it("issues codes atomically, keeps retry idempotent and refuses a different visitor on the same IP", async () => {
  const responses = await Promise.all([issue(), issue(), issue("192.0.2.18")]);
  const rows = await Promise.all(responses.map(res => res.json<{ code: string; token: string }>()));
  expect(rows[0]).toEqual(rows[1]);
  expect(new Set([rows[0]?.code, rows[2]?.code])).toEqual(new Set(["HW0001", "HW0002"]));
  const first = rows.find(row => row.code === "HW0001")!;
  expect((await issue("192.0.2.17", "2".repeat(32))).status).toBe(429);
  expect((await call("/api/write/pdf", { headers: { "x-hw-code": first.token } })).status).toBe(200);
  expect((await call("/api/write/pdf", { headers: { "x-hw-code": "HW0001." + "x".repeat(22) } })).status).toBe(400);
});

it("issues a batch's TRAIN codes before its DEV codes, skips a pulled code and pauses at a gap", async () => {
  await cfg.DB.prepare("DELETE FROM public_hw_codes").run();
  // [n, split, issue order, pulled]: HW0002 is a DEV code ordered after the TRAIN code HW0003; HW0004 is pulled.
  for (const [n, split, order, pulled] of [[1, "train", 1, null], [2, "dev", 3, null], [3, "train", 2, null],
    [4, "dev", 4, 1], [5, "dev", 5, null]] as const) {
    await cfg.DB.prepare(`INSERT INTO public_hw_codes(n,split,pdf_sha,lines_sha,issue_order,pulled_at)
      VALUES(?,?,'','',?,?)`).bind(n, split, order, pulled).run();
  }
  const codes = [];
  for (const ip of ["192.0.2.41", "192.0.2.42", "192.0.2.43", "192.0.2.44"]) {
    codes.push((await (await issue(ip)).json<{ code: string }>()).code);
  }
  expect(codes).toEqual(["HW0001", "HW0003", "HW0002", "HW0005"]);
  expect(await (await issue("192.0.2.45")).json()).toMatchObject({ error: "batch_full" });
  await cfg.DB.prepare("INSERT INTO public_hw_codes(n,split,pdf_sha,lines_sha,issue_order) VALUES(6,'train','','',7)").run();
  expect(await (await call("/api/write/availability")).json()).toEqual({ issuing: true, full: false });
  expect(await (await issue("192.0.2.46")).json()).toMatchObject({ error: "issue_closed" });
});

it("says the batch is full once every code is issued, and reports availability without exposing codes", async () => {
  const before = await (await call("/api/write/availability")).json();
  expect(before).toEqual({ issuing: true, full: false });
  for (const ip of ["192.0.2.31", "192.0.2.32", "192.0.2.33"]) expect((await issue(ip)).status).toBe(200);
  expect(await (await call("/api/write/availability")).json()).toEqual({ issuing: true, full: true });
  const late = await issue("192.0.2.34");
  expect(late.status).toBe(503);
  expect(await late.json()).toMatchObject({ error: "batch_full" });
  expect(await (await call("/api/write/availability", {}, { PUBLIC_HW_ISSUING: undefined })).json())
    .toEqual({ issuing: false, full: true });
  expect((await issue("192.0.2.35", "3".repeat(32))).status).toBe(503);
  const script = await (await call("/write/public-hw.js")).text();
  expect(script).toContain("batch_full");
  expect(script).toContain(JSON.stringify(copy.full).slice(1, -1));
});

it("keeps first submissions blind, strips EXIF beyond orientation, and deletes the cover before export", async () => {
  const token = await issueAndUpload();
  expect(await (await operator("queue", primary)).json()).toEqual({ covers: ["HW0001"] });
  expect((await operator("HW0001/cover", intake)).status).toBe(404);
  expect((await operator("HW0001/sheet", primary)).status).toBe(404);
  expect((await operator("HW0001/sheet", intake)).status).toBe(404);
  const stored = await cfg.PUBLIC_HW_COVERS!.get(coverKey("HW0001"));
  const original = sanitizePhoto(photoFixture("jpg"));
  expect(original.meta.make).toBeTruthy();
  expect(sanitizePhoto(new Uint8Array(await stored!.arrayBuffer())).meta.make).toBeNull();

  expect(await (await decision(primary, "accept")).json()).toEqual({ recorded: true });
  expect((await operator("HW0001/record", intake)).status).toBe(404);
  expect(await (await operator("queue", audit)).json()).toEqual({ covers: ["HW0001"] });
  expect((await operator("HW0001/cover", audit)).status).toBe(200);
  expect(await (await decision(audit, "accept")).json()).toEqual({ recorded: true });
  expect(await cfg.PUBLIC_HW_COVERS!.head(coverKey("HW0001"))).toBeNull();
  expect((await operator("HW0001/cover", audit)).status).toBe(404);
  expect((await operator("HW0001/record", intake)).status).toBe(200);
  expect((await operator("HW0001/clean", intake)).status).toBe(404);
  expect((await upload("cover", photoFixture("jpg"), token)).status).toBe(400);

  expect((await operator("HW0001/clean", intake, { method: "PUT", body: photoFixture("jpg"),
    headers: { "content-type": "application/octet-stream" } })).status).toBe(200);
  expect(await cfg.PUBLIC_HW_STAGING!.head(sheetKey("HW0001"))).toBeNull();
  expect((await operator("HW0001/clean", intake)).status).toBe(200);
  expect((await operator("HW0001/withdraw", intake, { method: "POST" })).status).toBe(200);
  expect(await cfg.PUBLIC_HW_STAGING!.head(cleanKey("HW0001"))).toBeNull();
  expect((await operator("HW0001/record", intake)).status).toBe(404);
});

it("holds audit disagreements and stops issuance at six disagreements within the first 100 pairs", async () => {
  await issueAndUpload();
  await decision(audit, "reject", "wrong_wording");
  await decision(primary, "accept");
  const row = await cfg.DB.prepare("SELECT outcome FROM public_hw_codes WHERE n=1").first();
  expect(row).toEqual({ outcome: "held" });
  expect(await cfg.PUBLIC_HW_COVERS!.head(coverKey("HW0001"))).toBeNull();
  expect((await operator("HW0001/sheet", intake)).status).toBe(404);
  for (let i = 2; i <= 6; i++) {
    const n = 100 + i;
    await cfg.DB.prepare(`INSERT INTO public_hw_codes(n,split,pdf_sha,lines_sha,audit_seq,primary_decision,audit_decision)
      VALUES(?,'train','','',?,'accept','reject')`).bind(n, i).run();
  }
  expect((await issue("192.0.2.19")).status).toBe(503);
});

it("erases expired covers with the public flag off and refuses incomplete consent", async () => {
  await issueAndUpload();
  await cfg.DB.prepare("UPDATE public_hw_slots SET started_at=? WHERE n=1 AND slot='cover'")
    .bind(Date.now() - 8 * 86400_000).run();
  await publicHwMaintenance({ ...cfg, PUBLIC_HW_ENABLED: undefined }, Date.now());
  expect(await cfg.PUBLIC_HW_COVERS!.head(coverKey("HW0001"))).toBeNull();
  expect((await operator("HW0001/record", intake)).status).toBe(404);
});

it("caps uploads at four per IP-day and holds a complete pair on a conflicting replacement", async () => {
  const token = await issueAndUpload();
  expect((await upload("cover", photoFixture("jpg"), token)).status).toBe(200);
  const replaced = await upload("sheet", photoFixture("jpg"), token);
  expect(replaced.status).toBe(202);
  expect(await replaced.json()).toEqual({ received: true, held: true });
  expect((await upload("sheet", photoFixture("png"), token)).status).toBe(429);
  expect((await cfg.PUBLIC_HW_COVERS!.list()).objects).toHaveLength(1);
  expect((await cfg.PUBLIC_HW_STAGING!.list({ prefix: "public-hw/sheets/" })).objects).toHaveLength(1);
  await decision(primary, "accept");
  await decision(audit, "accept");
  expect(await cfg.PUBLIC_HW_COVERS!.head(coverKey("HW0001"))).toBeNull();
  expect((await operator("HW0001/record", intake)).status).toBe(404);
});


it("renders the approved Hebrew notice on the site privacy page", async () => {
  const html = '<main><ul><li id="public-handwriting-privacy-he" hidden></li></ul></main>';
  const assets: Fetcher = {
    fetch: async () => new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }),
    connect: () => { throw new Error("Unexpected outbound connection"); },
  };
  const page = await (await call("/privacy", {}, { ASSETS: assets })).text();
  expect(page).toContain(copy.privacy);
  expect(page).toContain(copy.addressLimit);
  expect(page).toContain(copy.irreversible);
  expect(page).not.toContain('id="public-handwriting-privacy-he" hidden');
});

it("a multi-sheet code takes the cover and every sheet, then hands each sheet and its crop to intake", async () => {
  const twenty = JSON.stringify(Array.from({ length: 20 }, (_, i) => `Invented prompt ${i + 1}`));
  await cfg.DB.prepare("UPDATE public_hw_codes SET sheets=2, lines_sha=? WHERE n=1").bind(await hash(twenty)).run();
  await cfg.PUBLIC_HW_STAGING!.put(linesKey("HW0001"), twenty);
  const { token } = await (await issue()).json() as { token: string };
  expect(await (await call("/api/write/sheets", { headers: { "x-hw-code": token } })).json()).toEqual({ sheets: 2 });
  expect((await call("/api/write/sheets", { headers: { "x-hw-code": "HW0001." + "A".repeat(22) } })).status).toBe(400);
  expect((await upload("sheet/3", photoFixture("png"), token)).status).toBe(400);
  expect((await upload("cover", photoFixture("jpg"), token)).status).toBe(201);
  expect((await upload("sheet", photoFixture("png"), token)).status).toBe(201);
  // Not received until the second sheet is in.
  expect(await cfg.DB.prepare("SELECT received_at FROM public_hw_codes WHERE n=1").first("received_at")).toBeNull();
  expect(await operator("queue", primary).then((r) => r.json())).toEqual({ covers: [] });
  expect((await upload("sheet/2", photoFixture("heic"), token)).status).toBe(201);
  expect(await cfg.DB.prepare("SELECT received_at FROM public_hw_codes WHERE n=1").first("received_at")).not.toBeNull();
  expect(await cfg.PUBLIC_HW_STAGING!.head(sheetKey("HW0001", 2))).not.toBeNull();
  await decision(primary, "accept");
  await decision(audit, "accept");
  const record = await (await operator("HW0001/record", intake)).json() as { sheets: number; lines: string[]; sheet_clean_sha256: unknown[] };
  expect(record).toMatchObject({ sheets: 2, sheet_clean_sha256: [null, null] });
  expect(record.lines).toHaveLength(20);
  expect((await operator("HW0001/sheet/2", intake)).status).toBe(200);
  expect((await operator("HW0001/record/2", intake)).status).toBe(404);
  expect((await operator("HW0001/clean/2", intake)).status).toBe(404);
  expect((await operator("HW0001/clean/2", intake, { method: "PUT", body: photoFixture("jpg"),
    headers: { "content-type": "application/octet-stream" } })).status).toBe(200);
  expect(await cfg.PUBLIC_HW_STAGING!.head(sheetKey("HW0001", 2))).toBeNull();
  expect((await operator("HW0001/clean/2", intake)).status).toBe(200);
  const after = await (await operator("HW0001/record", intake)).json() as { sheet_clean_sha256: (string | null)[] };
  expect(after.sheet_clean_sha256[0]).toBeNull();
  expect(after.sheet_clean_sha256[1]).toMatch(/^[0-9a-f]{64}$/);
  // A withdrawal deletes every sheet and crop of the code.
  expect((await operator("HW0001/withdraw", intake, { method: "POST" })).status).toBe(200);
  for (const key of [sheetKey("HW0001"), sheetKey("HW0001", 2), cleanKey("HW0001", 2)]) {
    expect(await cfg.PUBLIC_HW_STAGING!.head(key)).toBeNull();
  }
});

it("a two-sheet code allows five uploads per IP-day: cover, two sheets and two retries", async () => {
  await cfg.DB.prepare("UPDATE public_hw_codes SET sheets=2 WHERE n=1").run();
  const { token } = await (await issue()).json() as { token: string };
  expect((await upload("cover", photoFixture("jpg"), token)).status).toBe(201);
  expect((await upload("sheet", photoFixture("png"), token)).status).toBe(201);
  expect((await upload("sheet/2", photoFixture("heic"), token)).status).toBe(201);
  expect((await upload("cover", photoFixture("jpg"), token)).status).toBe(200);
  expect((await upload("sheet", photoFixture("png"), token)).status).toBe(200);
  expect((await upload("sheet/2", photoFixture("heic"), token)).status).toBe(429);
});
