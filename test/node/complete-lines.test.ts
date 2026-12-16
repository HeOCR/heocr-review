import {createHash} from "node:crypto";
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import sharp from "sharp";
import {expect,it} from "vitest";
import {frame} from "../../src/shared/complete-lines";
import {prepareLines} from "../../scripts/import-complete-lines";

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
