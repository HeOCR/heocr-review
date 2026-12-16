import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { TASK_KINDS } from "../../src/shared/public-tasks";
import { frame, type Revision } from "../../src/shared/complete-lines";

const id="a".repeat(64), ticket="b".repeat(64);
const phone={width:375,height:812};
const sample="שלום־עולם – יו״ר ג׳ — יום";
test.use({viewport:phone,isMobile:true,hasTouch:true});

async function setup(page:Page){
  await page.route("**/api/config",async r=>{
    const response=await r.fetch();
    await r.fulfill({response,json:{...await response.json(),openContribution:true}});
  });
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000001",termsCurrent:true,openConsentCurrent:true,hwOnly:true,isAdmin:false}}));
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{tasks:TASK_KINDS.map(kind=>({kind,queued:10,reserve:0})),publicPages:1,plenaryLines:1}}));
}
async function touchTargets(page:Page){
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  const undersized=await page.locator(".task-help:visible, main :is(button,a,summary,textarea):visible").evaluateAll(els=>
    els.filter(el=>el.getBoundingClientRect().width<44 || el.getBoundingClientRect().height<44).map(el=>el.textContent));
  expect(undersized).toEqual([]);
}
async function keyboard(page:Page,lang:string){
  const field=page.locator("textarea");
  await field.tap();
  await field.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(1,1));
  // Emulate the reduced usable viewport, without a real keyboard or account.
  if(lang==="en"){
    // Model an overlay keyboard with the layout viewport still 812px high.
    await page.evaluate(()=>{
      const v=window.visualViewport!;
      Object.defineProperty(v,"height",{value:340,configurable:true});
      v.dispatchEvent(new Event("resize"));
    });
    await expect.poll(()=>field.evaluate(el=>el.getBoundingClientRect().bottom)).toBeLessThan(340);
    await page.evaluate(()=>{
      const v=window.visualViewport!;
      Reflect.deleteProperty(v,"height");
      v.dispatchEvent(new Event("resize"));
    });
  }
  await page.setViewportSize({width:375,height:340});
  await expect(field).toBeInViewport({ratio:1});
  await page.locator(".point-toggle").tap();
  await expect(field).toBeInViewport({ratio:1});
  await expect(page.locator(".point-grid")).toBeInViewport({ratio:1});
  await touchTargets(page);
  const key=(he:string,en:string)=>page.getByRole("button",{name:lang==="he"?he:en,exact:true}).tap();
  await key("שין ימנית","Shin dot");
  await key("קמץ","Qamats");
  await expect(field).toHaveValue("שָׁ"+sample.slice(1));
  await expect(field).toBeFocused();
  await key("מחיקת סימן ניקוד","Remove last point");
  await expect(field).toHaveValue("שׁ"+sample.slice(1));
  await page.locator(".point-toggle").tap();
  await page.setViewportSize(phone);
}

for(const lang of ["he","en"]){
  test("public phone tasks and pointed input in "+lang,async({page})=>{
    await setup(page);
    const png=await sharp({create:{width:600,height:80,channels:3,background:"white"}}).png().toBuffer();
    const src="data:image/png;base64,"+png.toString("base64");
    await page.route("**/api/public-tasks/*/next*",r=>{
      const kind=new URL(r.request().url()).pathname.split("/")[3];
      const fix=kind==="niqqud"||kind==="correct";
      return r.fulfill({json:{task:{kind,id,ticket,images:kind==="pair"?[src,src]:[src],
        prompt:fix||kind==="verify"?sample:null,variant:fix?"שלום":null}}});
    });
    const answers:string[]=[];
    await page.route("**/api/public-tasks/"+id+"/answer",r=>{
      answers.push(r.request().postDataJSON().answer);
      return r.fulfill({json:{ok:true}});
    });
    for(const kind of [...TASK_KINDS,"correct/plenary"]){
      await page.goto("/app/?lang="+lang+"#task/"+kind);
      await expect(page.locator(".stream-item img").first()).toBeVisible();
      await touchTargets(page);
      if(["correct","niqqud","transcribe","correct/plenary"].includes(kind)){
        if(kind==="transcribe")await page.locator("textarea").fill(sample);
        await keyboard(page,lang);
        const next=answers.length+1;
        await page.locator(".stream-task button.primary").tap();
        await expect.poll(()=>answers.length).toBe(next);
        expect(answers.at(-1)).toBe("שׁ"+sample.slice(1));
      }
    }
  });

  test("short line crop has four independently draggable grips in "+lang,async({page})=>{
    await setup(page);
    const width=900,height=100;
    const png=await sharp({create:{width,height,channels:3,background:"white"}}).png().toBuffer();
    const initial={id,width,height,corners:frame(width,height),lines:[{source:0,text:sample,box:[[80,18],[760,18],[760,82],[80,82]]}]};
    let saved:Revision|undefined;
    const api="**/api/complete-lines/public/";
    await page.route(api+"next",r=>r.fulfill({json:{page:saved?null:initial}}));
    await page.route(api+id+"/image",r=>r.fulfill({body:png,contentType:"image/png"}));
    await page.route(api+id+"/answer",r=>{saved=r.request().postDataJSON();return r.fulfill({json:{ok:true}});});
    await page.goto("/app/?lang="+lang+"#task/lines");
    await page.locator(".lc-deskew").tap();
    await touchTargets(page);
    const grips=page.locator(".lc-knob");
    await expect(grips).toHaveCount(4);
    const cdp=await page.context().newCDPSession(page);
    for(const [i,[dx,dy]] of [[8,5],[-8,5],[-8,-5],[8,-5]].entries()){
      const grip=grips.nth(i);
      const box=(await grip.boundingBox())!;
      const x=box.x+22,y=box.y+22;
      expect(await grip.evaluate((el,[u,v])=>document.elementFromPoint(u!,v!)===el,[x,y])).toBe(true);
      await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
      await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x+dx!,y:y+dy!}]});
      await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await expect.poll(async()=>Math.abs((await grip.boundingBox())!.y-box.y)).toBeGreaterThan(3);
    }
    await cdp.detach();
    await page.getByRole("button",{name:lang==="he"?"החל יישור":"Apply deskew"}).tap();
    await keyboard(page,lang);
    await page.getByRole("button",{name:lang==="he"?"שמירה והמשך":"Save and continue"}).tap();
    await expect.poll(()=>saved?.lines[0]?.text).toBe("שׁ"+sample.slice(1));
    for(const [x,y] of saved!.corners)expect(x>0&&x<width&&y>0&&y<height).toBe(true);
  });
}
