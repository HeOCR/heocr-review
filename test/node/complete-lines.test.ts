import {createHash} from "node:crypto";
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import sharp from "sharp";
import {expect,it} from "vitest";
import {frame} from "../../src/shared/complete-lines";
import {fitQuad,prepareCompletePage,prepareLines} from "../../scripts/import-complete-lines";
import {pageRecord} from "../../scripts/export-complete-lines";

it("requires exact TRAIN coverage, rights, identity screening and separate public admission",async()=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),"lines-"));
  try {
    function put(bytes:Buffer,suffix:string,file?:string) {
      const pin=createHash("sha256").update(bytes).digest("hex");
      writeFileSync(join(root,file??(pin+suffix)),bytes);
      return pin;
    }
    const image=put(await sharp({create:{width:50,height:100,channels:3,background:"white"}}).png().toBuffer(),".png");
    const extraction=put(Buffer.from(JSON.stringify({corners:frame(50,100),lines:[]})),".json");
    const item={image,extraction,split:"train",rights:"cc0",identity_free:true,kind:"handwriting",incomplete:true};
    function check(change:object,stream="public",approver="eval",stale=false) {
      const pin=put(Buffer.from(JSON.stringify({schema:"heocr.complete-lines.v1",stream,split:"train",items:[{...item,...change}]})),"","manifest.json");
      const proof=put(Buffer.from(JSON.stringify({schema:"heocr.complete-lines-admission.v1",stream,split:"train",
        approved:true,approved_by:approver,manifest_sha256:stale?"f".repeat(64):pin})),"","approval.json");
      return prepareLines(root,pin,join(root,"approval.json"),proof);
    }
    for(const bad of [{split:"test"},{split:"dev"},{identity_free:false},{rights:"private-train"},
      {rights:"nc"},{incomplete:false},{image:"../file"}])await expect(check(bad)).rejects.toThrow();
    await expect(check({},"public","custodian")).rejects.toThrow();
    await expect(check({},"public","eval",true)).rejects.toThrow();
    expect((await check({})).statements).toHaveLength(1);
    expect((await check({rights:"private-train",identity_free:false},"owner","custodian")).stream).toBe("owner");
  } finally {rmSync(root,{recursive:true});}
});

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
const sha=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");

it("clamps package quads into the page, or drops them when off it",()=>{
  expect(fitQuad([[10,10],[90,10],[90,30],[10,30]],100,50)).toEqual({box:[[10,10],[90,10],[90,30],[10,30]],clipped:false});
  expect(fitQuad([[-20,10],[90,5],[95,30],[-25,35]],100,50)).toEqual({box:[[0,10],[90,5],[95,30],[0,35]],clipped:true});
  expect(fitQuad([[-50,-50],[-10,-50],[-10,-10],[-50,-10]],100,50)).toBeNull();
  expect(()=>fitQuad([[0,0],[1,1]],100,50)).toThrow();
});

