import { test, expect } from "@playwright/test";
import sharp from "sharp";
import { frame, projectedRevision, type Revision } from "../../src/shared/complete-lines";

for(const lang of ["he","en"]) test("complete a page in "+lang,async({page})=>{
  const mobile=lang==="he";
  const stream=mobile?"owner":"public";
  await page.setViewportSize({width:mobile?360:1150,height:900});
  const id="a".repeat(64),initial={id,...(mobile?{hints:{expected:2,checkCount:true,sources:["projection"],done:[frame(60,30)],outside:2,reasons:["edge_clip"]}}:{}),width:600,height:800,corners:frame(600,800),
    lines:[{source:0,text:"שורה",box:[[80,130],[490,130],[490,170],[80,170]]}]};
  const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800">'+
    '<rect width="600" height="800" fill="#fff"/><path d="M90 150h380 M110 330h320" stroke="#343965" stroke-width="7"/></svg>')).png().toBuffer();
  let saved:Revision|undefined;
  await page.route("**/api/config",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),openContribution:true}});
  });
  await page.route("**/api/batches",r=>r.fulfill({json:{batches:[]}}));
  await page.route("**/api/hw-rating",r=>r.fulfill({json:{sessions:[]}}));
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000002",isAdmin:mobile,hwOnly:!mobile,termsCurrent:true,openConsentCurrent:true}}));
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{tasks:[],publicPages:1,...(mobile?{privatePages:1}:{})}}));
  await page.route("**/api/complete-lines/"+stream+"/next",r=>r.fulfill({json:{page:saved?null:initial}}));
  await page.route("**/api/complete-lines/"+stream+"/"+id+"/image",r=>r.fulfill({body:png,contentType:"image/png"}));
  await page.route("**/api/complete-lines/"+stream+"/"+id+"/answer",r=>{
    saved=r.request().postDataJSON();
    return r.fulfill({json:{ok:true}});
  });
  await page.goto("/app/?lang="+lang+"#tasks");
  await page.locator(mobile?'a[href="#task/lines/owner"]':'a[href="#task/lines"]').click();
  if(mobile) {
    await expect(page.locator(".lc-list")).toContainText("בדיקת קצוות");
    await expect(page.getByText(/מחוץ לצילום 2/)).toBeVisible();
    const toggle=page.getByRole("button",{name:"שורות שאושרו"});
    await expect(toggle).toHaveAttribute("aria-pressed","true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed","false");
  }
  await expect(page.locator(".lc-input textarea")).toHaveValue("שורה");
  await expect(page.locator(".lc-stage canvas")).toBeVisible();
  const action=(he:string,en:string)=>page.getByRole("button",{name:mobile?he:en,exact:true}).click();
  const drag=async(x:number,y:number,endX:number,endY:number)=>{
    const box=(await page.locator(".lc-stage canvas").boundingBox())!;
    if(mobile){
      const cdp=await page.context().newCDPSession(page);
      for(const [type,u,v] of [["touchStart",x,y],["touchMove",endX,endY],["touchEnd",endX,endY]] as const)
        await cdp.send("Input.dispatchTouchEvent",{type,touchPoints:type==="touchEnd"?[]:[{x:box.x+box.width*u,y:box.y+box.height*v}]});
      await cdp.detach();
      return;
    }
    await page.mouse.move(box.x+box.width*x,box.y+box.height*y);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*endX,box.y+box.height*endY,{steps:5});
    await page.mouse.up();
  };
  await drag(80/600,130/800,.09,.13);
  await page.locator(".lc-input textarea").fill("שורה מתוקנת");
  await action("הוספת שורה","Add line");
  await drag(.14,.38,.8,.44);
  await page.locator(".lc-input textarea").fill("עוד שורה");
  await expect(page.locator(".lc-list button")).toHaveCount(2);
  await action("יישור ותצוגה","Deskew preview");
  const mini=page.locator(".lc-live canvas");
  await expect(mini).toBeVisible();
  await expect(page.locator(".lc-knob")).toHaveCount(4);
  expect(await page.locator(".lc-scroll").evaluate(el=>el.scrollHeight<=el.clientHeight+1)).toBe(true);
  await expect.poll(()=>mini.evaluate(el=>(el as HTMLCanvasElement).height)).toBe(420);
  const pixels=()=>mini.evaluate(el=>(el as HTMLCanvasElement).toDataURL());
  const before=await pixels();
  await drag(.006,.006,.05,.06);
  await expect.poll(pixels).not.toBe(before);
  const knob=page.locator(".lc-knob").nth(1);
  await knob.press("Shift+ArrowLeft");
  await expect.poll(()=>knob.evaluate(el=>el.style.left)).not.toBe("100%");
  if(process.env.LINES_SHOTS)await page.screenshot({path:process.env.LINES_SHOTS+"/"+lang+"-corners.png",fullPage:true});
  await action("החל יישור","Apply deskew");
  const view=page.locator(".lc-stage canvas");
  await expect(view).toHaveAttribute("aria-label",mobile?"תצוגה מיושרת":"Rectified preview");
  expect(await view.evaluate(el=>(el as HTMLCanvasElement).getContext("2d")!.getImageData(300,400,1,1).data[3])).toBe(255);
  expect(await view.evaluate(el=>{
    const c=el as HTMLCanvasElement;
    const px=c.getContext("2d")!.getImageData(0,0,c.width,c.height).data;
    return px.some((v,i)=>i%4===0 && v===2 && px[i+1]===87 && px[i+2]===206);
  })).toBe(true);
  await expect(page.locator(".lc-knob")).toHaveCount(0);
  await action("סיבוב ימינה 1°","Rotate right 1°");
  await action("הוספת שורה","Add line");
  await drag(.2,.54,.7,.61);
  await page.locator(".lc-input textarea").fill("שורה מיושרת");
  await action("עריכה","Edit");
  await action("טקסט על הדף","Overlay text");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  if(process.env.LINES_SHOTS)await page.screenshot({path:process.env.LINES_SHOTS+"/"+lang+".png",fullPage:true});
  if(mobile) {
    await action("שמירה והמשך","Save and continue");
    await expect(page.locator(".lc-status")).toContainText("אשרו");
    expect(saved).toBeUndefined();
    await page.getByRole("checkbox").check();
  }
  await action("שמירה והמשך","Save and continue");
  await expect.poll(()=>saved?.lines.length).toBe(3);
  expect(saved!.lines.map(l=>l.text)).toEqual(["שורה מתוקנת","עוד שורה","שורה מיושרת"]);
  expect(saved!.lines[1]!.source).toBeNull();
  const [a,b]=saved!.lines[1]!.box;
  expect(b[1]-a[1]).toBeGreaterThan(4);
  expect(saved!.lines[0]!.box[0][0]).toBeLessThan(70);
  expect(saved!.corners[0][0]).toBeGreaterThan(20);
  expect(saved!.corners[1][0]).toBe(590);
  const projection=projectedRevision(saved!);
  const drawn=projection.boxes[2]!;
  expect(drawn[0][0]/projection.width).toBeCloseTo(.2,2);
  expect(drawn[0][1]/projection.height).toBeCloseTo(.54,2);
  expect(drawn[2][0]/projection.width).toBeCloseTo(.7,2);
  expect(drawn[2][1]/projection.height).toBeCloseTo(.61,2);
  await expect(page.locator(".lc-stage")).toHaveCount(0);
});

