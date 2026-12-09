import { describe, expect, it } from "vitest";
import { dimensions, importSql, repeatsOf, type PreparedImage } from "../../scripts/import-hw-rating";
import { cellIndex } from "../../src/shared/hw_rating";
import { buildOrder, hwExportLines, parseRound, type HwExportRow } from "../../src/tasks/hw_rating/schema";

const sha = (n: number) => n.toString(16).padStart(64, "0");
const round = (): Record<string, unknown> & { tasks: Record<string, unknown>[] } => ({
  round: "hw-r04", created: "2026-12-09", manifest_sha256: "abc123",
  tasks: [
    { id: "p-0001", type: "pair", a: "img/p-0001-a.png", b: "img/p-0001-b.png", text: "שורת יעד", question: "realism" },
    { id: "l-0001", type: "line", image: "img/l-0001.png", text: "שורת יעד", anchor: "real" },
    { id: "s-0001", type: "sheet", image: "img/s-0001.png", cells: 27, grid: [9, 3], labels: "אבגדהוזחטיכךלמםנןסעפףצץקרשת" },
  ],
});

describe("round.json", () => {
  it("accepts heocr-hw's example and keeps the other fields as metadata", () => {
    const r = parseRound(round());
    expect(r).toMatchObject({ round: "hw-r04", title: "hw-r04", manifest_sha256: "abc123" });
    expect(r.images).toEqual(["img/p-0001-a.png", "img/p-0001-b.png", "img/l-0001.png", "img/s-0001.png"]);
    expect(r.tasks[0]).toMatchObject({ type: "pair", a: "img/p-0001-a.png", b: "img/p-0001-b.png", meta: { question: "realism" } });
    expect(r.tasks[1]).toMatchObject({ type: "line", a: "img/l-0001.png", b: null, meta: { anchor: "real" } });
    expect(r.tasks[2]!.sheet).toMatchObject({ cells: 27, cols: 9, rows: 3, order: "rtl" });
    expect(r.tasks[2]!.sheet!.labels).toHaveLength(27);
  });

  it("names every problem", () => {
    const r = round();
    r.tasks.push({ id: "p-0001", type: "pair", a: "img/x.png", b: "img/x.png" });
    r.tasks.push({ id: "bad-path", type: "line", image: "../secret.png" });
    r.tasks.push({ id: "bad-grid", type: "sheet", image: "img/s.png", cells: 27, grid: [4, 3], labels: "אבג" });
    r.tasks.push({ id: "bad-labels", type: "sheet", image: "img/s.png", cells: 3, grid: [3, 1], labels: "אב" });
    r.tasks.push({ id: "odd", type: "word", image: "img/w.png" });
    const message = (() => { try { parseRound(r); return ""; } catch (e) { return (e as Error).message; } })();
    for (const text of ["id p-0001 is repeated", "a pair needs two different images", "bad-path: image must be a relative",
      "bad-grid: grid must be", "bad-labels: labels must give one label per cell", "odd: type must be"]) expect(message).toContain(text);
  });
});