it("imports owner-only complete-page packages: boxes, suggestions, texts still to place, no photo metadata",async()=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),"pages-"));
  try {
    const photo=await sharp({create:{width:600,height:800,channels:3,background:"white"}}).jpeg()
      .withMetadata({exif:{IFD0:{Make:"Phone",Copyright:"x"}}}).toBuffer();
    expect((await sharp(photo).metadata()).exif).toBeDefined();
    const receipt="c".repeat(64);
    const page=(n:number,extra:object={})=>({item_id:`demo-own-1-0000${n}`,round:"demo-own-1",kind:"complete-page",public:false,split:"TRAIN",
      page_id:"r1-x",page_image:`pages/${sha(photo)}.jpg`,page_image_sha256:sha(photo),page_size_px:[600,800],expected_lines:4,gate_receipt:receipt,
      boxes:[{box_id:"b1",status:"admitted",text:"שורה ראשונה",quad:[[-30,100],[500,90],[505,140],[-35,150]]},
        {box_id:"b2",status:"admitted",text:"שורה שנייה",quad:[[50,200],[550,200],[550,240],[50,240]]},
        {box_id:"b-off",status:"admitted",text:"מחוץ",quad:[[700,10],[800,10],[800,40],[700,40]]}],
      missing_hints:[{hint_id:"h-late",slot:9,expected_text:"שורה אחרונה",candidate_bbox:null},
        {hint_id:"h-box",slot:3,expected_text:"שורה שלישית",candidate_bbox:[60,300,540,340]}],...extra});
    const pack=(items:object[],index:object={})=>{
      const tar=ustar([["slice-00.jsonl",Buffer.from(items.map(i=>JSON.stringify(i)).join("\n")+"\n")],[`pages/${sha(photo)}.jpg`,photo]]);
      writeFileSync(join(root,"slice-00.tar"),tar);
      const raw=Buffer.from(JSON.stringify({kind:"complete-page",public:false,round:"demo-own-1",
        slices:[{slice:"slice-00",tar:"slice-00.tar",sha256:sha(tar),items:items.length}],...index}));
      writeFileSync(join(root,"index.json"),raw);
      return sha(raw);
    };
    const ok=await prepareCompletePage(root,pack([page(1)]));
    expect(ok.stream).toBe("owner");expect(ok.proof).toBe(receipt);
    const insert=ok.statements[0]!;
    expect(insert).toContain("'owner'");expect(insert).toContain("'private-train'");expect(insert).toContain("'image/jpeg'");
    const hints=JSON.parse(insert.match(/'(\{"sources".*?\})',/s)![1]!.replace(/''/g,"'"));
    expect(hints).toEqual({sources:["extracted","extracted","proposal"],expected:4,checkCount:true,item:"demo-own-1-00001",
      refs:["b1","b2","h-box"],reasons:["edge_clip",null,null],missing:["שורה אחרונה"],outside:1});
    const [stored]=[...ok.objects.values()].filter(b=>b[0]===0xff && b[1]===0xd8);
    expect((await sharp(stored!).metadata()).exif).toBeUndefined();
    const extraction=[...ok.objects.values()].map(b=>{try{return JSON.parse(b.toString("utf8"));}catch{return null;}})
      .find(d=>d && Array.isArray(d.lines));
    expect(extraction.lines.map((l:{text:string})=>l.text)).toEqual(["שורה ראשונה","שורה שנייה","שורה שלישית"]);
    expect(extraction.lines[0].box[0]).toEqual([0,100]);
    for (const bad of [{public:true},{round:"other"},{split:"TEST"},{page_size_px:[601,800]},{page_image_sha256:"d".repeat(64)},
      {expected_lines:0},{boxes:[{box_id:"b",status:"admitted",text:"a\nb",quad:[[1,1],[9,1],[9,9],[1,9]]}]}])
      await expect(prepareCompletePage(root,pack([page(1,bad)]))).rejects.toThrow();
    await expect(prepareCompletePage(root,pack([page(1),page(2,{gate_receipt:"e".repeat(64)})]))).rejects.toThrow();
    await expect(prepareCompletePage(root,pack([page(1)],{public:true}))).rejects.toThrow();
    // No receipt in the package: its index pin is the admission. A package mixing both is refused.
    // A page over the pixel cap is stored scaled down, its geometry with it; the hints keep the package size.
    const small=await prepareCompletePage(root,pack([page(1)]),120_000);
    expect(small.statements[0]).toMatch(/,300,400,3,/);
    const smallHints=JSON.parse(small.statements[0]!.match(/'(\{"sources".*?\})',/s)![1]!.replace(/''/g,"'"));
    expect(smallHints.sourcePx).toEqual([600,800]);
    const smallLines=[...small.objects.values()].map(b=>{try{return JSON.parse(b.toString("utf8"));}catch{return null;}})
      .find(d=>d && Array.isArray(d.lines)).lines;
    expect(smallLines[1].box).toEqual([[25,100],[275,100],[275,120],[25,120]]);
    const scaledPage=[...small.objects.values()].find(b=>b[0]===0xff && b[1]===0xd8)!;
    const scaledMeta=await sharp(scaledPage).metadata();
    expect([scaledMeta.width,scaledMeta.height,scaledMeta.exif]).toEqual([300,400,undefined]);
    // A phone photo tagged "rotate 90° clockwise" is stored upright; package geometry turns with it, and exports turn back.
    const sideways=await sharp({create:{width:600,height:800,channels:3,background:"white"}}).jpeg().withMetadata({orientation:6}).toBuffer();
    const turnedPage=(extra:object={})=>page(1,{page_image:`pages/${sha(sideways)}.jpg`,page_image_sha256:sha(sideways),
      boxes:[{box_id:"b2",status:"admitted",text:"שורה",quad:[[50,200],[550,200],[550,240],[50,240]]}],missing_hints:[],...extra});
    const turnedPack=(extra:object={})=>{
      const tar=ustar([["slice-00.jsonl",Buffer.from(JSON.stringify(turnedPage(extra))+"\n")],[`pages/${sha(sideways)}.jpg`,sideways]]);
      writeFileSync(join(root,"slice-00.tar"),tar);
      const raw=Buffer.from(JSON.stringify({kind:"complete-page",public:false,round:"demo-own-1",
        slices:[{slice:"slice-00",tar:"slice-00.tar",sha256:sha(tar),items:1}]}));
      writeFileSync(join(root,"index.json"),raw);
      return sha(raw);
    };
    const turned=await prepareCompletePage(root,turnedPack());
    expect(turned.statements[0]).toMatch(/,800,600,1,/);
    const turnedHints=JSON.parse(turned.statements[0]!.match(/'(\{"sources".*?\})',/s)![1]!.replace(/''/g,"'"));
    expect(turnedHints).toMatchObject({sourcePx:[600,800],orientation:6});
    const turnedLines=[...turned.objects.values()].map(b=>{try{return JSON.parse(b.toString("utf8"));}catch{return null;}})
      .find(d=>d && Array.isArray(d.lines)).lines;
    expect(turnedLines[0].box).toEqual([[600,50],[600,550],[560,550],[560,50]]);
    const turnedMeta=await sharp([...turned.objects.values()].find(b=>b[0]===0xff && b[1]===0xd8)!).metadata();
    expect([turnedMeta.width,turnedMeta.height,turnedMeta.orientation]).toEqual([800,600,undefined]);
    expect(pageRecord({page_id:"p".repeat(64),width:800,height:600,answered_at:"t",count_confirmed:1,rectification:null,
      hints:JSON.stringify(turnedHints),revision:JSON.stringify({corners:frame(800,600),lines:[{source:0,text:"שורה",box:turnedLines[0].box}]})}))
      .toMatchObject({page_size_px:[600,800],orientation:6,lines:[{ref:"b2",quad:[[50,200],[550,200],[550,240],[50,240]]}]});
    const mirrored=await sharp({create:{width:600,height:800,channels:3,background:"white"}}).jpeg().withMetadata({orientation:5}).toBuffer();
    const mirroredTar=ustar([["slice-00.jsonl",Buffer.from(JSON.stringify(page(1,{page_image:`pages/${sha(mirrored)}.jpg`,page_image_sha256:sha(mirrored)}))+"\n")],
      [`pages/${sha(mirrored)}.jpg`,mirrored]]);
    writeFileSync(join(root,"slice-00.tar"),mirroredTar);
    const mirroredIndex=Buffer.from(JSON.stringify({kind:"complete-page",public:false,round:"demo-own-1",
      slices:[{slice:"slice-00",tar:"slice-00.tar",sha256:sha(mirroredTar),items:1}]}));
    writeFileSync(join(root,"index.json"),mirroredIndex);
    await expect(prepareCompletePage(root,sha(mirroredIndex))).rejects.toThrow();
    for (const none of ["",undefined]) {
      const bare=pack([page(1,{gate_receipt:none})]);
      expect((await prepareCompletePage(root,bare)).proof).toBe(bare);
    }
    await expect(prepareCompletePage(root,pack([page(1),page(2,{gate_receipt:""})]))).rejects.toThrow();
    const pin=pack([page(1)]);
    writeFileSync(join(root,"slice-00.tar"),ustar([["slice-00.jsonl",Buffer.from("{}\n")]]));
    await expect(prepareCompletePage(root,pin)).rejects.toThrow();
  } finally { rmSync(root,{recursive:true}); }
});

