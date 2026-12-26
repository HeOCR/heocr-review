import { describe, expect, it } from "vitest";
import { MAX_BODY_BYTES, MAX_PAGE_BODY_BYTES, readJson } from "../../src/worker/http";

describe("readJson body cap", () => {
  const req = (bytes: number) =>
    new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ t: "א".repeat(bytes / 2) }) });
  it("keeps 16 KB by default, and takes a whole page's lines where asked (decisions)", async () => {
    await expect(readJson(req(MAX_BODY_BYTES + 100))).rejects.toMatchObject({ status: 413 });
    await expect(readJson(req(64 * 1024), MAX_PAGE_BODY_BYTES)).resolves.toHaveProperty("t");
    await expect(readJson(req(MAX_PAGE_BODY_BYTES + 100), MAX_PAGE_BODY_BYTES)).rejects.toMatchObject({ status: 413 });
  });
});

describe("readJson", () => {
  const body = (chunks: string[], pulled: { n: number }) => new Request("http://localhost/", { method: "POST", duplex: "half",
    headers: { "content-type": "application/json" }, body: new ReadableStream({ pull(c) {
      const next = chunks[pulled.n++];
      if (next === undefined) c.close(); else c.enqueue(new TextEncoder().encode(next));
    } }, { highWaterMark: 0 }) } as RequestInit);

  it("stops reading a body without a length once it is over the limit", async () => {
    const pulled = { n: 0 };
    await expect(readJson(body(Array.from({ length: 50 }, () => "x".repeat(100)), pulled), 250)).rejects.toMatchObject({ status: 413 });
    expect(pulled.n).toBeLessThan(6);
  });

  it("reads a small body in pieces, and an empty one as an empty object", async () => {
    expect(await readJson(body(['{"a":"ש', 'לום"}'], { n: 0 }))).toEqual({ a: "שלום" });
    expect(await readJson(new Request("http://localhost/", { method: "POST", headers: { "content-type": "application/json" } }))).toEqual({});
    await expect(readJson(body(["{"], { n: 0 }))).rejects.toMatchObject({ status: 400 });
  });
});
