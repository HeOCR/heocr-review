import {createHash} from "node:crypto";
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {prepare,roundSql,sourceUrl,tarEntries} from "../../scripts/import-pick-one";
import {sourceSql} from "../../scripts/pick-one-round";
import {cleanTyped,markOptions,marked,validConfirm,validSpans,validTyped} from "../../src/shared/pick-one";

const sha=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
/** A minimal ustar archive with regular files only. */
function ustar(files:Array<[string,Uint8Array]>) {
  const parts:Buffer[]=[];
  for (const [name,data] of files) {
    const header=Buffer.alloc(512);
    header.write(name,0,"utf8");
    header.write("0000644\0",100);header.write("0000000\0",108);header.write("0000000\0",116);
    header.write(data.length.toString(8).padStart(11,"0")+"\0",124);
    header.write("00000000000\0",136);header.write("        ",148);header.write("0",156);header.write("ustar\0",257);header.write("00",263);
    let sum=0;for (const b of header) sum+=b;
    header.write(sum.toString(8).padStart(6,"0")+"\0 ",148);
    parts.push(header,Buffer.from(data),Buffer.alloc((512-data.length%512)%512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
const item=(n:number,crop:string,extra:object={})=>({item_id:`demo-${String(n).padStart(5,"0")}`,line_id:`page-l${n}`,
  crop:`crops/${crop}.png`,crop_sha256:crop,display_a:"אבג דהו",display_gemini:"אבד דהו",reading_a:"x",reading_gemini:"y",
  diff:[["replace",2,3,2,3]],type:"letters",category:"letter_pair",letter_pairs:["ג/ד ג>ד"],choices:["A","Gemini","neither"],note:"",...extra});

function bundle(items:(crops:string[])=>object[],tamper?:(tar:Buffer)=>void) {
  const root=mkdtempSync(join(realpathSync(tmpdir()),"pick-"));
  const pngs=[new Uint8Array([137,80,78,71,1]),new Uint8Array([137,80,78,71,2])],crops=pngs.map(sha);
  const rows=items(crops);
  const tar=ustar([["slice-00.jsonl",Buffer.from(rows.map(r=>JSON.stringify(r)).join("\n")+"\n")],
    ...pngs.map((p,i)=>[`crops/${crops[i]}.png`,p] as [string,Uint8Array])]);
  tamper?.(tar);
  writeFileSync(join(root,"slice-00.tar"),tar);
  const index=Buffer.from(JSON.stringify({package:"demo",slices:[{slice:"slice-00",tar:"slice-00.tar",sha256:sha(tar),size:tar.length,
    items:rows.length,first_item:(rows[0] as {item_id:string}).item_id,last_item:(rows.at(-1) as {item_id:string}).item_id}]}));
  writeFileSync(join(root,"index.json"),index);
  return {root,pkg:sha(index),tar};
}

it("reads ustar offsets and validates code-point diff spans",()=>{
  const data=new Uint8Array([1,2,3]),tar=ustar([["a.bin",data]]);
  expect(tarEntries(tar)).toEqual([{name:"a.bin",offset:512,size:3}]);
  expect(()=>tarEntries(tar.subarray(0,512))).toThrow();
  expect(validSpans([["replace",2,3,2,3]],"אבג","אבד")).toBe(true);
  expect(validSpans([],"א","א")).toBe(true);
  for (const bad of [[["replace",2,2,2,3]],[["insert",1,2,1,2]],[["delete",0,1,0,1]],[["replace",0,9,0,1]],[["replace",1,2,1,2],["replace",0,1,0,1]],[["swap",0,1,0,1]]])
    expect(validSpans(bad,"אבג","אבד")).toBe(false);
  expect(marked("אבג",[[1,2]])).toEqual([{text:"א",diff:false},{text:"ב",diff:true},{text:"ג",diff:false}]);
});

it("imports only verified crops, spans and index pins, with tar offsets",()=>{
  const good=bundle(c=>[item(1,c[0]!),item(2,c[1]!)]);
  try {
    const [p]=prepare(good.root,good.pkg,"demo-round");
    expect(p!.items).toBe(2);expect(p!.statements).toHaveLength(3);
    const offset=Number(/,(\d+),5,/.exec(p!.statements[1]!)![1]);
    expect(good.tar.subarray(offset,offset+5)).toEqual(Buffer.from([137,80,78,71,1]));
    expect(()=>prepare(good.root,"0".repeat(64),"demo-round")).toThrow(/package/);
    expect(()=>prepare(good.root,good.pkg,"Bad Round")).toThrow();
  } finally { rmSync(good.root,{recursive:true}); }
  for (const make of [
    (c:string[])=>[item(1,c[0]!),item(1,c[1]!)],
    (c:string[])=>[item(1,c[0]!,{diff:[["replace",0,9,0,1]]})],
    (c:string[])=>[item(1,c[0]!,{display_gemini:""})],
    (c:string[])=>[item(1,c[1]!,{crop:`crops/${c[0]}.png`})],
    (c:string[])=>[item(1,c[0]!,{choices:["A","B"]})],
    (c:string[])=>[item(1,c[0]!,{scan_url:"https://example.org/download/x/x.pdf"})],
    (c:string[])=>[item(1,c[0]!,{scan_url:"http://archive.org/download/x/x.pdf"})],
  ]) {
    const bad=bundle(make);
    try { expect(()=>prepare(bad.root,bad.pkg,"demo-round")).toThrow(); } finally { rmSync(bad.root,{recursive:true}); }
  }
});

const scan="https://archive.org/download/demo00book/demo00book.pdf";
it("stores each item's archive.org scan, skips lines the owner answered, and writes round settings",()=>{
  const b=bundle(c=>[item(1,c[0]!,{scan_url:scan}),item(2,c[1]!,{scan_url:scan})]);
  try {
    const [p]=prepare(b.root,b.pkg,"demo-round",undefined,new Set(["page-l2"]));
    expect(p).toMatchObject({items:1,skipped:1,live:0,sources:1});
    // A line live in another round is never offered twice either.
    const [q]=prepare(b.root,b.pkg,"demo-round",undefined,new Set(),new Set(["page-l1"]));
    expect(q).toMatchObject({items:1,skipped:0,live:1});
    expect(q!.statements.join("\n")).not.toContain("page-l1");
    expect(p!.statements).toHaveLength(2);
    expect(p!.statements[1]).toContain(`'${scan}'`);
    expect(p!.statements.join("\n")).not.toContain("page-l2");
    // The stored tar backfills the same links on a round imported before scans were kept.
    const sql=sourceSql("demo-round",0,new Uint8Array(b.tar),sha(b.tar));
    expect(sql).toEqual([1,2].map(n=>`UPDATE pick_items SET source_url='${scan}' WHERE round='demo-round' AND slice=0 AND id='demo-0000${n}';`));
    expect(()=>sourceSql("demo-round",0,new Uint8Array(b.tar),"0".repeat(64))).toThrow(/sha256/);
  } finally { rmSync(b.root,{recursive:true}); }
  expect(()=>prepare("/nonexistent","0".repeat(64),"public")).toThrow();
  expect(roundSql("demo-round")).toEqual(["INSERT OR IGNORE INTO pick_rounds(round,kind) VALUES ('demo-round','pick');"]);
  expect(roundSql("demo-round",{public:"pby",dashRule:true})[1]).toBe(
    "UPDATE pick_rounds SET credit_he='פרויקט בן־יהודה',credit_en='Project Ben-Yehuda',public=1,dash_rule=1 WHERE round='demo-round';");
});

it("accepts Wikimedia Commons file pages as public sources and credits them",()=>{
  expect(sourceUrl({scan_url:"https://commons.wikimedia.org/wiki/File:A_letter_from_Chaim_Berlin_to_Aryeh_Levin._1910.jpg"},"x")).toMatch(/commons/);
  for (const bad of ["http://commons.wikimedia.org/wiki/File:A.jpg","https://commons.wikimedia.org/w/index.php?title=File:A.jpg","https://commons.wikimedia.org/wiki/File:a.jpg#x","https://evil.example/wiki/File:A.jpg"])
    expect(()=>sourceUrl({scan_url:bad},"x")).toThrow();
  expect(roundSql("r",{public:"commons"})[1]).toContain("credit_en='Wikimedia Commons'");
});

it("accepts confirm-mark packages only with one reading, mark-only spans and the confirm choices",()=>{
  expect(validConfirm([["replace",3,4,3,4]],"אב – גד","אב – גד")).toBe(true);
  expect(validConfirm([["replace",0,1,0,1],["replace",4,5,4,5]],"„אבג” ד","„אבג” ד")).toBe(true);
  for (const [diff,a,b] of [[[["replace",3,4,3,4]],"אב – גד","אב — גד"],[[],"אב – גד","אב – גד"],[[["replace",0,1,0,1]],"אב – גד","אב – גד"],
    [[["replace",2,4,2,4]],"אב – גד","אב – גד"],[[["replace",3,4,3,5]],"אב – גד","אב – גד"]] as const)
    expect(validConfirm(diff,a,b)).toBe(false);
  expect(markOptions("–")).toContain("—");expect(markOptions("״")).toContain("„");expect(markOptions(".")).toEqual([]);
  const confirm=(n:number,crop:string,extra:object={})=>item(n,crop,{display_a:"אב – גד",display_gemini:"אב – גד",
    diff:[["replace",3,4,3,4]],category:"marks_or_quotes",letter_pairs:[],choices:["correct","wrong","unsure"],...extra});
  const good=bundle(c=>[confirm(1,c[0]!),confirm(2,c[1]!)]);
  try {
    expect(prepare(good.root,good.pkg,"demo-c1",undefined,new Set(),new Set(),"confirm")[0]!.items).toBe(2);
    // The same package is not a two-reading round, and a two-reading package is not a confirm round.
    expect(()=>prepare(good.root,good.pkg,"demo-c1")).toThrow(/bad readings|bad fields/);
  } finally { rmSync(good.root,{recursive:true}); }
  const pick=bundle(c=>[item(1,c[0]!)]);
  try { expect(()=>prepare(pick.root,pick.pkg,"demo-c1",undefined,new Set(),new Set(),"confirm")).toThrow(/bad readings/); }
  finally { rmSync(pick.root,{recursive:true}); }
  for (const extra of [{choices:["A","Gemini","neither"]},{display_gemini:"אב — גד"},{diff:[["replace",0,2,0,2]]}]) {
    const bad=bundle(c=>[confirm(1,c[0]!,extra)]);
    try { expect(()=>prepare(bad.root,bad.pkg,"demo-c1",undefined,new Set(),new Set(),"confirm")).toThrow(); }
    finally { rmSync(bad.root,{recursive:true}); }
  }
  expect(roundSql("demo-c1",{kind:"confirm"})[0]).toContain("'confirm'");
  expect(roundSql("demo-round")[0]).toContain("'pick'");
});

it("cleans typed lines and accepts type-the-line packages only with their own choices",()=>{
  // Dagesh typed after the vowel and before it give the same stored line.
  expect(cleanTyped("ב\u05B0\u05BC")).toBe(cleanTyped("ב\u05BC\u05B0"));
  expect(cleanTyped(" \u200fאב\u200e\n\t גד  ")).toBe("אב גד");
  expect(cleanTyped("\u202b\u2067 \ufeff")).toBe("");
  expect(validTyped([],"אבג","אבג")).toBe(true);
  expect(validTyped([["replace",0,2,0,2]],"אבג","אבג")).toBe(true);
  for (const [diff,a,b] of [[[],"אבג","אבד"],[[["replace",0,2,0,1]],"אבג","אבג"],[[["delete",0,1,0,0]],"אבג","אבג"]] as const)
    expect(validTyped(diff,a,b)).toBe(false);
  const typed=(n:number,crop:string,extra:object={})=>item(n,crop,{display_a:"בראשית ברא",display_gemini:"בראשית ברא",diff:[],
    category:"cer_over_25",letter_pairs:[],choices:["submit","unreadable","not_one_line"],...extra});
  const good=bundle(c=>[typed(1,c[0]!),typed(2,c[1]!,{diff:[["replace",0,6,0,6]]})]);
  try {
    expect(prepare(good.root,good.pkg,"demo-t1",undefined,new Set(),new Set(),"type")[0]!.items).toBe(2);
    expect(()=>prepare(good.root,good.pkg,"demo-t1",undefined,new Set(),new Set(),"confirm")).toThrow();
    expect(()=>prepare(good.root,good.pkg,"demo-t1")).toThrow();
  } finally { rmSync(good.root,{recursive:true}); }
  for (const extra of [{choices:["correct","wrong","unsure"]},{display_gemini:"בראשית"},{display_a:"",display_gemini:""}]) {
    const bad=bundle(c=>[typed(1,c[0]!,extra)]);
    try { expect(()=>prepare(bad.root,bad.pkg,"demo-t1",undefined,new Set(),new Set(),"type")).toThrow(); }
    finally { rmSync(bad.root,{recursive:true}); }
  }
});