it("exports page answers with the package ids of kept, added and removed lines",()=>{
  const box=frame(10,10);
  const record=pageRecord({page_id:"p".repeat(64),width:600,height:800,answered_at:"t",count_confirmed:1,rectification:null,
    hints:JSON.stringify({item:"demo-own-1-00001",refs:["b1","b2","h-box"],sources:["extracted","extracted","proposal"],missing:["שורה אחרונה"]}),
    revision:JSON.stringify({corners:frame(600,800),lines:[{source:2,text:"שורה שלישית",box},{source:0,text:"שורה ראשונה",box},{source:null,text:"שורה אחרונה",box}]})});
  expect(record).toMatchObject({item_id:"demo-own-1-00001",page_size_px:[600,800],removed:["b2"],missing_prompts:["שורה אחרונה"],count_confirmed:true,
    lines:[{ref:"h-box",from:"proposal",text:"שורה שלישית"},{ref:"b1",from:"extracted"},{ref:null,from:"added",text:"שורה אחרונה"}]});
  expect(JSON.stringify(record)).not.toMatch(/image|jpeg|base64/i);
  const scaled=pageRecord({page_id:"p".repeat(64),width:300,height:400,answered_at:"t",count_confirmed:1,rectification:null,
    hints:JSON.stringify({sourcePx:[600,800],refs:[],sources:[]}),
    revision:JSON.stringify({corners:frame(300,400),lines:[{source:null,text:"א",box:[[10,20],[110,20],[110,40],[10,40]]}]})});
  expect(scaled).toMatchObject({page_size_px:[600,800],stored_size_px:[300,400],corners:frame(600,800),
    lines:[{quad:[[20,40],[220,40],[220,80],[20,80]]}]});
});
