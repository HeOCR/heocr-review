// Reference correction: line analysis, file validation, the import and export shapes. Every text here is invented.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { imageInfo, preparePages, roundSql } from "../../scripts/import-ref-correct";
import { textReader } from "../../scripts/ref-correct-text-round";
import { analyseLine, analysePage, numberTokens, pageQueue, referenceFile, validateReader, validateRound, type ExportLine, type ReaderFile } from "../../src/shared/ref-correct";

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
// A 3×2 PNG header is enough for the import's type and size check.
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"),
  Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, 8, 2, 0, 0, 0]), Buffer.alloc(16)]);
const reader = (id: string, texts: (string | null)[], kinds: ("text" | "table")[] = texts.map(() => "text")): ReaderFile => ({
  schema: "heocr.ref_correct.reader.v1", page_id: "X01", image_sha256: sha(png), reader: { id, label: id.toUpperCase(), version: "1" },
  lines: texts.map((text, i) => ({ n: i + 1, kind: kinds[i]!, box: i === 0 ? [0, 0, 3, 1] : null, text })),
});

describe("line analysis", () => {
  it("proposes the majority, ties to the first reader, and ranks number disagreements first", () => {
    expect(analyseLine(1, "text", null, ["חלון  כחול", "חלון כחול", "חלון ירוק"])).toMatchObject({ proposed: "חלון כחול", status: "text" });
    expect(analyseLine(1, "text", null, ["אגס", "תפוח"]).proposed).toBe("אגס");
    expect(analyseLine(1, "text", null, ["סך 1,250 ש\"ח", "סך 1,280 ש\"ח"]).status).toBe("numbers");
    expect(analyseLine(1, "text", null, ["תאריך 03/04/2025", null]).status).toBe("numbers");
    expect(analyseLine(1, "text", null, ["מילה", null]).status).toBe("single");
    expect(analyseLine(1, "text", null, ["שורה", "שורה", "שורה"])).toMatchObject({ status: "agreed", spread: 0 });
    expect(analyseLine(1, "text", null, ["שורה"]).status).toBe("single");
    expect(analyseLine(1, "table", null, ["א|ב |  ג", "א | ב | ג"])).toMatchObject({ proposed: "א | ב | ג", status: "agreed" });
    expect(numberTokens("עמוד 3 מתוך 12, 1.5.2026")).toEqual(["3", "12", "1.5.2026"]);
  });

  it("requires readers to share the line count and kinds", () => {
    expect(() => analysePage([reader("a", ["א", "ב"]), reader("b", ["א"])])).toThrow(/line-aligned/);
    expect(() => analysePage([reader("a", ["א", "ב"]), reader("b", ["א", "ב"], ["text", "table"])])).toThrow(/line-aligned/);
    expect(() => analysePage([reader("a", ["א"]), reader("a", ["א"])])).toThrow(/twice/);
    const page = analysePage([reader("a", ["א", "ב 7"]), reader("b", ["א", "ב 9"])]);
    expect(page.readers.map((r) => r.id)).toEqual(["a", "b"]);
    expect(page.lines.map((l) => l.status)).toEqual(["agreed", "numbers"]);
    expect(page.lines[0]!.box).toEqual([0, 0, 3, 1]);
  });

  it("validates round and reader files", () => {
    expect(() => validateReader({ ...reader("a", ["א"]), page_id: "X02" }, "X01", sha(png))).toThrow(/page/);
    expect(() => validateReader(reader("a", ["א"]), "X01", "0".repeat(64))).toThrow(/different image/);
    expect(() => validateReader(reader("a", [""]), "X01", sha(png))).toThrow(/null/);
    expect(() => validateReader(reader("a", ["שתי\nשורות"]), "X01", sha(png))).toThrow(/one non-empty line/);
    const skipped = reader("a", ["א", "ב"]);
    skipped.lines[1]!.n = 3;
    expect(() => validateReader(skipped, "X01", sha(png))).toThrow(/count 1, 2, 3/);
    expect(() => validateRound({ schema: "heocr.ref_correct.round.v1", round: "r 1", title: "t", pages: [] })).toThrow(/round/);
    expect(() => validateRound({ schema: "heocr.ref_correct.round.v1", round: "r1", title: "t",
      pages: [{ page_id: "A", image: "a.png", image_sha256: sha(png), readers: ["1", "2", "3", "4", "5", "6"] }] })).toThrow(/1–5/);
  });

  it("orders pages with open lines first, most number disagreements first", () => {
    const page = (pageId: string, position: number, numberMismatches: number, textMismatches: number, reviewed = 0) =>
      ({ pageId, position, lines: 5, reviewed, numberMismatches, textMismatches, agreed: 0, agreedOpen: 0, language: null, arabicLines: 0, notOnPageLines: 0 });
    expect(pageQueue([page("A", 1, 0, 3), page("B", 2, 2, 0), page("C", 3, 5, 0, 5), page("D", 4, 2, 1)]).map((p) => p.pageId))
      .toEqual(["D", "B", "A", "C"]);
  });
});

