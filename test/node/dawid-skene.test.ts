import {expect,it} from "vitest";
import {aggregate,labelOf} from "../../scripts/export-pick-choose";
import {chooseFields} from "../../scripts/import-pick-one";
import {dawidSkene} from "../../src/shared/dawid-skene";
import {validCandidates} from "../../src/shared/pick-one";

it("weights raters by accuracy: a careless pair does not outvote a careful rater",()=>{
  const items=[
    ...Array.from({length:10},(_,k)=>({id:"g"+k,classes:4,gold:0})),
    {id:"x",classes:4},
  ];
  const answers=[
    // The careful rater is right on every known-answer item; the two careless raters are mostly wrong there.
    ...items.slice(0,10).flatMap((it,k)=>[{item:it.id,rater:"careful",label:0},{item:it.id,rater:"c1",label:1+(k%3)},{item:it.id,rater:"c2",label:1+((k+1)%3)}]),
    {item:"x",rater:"careful",label:2},{item:"x",rater:"c1",label:1},{item:"x",rater:"c2",label:3},
  ];
  const r=dawidSkene(items,answers);
  expect(r.items.get("x")).toMatchObject({label:2,answers:3});
  expect(r.accuracy.get("careful")!).toBeGreaterThan(r.accuracy.get("c1")!);
  expect(r.items.has("g0")).toBe(false);
});

it("ignores answers outside the classes and items without answers",()=>{
  const r=dawidSkene([{id:"a",classes:3},{id:"b",classes:3}],[{item:"a",rater:"r",label:9},{item:"a",rater:"r",label:1}]);
  expect(r.items.get("a")).toMatchObject({label:1,answers:1});
  expect(r.items.get("b")!.answers).toBe(0);
});

it("aggregates export rows: none-of-these is null, unsure counts for nothing, gold items are left out",()=>{
  expect(labelOf("o2",3)).toBe(1);expect(labelOf("o4",3)).toBeNull();expect(labelOf("neither",3)).toBe(3);expect(labelOf("unsure",3)).toBeNull();
  const row=(id:string,gold:string|null)=>({id,line_id:"l"+id,work_id:"w",crop_sha256:"0".repeat(64),candidates:JSON.stringify(["א","ב","ג"]),gold});
  const out=aggregate([row("i1",null),row("i2","o1"),row("i3",null)],
    [{item_id:"i1",reviewer_id:"r1",choice:"neither"},{item_id:"i1",reviewer_id:"r2",choice:"neither"},{item_id:"i1",reviewer_id:"r3",choice:"unsure"},
     {item_id:"i2",reviewer_id:"r1",choice:"o1"}]);
  expect(out.lines.map(l=>l.item_id)).toEqual(["i1"]);
  expect(out.lines[0]).toMatchObject({answer:null,answers:2,licence:"CC0-1.0"});
  expect(JSON.stringify(out)).not.toContain("r1");
});

it("validates candidates and the import fields: 3-4 distinct NFC strings, work not excluded, gold in range",()=>{
  expect(validCandidates(["א","ב","ג"])).toBe(true);
  for (const bad of [["א","ב"],["א","ב","ג","ד","ה"],["א","א","ב"],["א","ב",""],["א","ב","ג\n"],["א","ב"," ג"],["א","ב",5],["a".repeat(61),"ב","ג"],"x"])
    expect(validCandidates(bad)).toBe(false);
  const ok={candidates:["א","ב","ג"],work_id:"w1"};
  expect(chooseFields(ok,"i",new Set())).toMatchObject({workId:"w1",gold:null,context:null});
  expect(chooseFields({...ok,gold:2,context:"שורה"},"i",new Set()).gold).toBe("o3");
  expect(chooseFields({...ok,gold:"neither"},"i",new Set()).gold).toBe("neither");
  for (const bad of [{...ok,gold:3},{...ok,gold:-1},{...ok,gold:"x"},{...ok,work_id:""},{...ok,work_id:5},{candidates:["א","ב"],work_id:"w"}])
    expect(()=>chooseFields(bad as never,"i",new Set())).toThrow();
  expect(chooseFields({...ok,context:""},"i",new Set()).context).toBeNull();
  expect(()=>chooseFields(ok,"i",new Set(["w1"]))).toThrow(/excluded/);
});
