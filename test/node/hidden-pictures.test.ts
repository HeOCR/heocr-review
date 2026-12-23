import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { hideSql, readList } from "../../scripts/hide-pictures";

const sha = (c: string) => c.repeat(64);

it("stops offering a hidden picture, alone or in a pair, and keeps its votes", () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const file of readdirSync("migrations").sort()) db.exec(readFileSync("migrations/" + file, "utf8"));
    db.prepare("INSERT INTO public_task_rounds(id,manifest_sha256,bundle_sha256,total) VALUES ('r',?,?,5)").run(sha("1"), sha("2"));
    const add = (id: string, kind: string, pictures: string[], gold: string | null = null) => db.prepare(
      "INSERT INTO public_task_items(id,round_id,kind,media,gold,synthetic,origin) VALUES (?,'r',?,?,?,1,'synthetic')")
      .run(id, kind, JSON.stringify(pictures.map((p) => ({ sha256: sha(p) }))), gold);
    add("shown", "handwriting", ["a"]);
    add("hidden", "handwriting", ["b"]);
    add("pair", "pair", ["c", "d"]);
    add("control", "verify", ["e"], "yes");
    add("hidden-control", "verify", ["f"], "no");
    db.prepare("UPDATE public_task_rounds SET admission_sha256=? WHERE id='r'").run(sha("3"));
    db.prepare("INSERT INTO public_task_votes(item,rater_id,answer,answered_at,consent_version) VALUES ('hidden','rv_12345678','4',1,'2026-12-15-v2')").run();
    const ids = (view: string) => db.prepare(`SELECT id FROM ${view} ORDER BY id`).all().map((r) => r.id);
    expect(ids("public_task_due")).toHaveLength(5);
    const exported = db.prepare("SELECT * FROM public_task_export").all();
    expect(exported).toHaveLength(1);

    db.exec(hideSql([sha("b"), sha("d"), sha("f")], "now"));
    expect(ids("public_task_due")).toEqual(["control", "shown"]);
    expect(ids("admitted_task_due")).toEqual(["control", "shown"]);
    expect(db.prepare("SELECT * FROM public_task_export").all()).toEqual(exported);
    db.exec(hideSql([sha("b")], "later"));
    expect(db.prepare("SELECT COUNT(*) AS n FROM hidden_pictures").get()).toEqual({ n: 3 });
  } finally { db.close(); }
});

it("refuses a list that is not exactly the expected pictures", () => {
  expect(readList(JSON.stringify([sha("a")]), 1)).toEqual([sha("a")]);
  expect(() => readList(JSON.stringify([sha("a")]), 2)).toThrow("expected 2");
  expect(() => readList(JSON.stringify([sha("a"), sha("a")]), 2)).toThrow("got 1");
  expect(() => readList('["a\'); DROP TABLE x;--"]', 1)).toThrow("SHA-256");
});