describe("export", () => {
  it("writes reviewed text, drops removed lines, marks unreadable ones and keeps unreviewed lines null", () => {
    const page = { round_id: "r1", page_id: "X01", image_sha256: sha(png), width: 3, height: 2, readers_json: JSON.stringify([{ id: "a", label: "A", version: "1" }]) };
    const line = (n: number, text: string | null, source: ExportLine["source"], unreadable = 0): ExportLine =>
      ({ page_id: "X01", n, kind: "text", box_json: null, status: "text", text, unreadable: source ? unreadable : null, source, saved_at: source ? n * 1000 : null });
    const lines = [line(1, "ראשונה", "edited"), line(2, "", "accepted"), line(3, "שלישית\nנוספה", "chip"), line(4, "", "edited", 1), line(5, null, null),
      { ...line(1, "דף אחר", "edited"), page_id: "X02" }];
    const out = referenceFile(page, lines, "2026-12-12T00:00:00.000Z");
    expect(out).toMatchObject({ schema: "heocr.ref_correct.reference.v1", image_sha256: sha(png), complete: false,
      coverage: { lines: 5, reviewed: 4, edited: 2, chip: 1, accepted: 1, bulk: 0, unreadable: 1, removed: 1 } });
    expect(out.text).toBe("ראשונה\nשלישית\nנוספה\n[?]");
    expect(out.lines[4]).toMatchObject({ n: 5, text: null, source: null });
    expect(referenceFile(page, lines.slice(0, 4), "t").complete).toBe(true);
  });

  it("keeps Arabic lines flagged and out of the Hebrew text, and an Arabic page out of the Hebrew references", () => {
    const page = { round_id: "r1", page_id: "X01", image_sha256: sha(png), width: 3, height: 2, readers_json: "[]", language: null };
    const line = (n: number, text: string | null, language: string | null = null): ExportLine =>
      ({ page_id: "X01", n, kind: "text", box_json: null, status: "text", text, unreadable: text === null ? null : 0,
        source: text === null ? null : "edited", saved_at: text === null ? null : 1, language });
    const mixed = referenceFile(page, [line(1, "שורה"), line(2, null, "ara"), line(3, "نص", "ara")], "t");
    expect(mixed).toMatchObject({ language: "heb", hebrew_reference: true, complete: true, text: "שורה",
      coverage: { lines: 3, reviewed: 2, arabic: 2, removed: 0 } });
    expect(mixed.lines.map((l) => [l.language, l.text])).toEqual([[null, "שורה"], ["ara", null], ["ara", "نص"]]);
    const arabic = referenceFile({ ...page, language: "ara" }, [line(1, "שורה"), line(2, null)], "t");
    expect(arabic).toMatchObject({ language: "ara", hebrew_reference: false, complete: true, text: null, coverage: { arabic: 2 } });
    expect(arabic.lines.map((l) => [l.language, l.text])).toEqual([["ara", "שורה"], ["ara", null]]);
    expect(referenceFile(page, [line(1, null)], "t")).toMatchObject({ language: "heb", complete: false });
  });

  it("keeps lines that are not on the page, with their text, out of the reference text", () => {
    const page = { round_id: "r1", page_id: "X01", image_sha256: sha(png), width: 3, height: 2, readers_json: "[]", language: null };
    const line = (n: number, text: string | null, notOnPage = 0): ExportLine =>
      ({ page_id: "X01", n, kind: "text", box_json: null, status: "text", text, unreadable: text === null ? null : 0,
        source: text === null ? null : "edited", saved_at: text === null ? null : 1, not_on_page: notOnPage });
    const out = referenceFile(page, [line(1, "שורה"), line(2, "שורה שהומצאה", 1), line(3, null, 1)], "t");
    expect(out).toMatchObject({ complete: true, text: "שורה", coverage: { lines: 3, reviewed: 2, not_on_page: 2, removed: 0 } });
    expect(out.lines.map((l) => [l.not_on_page, l.text])).toEqual([[false, "שורה"], [true, "שורה שהומצאה"], [true, null]]);
  });
});

