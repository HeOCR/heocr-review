import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("rejects stale transcript punctuation and mismatched crops without changing the selection",()=>{
  const output=execFileSync("python3",["-I","-c",`
import runpy
tools = runpy.run_path("scripts/prepare-plenary-labels.py")
old = {"line": {"doc_text": "א-ב", "crop_sha256": "a", "page_split": "train"}}
new = {"line": {**old["line"], "doc_text": "א־ב", "doc_text_marks_restored": True}}
changed = tools["compare"](old, new)
item = dict(kind="correct", source_row="line", images=["a"], prompt="א־ב")
def check(fields):
    return tools["check_batch"]({"items": [{**item, **fields}]}, new, changed)
for fields in [{"prompt":"א-ב"}, {"images":["b"]}, {"source_row":"other"}]:
    try:
        check(fields)
    except ValueError:
        continue
    raise AssertionError("accepted a mismatched row")
print(check({})["restored_in_selection"])
`],{encoding:"utf8"});
  expect(output.trim()).toBe("1");
});