describe("order and repeats", () => {
  it("shuffles every task once and puts each repeat after its original", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    const trials = [...Array.from({ length: 40 }, (_, i) => ({ position: i + 1, repeatOf: null })),
      { position: 41, repeatOf: 3 }, { position: 42, repeatOf: 40 }];
    for (let k = 0; k < 20; k++) {
      const order = buildOrder(trials, rand);
      expect([...order].sort((a, b) => a - b)).toEqual(trials.map((t) => t.position));
      expect(order.indexOf(41)).toBeGreaterThan(order.indexOf(3) + 1);
      expect(order.indexOf(42)).toBeGreaterThan(order.indexOf(40) + 1);
    }
  });

  it("repeats about 5% of the tasks, the same ones on a re-run", () => {
    const r = round();
    r.tasks = Array.from({ length: 200 }, (_, i) => ({ id: `l-${i}`, type: "line", image: `img/l-${i}.png` }));
    const parsed = parseRound(r);
    const picked = repeatsOf(parsed, sha(5), 0.05);
    expect(picked).toHaveLength(10);
    expect(repeatsOf(parsed, sha(5), 0.05)).toEqual(picked);
    expect(repeatsOf(parseRound(round()), sha(5), 0.05)).toEqual([]);
  });

  it("writes the tasks then the hidden repeats", () => {
    const r = parseRound(round());
    const images: PreparedImage[] = r.images.map((path, i) => ({ path, file: "", key: `hw-rating/hw-r04/${sha(i)}.png`,
      contentType: "image/png", sha256: sha(i), width: 10, height: 10 }));
    const sql = importSql(r, sha(9), images, ["l-0001"], "staged", "2026-12-09T00:00:00Z");
    expect(sql[0]).toContain("'staged',4,");
    const trials = sql.filter((s) => s.startsWith("INSERT INTO hw_rating_trials"));
    expect(trials).toHaveLength(4);
    expect(trials[3]).toContain("'hw-r04',4,'l-0001',1,'line'");
    expect(trials[2]).toContain(`'["א","ב"`);
  });
});

describe("images and cells", () => {
  it("reads PNG, JPEG and WebP sizes and refuses other bytes", () => {
    const png = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    png.writeUInt32BE(640, 16); png.writeUInt32BE(80, 20);
    expect(dimensions(png, "image/png")).toEqual({ width: 640, height: 80 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x50, 0x02, 0x80, 0, 0, 0]);
    expect(dimensions(jpeg, "image/jpeg")).toEqual({ width: 640, height: 80 });
    const webp = Buffer.alloc(30);
    webp.write("RIFF", 0, "latin1"); webp.write("WEBPVP8X", 8, "latin1"); webp.writeUIntLE(639, 24, 3); webp.writeUIntLE(79, 27, 3);
    expect(dimensions(webp, "image/webp")).toEqual({ width: 640, height: 80 });
    expect(dimensions(png, "image/jpeg")).toBeNull();
  });

  it("counts sheet cells from the top right by default", () => {
    expect(cellIndex({ cols: 9, order: "rtl" }, 0, 8)).toBe(0);
    expect(cellIndex({ cols: 9, order: "rtl" }, 1, 0)).toBe(17);
    expect(cellIndex({ cols: 9, order: "ltr" }, 1, 0)).toBe(9);
  });
});

describe("JSONL export", () => {
  it("writes heocr-hw's row shapes", () => {
    const base: HwExportRow = { task_id: "p-0001", repeat: 0, type: "pair", meta_json: "{}", rater_id: "rv_00000001", choice: 1, readable: null,
      realism: null, bad_cells: null, skipped: 0, broken: 0, swapped: 1, changed: 0, latency_ms: 2840, answered_at: Date.UTC(2026, 11, 9, 18, 2, 11, 345) };
    const lines = hwExportLines({ id: "hw-r04", round_sha256: sha(9), manifest_sha256: "abc123" }, [
      base,
      { ...base, task_id: "l-0001", type: "line", meta_json: '{"anchor":"real"}', choice: null, swapped: 0, readable: 1, realism: 4 },
      { ...base, task_id: "s-0001", type: "sheet", choice: null, swapped: 0, realism: 3, bad_cells: "[4,17]", changed: 2 },
      { ...base, repeat: 1, choice: null, skipped: 1, broken: 1, swapped: 0 },
    ]).map((l) => JSON.parse(l));
    expect(lines[0]).toEqual({ round: "hw-r04", task: "p-0001", type: "pair", rater: "rv_00000001", ms: 2840, ts: "2026-12-09T18:02:11Z",
      changed: 0, answer: "B", shown_left: "b", manifest_sha256: "abc123", round_sha256: sha(9) });
    expect(lines[1]).toMatchObject({ type: "line", correct: true, realism: 4, anchor: "real" });
    expect(lines[2]).toMatchObject({ type: "sheet", realism: 3, bad_cells: [4, 17], changed: 2 });
    expect(lines[3]).toMatchObject({ repeat: true, skipped: true, broken: true, answer: null, shown_left: "a" });
  });
});