test("the owner places a page package's missing lines",async({page})=>{
  await page.setViewportSize({width:360,height:900});
  const id="b".repeat(64);
  const initial={id,width:600,height:800,corners:frame(600,800),
    hints:{expected:3,checkCount:true,sources:["extracted","proposal"],refs:["b1","h1"],item:"demo-own-1-00001",missing:["שורה חסרה","עוד שורה חסרה"]},
    lines:[{source:0,text:"שורה קיימת",box:[[80,130],[490,130],[490,170],[80,170]]},{source:1,text:"הצעה",box:[[80,230],[490,230],[490,270],[80,270]]}]};
  const png=await sharp({create:{width:600,height:800,channels:3,background:"white"}}).png().toBuffer();
  let saved:Revision|undefined;
  await page.route("**/api/config",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),openContribution:true}});
  });
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000002",isAdmin:true,hwOnly:false,termsCurrent:true,openConsentCurrent:true}}));
  await page.route("**/api/batches",r=>r.fulfill({json:{batches:[]}}));
  await page.route("**/api/hw-rating",r=>r.fulfill({json:{sessions:[]}}));
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{tasks:[],publicPages:0,privatePages:1}}));
  await page.route("**/api/complete-lines/owner/next",r=>r.fulfill({json:{page:saved?null:initial}}));
  await page.route("**/api/complete-lines/owner/"+id+"/image",r=>r.fulfill({body:png,contentType:"image/png"}));
  await page.route("**/api/complete-lines/owner/"+id+"/answer",r=>{saved=r.request().postDataJSON();return r.fulfill({json:{ok:true}});});
  await page.goto("/app/?lang=he#task/lines/owner");
  const field=page.locator(".lc-input textarea"),missing=page.locator(".lc-missing button");
  await expect(missing).toHaveText(["שורה חסרה","עוד שורה חסרה"]);
  // An existing box keeps its text.
  await missing.first().click();
  await expect(field).toHaveValue("שורה קיימת");
  await expect(page.locator(".lc-status")).toContainText("הוספת שורה");
  await page.getByRole("button",{name:"הוספת שורה",exact:true}).click();
  const box=(await page.locator(".lc-stage canvas").boundingBox())!;
  const cdp=await page.context().newCDPSession(page);
  for(const [type,u,v] of [["touchStart",.14,.5],["touchMove",.8,.56],["touchEnd",.8,.56]] as const)
    await cdp.send("Input.dispatchTouchEvent",{type,touchPoints:type==="touchEnd"?[]:[{x:box.x+box.width*u,y:box.y+box.height*v}]});
  await cdp.detach();
  await missing.first().click();
  await expect(field).toHaveValue("שורה חסרה");
  await expect(missing.first()).toHaveAttribute("aria-pressed","true");
  await field.fill("שורה חסרה, כפי שנכתבה");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:"test-results/complete-page-missing.png",fullPage:true});
  await page.getByRole("checkbox").check();
  await page.getByRole("button",{name:"שמירה והמשך",exact:true}).click();
  await expect.poll(()=>saved?.lines.length).toBe(3);
  expect(saved!.lines.map(l=>[l.source,l.text])).toEqual([[0,"שורה קיימת"],[1,"הצעה"],[null,"שורה חסרה, כפי שנכתבה"]]);
});
