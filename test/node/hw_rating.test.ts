import { describe, expect, it } from "vitest";
import { importSql, requireRatingAdmission, type PreparedItem } from "../../scripts/import-hw-rating";
import { hwExport, manifestProblems, parseManifest } from "../../src/tasks/hw_rating/schema";

const sha = (n: number) => n.toString(16).padStart(64, "0");
type Item = { item_id: string; unit: "glyph" | "line"; path: string; sha256: string; meta?: Record<string, unknown> };
type Trial = { trial_id: string; kind: string; item_a: string; item_b?: string; prompt?: string };
const manifest = (): { schema: string; session_id: string; title: string; items: Item[]; trials: Trial[] } => ({
  schema: "hw_rating_manifest.v1",
  session_id: "round-1",
  title: "Glyphs, round 1",
  items: [
    { item_id: "real-1", unit: "glyph", path: "images/real-1.png", sha256: sha(1), meta: { source: "real" } },
    { item_id: "gen-1", unit: "glyph", path: "images/gen-1.png", sha256: sha(2), meta: { arm: "v2" } },
    { item_id: "line-1", unit: "line", path: "images/line-1.webp", sha256: sha(3) },
  ],
  trials: [
    { trial_id: "p1", kind: "pair", item_a: "real-1", item_b: "gen-1", prompt: "א" },
    { trial_id: "s1", kind: "score", item_a: "line-1" },
  ],
});

describe("hw_rating_manifest.v1", () => {
  it("requires admission for fully synthetic ratings and keeps mixed controls separate",()=>{
    const m=parseManifest(manifest());
    for(const i of m.items) i.meta={synthetic:true};
    expect(()=>requireRatingAdmission(m,false)).toThrow(/admitted public TRAIN/);
    expect(()=>requireRatingAdmission(m,true)).not.toThrow();
    m.items[0]!.meta={synthetic:false};
    expect(()=>requireRatingAdmission(m,false)).not.toThrow();
  });

  it("accepts a well-formed round", () => {
    expect(manifestProblems(manifest())).toEqual([]);
    expect(parseManifest(manifest()).session_id).toBe("round-1");
  });

  it("names every problem", () => {
    const m = manifest();
    m.items.push({ ...m.items[0]!, item_id: "dup-bytes" });
    m.items.push({ item_id: "odd", unit: "word" as "glyph", path: "../x.png", sha256: "X" });
    m.trials.push({ trial_id: "p1", kind: "pair", item_a: "real-1", item_b: "line-1" });
    m.trials.push({ trial_id: "self", kind: "pair", item_a: "gen-1", item_b: "gen-1" });
    m.trials.push({ trial_id: "s2", kind: "score", item_a: "gen-1", item_b: "real-1" });
    const problems = manifestProblems(m).join("\n");
    for (const text of ["repeats the bytes", "unit must be glyph or line", "path must be", "not a lowercase SHA-256",
      "trial_id p1 is repeated", "compares a glyph with a line", "compares an item with itself", "a score trial has no item_b",
      "item(s) are in no trial"]) expect(problems).toContain(text);
    expect(() => parseManifest(m)).toThrow(/invalid hw_rating_manifest.v1/);
  });

  it("writes one staged round with the trials in manifest order", () => {
    const m = parseManifest(manifest());
    const items: PreparedItem[] = m.items.map((i) => ({ item_id: i.item_id, unit: i.unit, file: "", key: `hw-rating/round-1/${i.sha256}.png`,
      contentType: "image/png", sha256: i.sha256, meta: JSON.stringify(i.meta ?? {}) }));
    const sql = importSql(m, sha(9), items, "staged", "2026-12-09T00:00:00Z");
    expect(sql[0]).toContain("'staged'");
    expect(sql.filter((s) => s.startsWith("INSERT INTO hw_rating_trials"))).toEqual([
      expect.stringContaining("'round-1',1,'p1','pair','glyph','real-1','gen-1','א'"),
      expect.stringContaining("'round-1',2,'s1','score','line','line-1',NULL,NULL"),
    ]);
  });
});