describe("import", () => {
  let dir = "";
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it("reads image size, checks hashes and alignment, and builds the round's SQL", () => {
    dir = mkdtempSync(join(tmpdir(), "rc-test-"));
    mkdirSync(join(dir, "readers"));
    writeFileSync(join(dir, "X01.png"), png);
    expect(imageInfo(png)).toMatchObject({ type: "image/png", width: 3, height: 2 });
    expect(() => imageInfo(Buffer.from("GIF89a"))).toThrow(/PNG or JPEG/);
    writeFileSync(join(dir, "readers/a.json"), JSON.stringify(reader("a", ["שורה מומצאת", "סכום 40"])));
    writeFileSync(join(dir, "readers/b.json"), JSON.stringify(reader("b", ["שורה מומצאת", "סכום 45"])));
    const round = { schema: "heocr.ref_correct.round.v1", round: "rc-fixture", title: "Fixture",
      pages: [{ page_id: "X01", image: "X01.png", image_sha256: sha(png), readers: ["readers/a.json", "readers/b.json"] }] };
    writeFileSync(join(dir, "round.json"), JSON.stringify(round));
    const prepared = preparePages(join(dir, "round.json"));
    expect(prepared.pages[0]).toMatchObject({ key: `ref-correct/rc-fixture/${sha(png)}.png`, width: 3, height: 2 });
    expect(prepared.pages[0]!.lines.map((l) => l.status)).toEqual(["agreed", "numbers"]);
    const sql = roundSql("rc-fixture", "Fixture", prepared.manifestSha256, "rv_0000000a", prepared.pages, "2026-12-12");
    expect(sql).toHaveLength(4);
    expect(sql[2]).toContain("'agreed'");

    writeFileSync(join(dir, "readers/b.json"), JSON.stringify({ ...reader("b", ["א", "ב"]), lines: reader("b", ["א", "ב"]).lines.map((l) => ({ ...l, box: [0, 0, 9, 9] })) }));
    writeFileSync(join(dir, "round.json"), JSON.stringify({ ...round, pages: [{ ...round.pages[0], readers: ["readers/b.json"] }] }));
    expect(() => preparePages(join(dir, "round.json"))).toThrow(/outside the image/);
    writeFileSync(join(dir, "round.json"), JSON.stringify({ ...round, pages: [{ ...round.pages[0], image_sha256: "0".repeat(64) }] }));
    expect(() => preparePages(join(dir, "round.json"))).toThrow(/image_sha256/);
  });

  it("turns a plain-text reading into a reader file without blank lines", () => {
    const file = textReader("X01", sha(png), "  שורה   ראשונה \n\n\nשורה שנייה\r\n", { id: "draft", label: "Draft", version: "0" });
    expect(file.lines).toEqual([{ n: 1, kind: "text", box: null, text: "שורה ראשונה" }, { n: 2, kind: "text", box: null, text: "שורה שנייה" }]);
    expect(validateReader(file, "X01", sha(png))).toBe(file);
  });
});