describe("hw_ratings_export.v1", () => {
  it("reports logical outcomes, the side shown first, and ISO times", () => {
    const base = { trial_id: "p1", position: 1, kind: "pair" as const, unit: "glyph" as const, item_a: "real-1", item_b: "gen-1",
      prompt: null, rater_id: "rv_00000001", skipped: 0, flagged: 0, flag_reason: null, latency_ms: 400, answered_at: Date.UTC(2026, 11, 9), batch: null };
    const out = hwExport({ id: "round-1", title: "t", manifest_sha256: sha(9), trials: 2 }, [
      { ...base, value: 1, swapped: 1 },
      { ...base, rater_id: "rv_00000002", value: 2, swapped: 0, batch: 1 },
      { ...base, trial_id: "s1", kind: "score", item_b: null, value: null, swapped: 0, skipped: 1, flagged: 1, flag_reason: "digits" },
    ], [], "2026-12-09T12:00:00.000Z",
    [{ rater_id: "rv_00000002", batch: 1, first_position: 1, last_position: 2, assigned_at: Date.UTC(2026, 11, 9), answered: 1 }]);
    expect(out.raters).toEqual(["rv_00000001", "rv_00000002"]);
    expect(out.batch_size).toBe(40);
    expect(out.batches).toEqual([{ rater: "rv_00000002", batch: 1, first_position: 1, last_position: 2,
      assigned_at: "2026-12-09T00:00:00.000Z", answered: 1 }]);
    expect(out.answers[0]).toMatchObject({ outcome: "b", winner_item_id: "gen-1", shown_first: "gen-1", score: null, answered_at: "2026-12-09T00:00:00.000Z" });
    expect(out.answers[0]).toMatchObject({ rater_role: "admin", batch: null });
    expect(out.answers[1]).toMatchObject({ outcome: "tie", winner_item_id: null, shown_first: "real-1", rater_role: "rater", batch: 1 });
    expect(out.answers[2]).toMatchObject({ kind: "score", outcome: null, score: null, flagged: true, flag_reason: "digits" });
    expect(out.answers[0]).toMatchObject({ flagged: false, flag_reason: null });
  });
});

it("requires DEV evidence and rejects repeat or TRAIN items in error triage", () => {
  const sample = {
    schema: "hw_rating_manifest.v1",
    mode: "error_triage",
    session_id: "ocr-dev",
    title: "DEV review",
    items: [{ item_id: "dev", unit: "line", path: "images/dev.png", sha256: sha(4), meta: { split: "dev", source_id: "local-dev-01" } }],
    trials: [{ trial_id: "t1", kind: "score", item_a: "dev", prompt: "", reference: "שלום" }],
  };
  expect(manifestProblems(sample)).toEqual([]);
  sample.items[0]!.meta.split = "train";
  sample.trials.push({ ...sample.trials[0]!, trial_id: "t2", prompt: "שלום" });
  expect(manifestProblems(sample).join("\n")).toMatch(/DEV line[\s\S]*no difference[\s\S]*5%/);
});

it("draft check needs one declared split for every line, a draft, and a HeOCR reading that differs from it", () => {
  const sample = {
    schema: "hw_rating_manifest.v1",
    mode: "draft_check",
    split: "train",
    notes: true,
    session_id: "draft-train",
    title: "Draft check, TRAIN",
    items: [
      { item_id: "a", unit: "line", path: "images/a.jpg", sha256: sha(5), meta: { split: "train", source_id: "p#1" } },
      { item_id: "b", unit: "line", path: "images/b.jpg", sha256: sha(6), meta: { split: "train", source_id: "p#2" } },
    ],
    trials: [
      { trial_id: "t1", kind: "score", item_a: "a", prompt: "", reference: "שלום" },
      { trial_id: "t2", kind: "score", item_a: "b", prompt: "שלוס", reference: "שלום" },
    ],
  };
  expect(manifestProblems(sample)).toEqual([]);
  expect(manifestProblems({ ...sample, split: undefined }).join("\n")).toMatch(/needs split dev or train/);
  expect(manifestProblems({ ...sample, mode: "pointed" }).join("\n")).toMatch(/split is for draft_check rounds only/);
  // A DEV line in a TRAIN round, a missing draft and a reading equal to the draft are all refused.
  sample.items[1]!.meta.split = "dev";
  sample.trials.push({ trial_id: "t3", kind: "score", item_a: "a", prompt: "", reference: " " },
    { trial_id: "t4", kind: "score", item_a: "b", prompt: "שלום", reference: "שלום" });
  expect(manifestProblems(sample).join("\n")).toMatch(/TRAIN line[\s\S]*needs a draft[\s\S]*differs from the draft/);
});

it("a DEV draft check shows every reserved line: a blank draft and a draft that agrees with HeOCR are allowed there only", () => {
  const sample = {
    schema: "hw_rating_manifest.v1",
    mode: "draft_check",
    split: "dev",
    session_id: "draft-dev",
    title: "Draft check, DEV",
    items: [{ item_id: "a", unit: "line", path: "images/a.jpg", sha256: sha(7), meta: { split: "dev", source_id: "p#1" } },
      { item_id: "b", unit: "line", path: "images/b.jpg", sha256: sha(8), meta: { split: "dev", source_id: "p#2" } }],
    trials: [{ trial_id: "t1", kind: "score", item_a: "a", prompt: "", reference: "" },
      { trial_id: "t2", kind: "score", item_a: "b", prompt: "שלום", reference: "שלום" }],
  };
  expect(manifestProblems(sample)).toEqual([]);
  sample.items.forEach((item) => { item.meta.split = "train"; });
  expect(manifestProblems({ ...sample, split: "train" }).join("\n")).toMatch(/needs a draft of 1–300[\s\S]*differs from the draft/);
});

it("a pointed comparison takes TRAIN lines where our pointing and Dicta's differ", () => {
  const sample = {
    schema: "hw_rating_manifest.v1",
    mode: "pointed_compare",
    notes: true,
    session_id: "pointed-compare",
    title: "Pointing: HeOCR or Dicta",
    items: [{ item_id: "a", unit: "line", path: "images/a.png", sha256: sha(9), meta: { split: "train", source_id: "pd#1" } },
      { item_id: "b", unit: "line", path: "images/b.png", sha256: sha(10), meta: { split: "train", source_id: "pd#2" } }],
    trials: [{ trial_id: "t1", kind: "score", item_a: "a", prompt: "שָׁלוֹם", reference: "שְׁלוֹם" },
      { trial_id: "t2", kind: "score", item_a: "b", prompt: "דָּבָר", reference: "דְּבַר" }],
  };
  expect(manifestProblems(sample)).toEqual([]);
  expect(manifestProblems({ ...sample, split: "train" }).join("\n")).toMatch(/split is for draft_check rounds only/);
  sample.items[1]!.meta.split = "dev";
  sample.trials.push({ trial_id: "t3", kind: "score", item_a: "a", prompt: "שָׁלוֹם", reference: "" },
    { trial_id: "t4", kind: "score", item_a: "b", prompt: "דָּבָר", reference: "דָּבָר" });
  expect(manifestProblems(sample).join("\n")).toMatch(/TRAIN line[\s\S]*Dicta pointing of 1–300[\s\S]*different from Dicta's/);
});

describe("blind letters", () => {
  const letters = () => {
    const m = manifest();
    m.items = m.items.slice(0, 2).map((item, i) => ({ ...item, meta: { task: "blind_letter",
      synthetic: i === 1, target: "ל", split: "train", source_id: "example-" + i } }));
    m.trials = m.items.map(i => ({ trial_id: i.item_id, kind: "letter", item_a: i.item_id }));
    return m;
  };
  it("allows private controls and only synthetic public TRAIN glyphs with a hidden target and a single blind trial kind", () => {
    const valid = letters();
    expect(manifestProblems(valid)).toEqual([]);
    expect(manifestProblems(valid, true)).not.toEqual([]);
    const synthetic = { ...valid, items: valid.items.map(i => ({ ...i, meta: { ...i.meta, synthetic: true } })) };
    expect(manifestProblems(synthetic, true)).toEqual([]);
    expect(manifestProblems({ ...synthetic, split: "dev" }, true)).not.toEqual([]);
    for (const bad of [{ notes: true }, { mode: "paint" },
      { trials: [...valid.trials, valid.trials[0]] },
      { trials: valid.trials.map(trial => ({ ...trial, prompt: "ל" })) },
      { trials: valid.trials.map((t, i) => i ? t : { ...t, kind: "score" }) },
      ...[{ target: "אא" }, { split: "dev" }, { synthetic: null }, { source_id: "duplicate" }].map(change =>
        ({ items: valid.items.map(i => ({ ...i, meta: { ...i.meta, ...change } })) }))]) {
      expect(manifestProblems({ ...valid, ...bad })).not.toEqual([]);
    }
  });
  it("keeps unreadables in the denominator and separates controls, repeats, skips and dropped raters", async () => {
    const { letterReport } = await import("../../src/tasks/hw_rating/letters");
    const round = letters();
    const inputs = [
      ["gen-1", "r1", "unreadable", 2], ["real-1", "r1", "ל", 4], ["gen-1", "r1", "ל", 5],
      ["gen-1", "r2", "ע", 3], ["gen-1", "r3", null, null], ["gen-1", "r4", "ל", 5],
    ] as const;
    const rows = inputs.map(([item_a, rater_id, identification, value], i) => ({
      trial_id: "t" + i, position: i + 1, kind: "letter" as const, unit: "glyph" as const, item_a, item_b: null,
      prompt: null, rater_id, value, skipped: value === null ? 1 : 0, flagged: 0, flag_reason: null, swapped: 0,
      latency_ms: 1000, answered_at: i, batch: null, letter_json: value ? JSON.stringify({ identification, flags: ["extra_stroke"] }) : null,
    }));
    const data = hwExport({ id: "abc", manifest_sha256: sha(1), trials: 3, title: "" }, rows,
      round.items.map(i => ({ ...i, meta_json: JSON.stringify(i.meta) })), "");
    const result = letterReport(data, new Set(["r4"]));
    expect(result).toMatchObject({ skipped: 1, repeat_pairs: 1, repeat_identification_matches: 0,
      synthetic: { n: 2, mean_score: 2.5, identification_rate: 0, flags: [{ flag: "extra_stroke", count: 2 }] },
      controls: { n: 1, mean_score: 4, identification_rate: 1 } });
    expect(result.letters.find(l => l.target === "ל")?.mean_difference).toBe(-1.5);
    expect(result.confusion.synthetic["ל"]).toMatchObject({ unreadable: 1, ע: 1 });
    expect(result.letters).toHaveLength(37);
    expect(result.letters.find(l => l.target === "0")?.mean_difference).toBeNull();
  });
});
