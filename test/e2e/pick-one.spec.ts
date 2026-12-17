import { test, expect } from "@playwright/test";
import sharp from "sharp";
import type { PickItem } from "../../src/shared/pick-one";

for (const lang of ["he","en"]) test("owner picks readings in "+lang,async({page})=>{
  const mobile=lang==="he";
  await page.setViewportSize({width:mobile?360:1150,height:860});
  const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="70">'+
    '<rect width="1100" height="70" fill="#fff"/><path d="M40 35h700 M800 20v30 M1020 20v30" stroke="#222" stroke-width="9"/></svg>')).png().toBuffer();
  const base={a:"אבג דהו",gemini:"אבד דהו",diff:[["replace",2,3,2,3]],type:"letters",category:"letter_pair",
    letterPairs:["ג/ד ג>ד"],slices:2,total:3} as const;
  const items:PickItem[]=[
    {...base,id:"demo-00001",slice:0,sliceDone:0,sliceTotal:2,done:0} as PickItem,
    {...base,id:"demo-00002",slice:0,sliceDone:1,sliceTotal:2,done:1} as PickItem,
    {...base,id:"demo-00003",slice:1,sliceDone:0,sliceTotal:1,done:2} as PickItem];
  const answers=new Map<string,{choice:string;note:string}>();
  await page.route("**/api/config",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),openContribution:true}});
  });
  await page.route("**/api/batches",r=>r.fulfill({json:{batches:[]}}));
  await page.route("**/api/hw-rating",r=>r.fulfill({json:{sessions:[]}}));
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000002",isAdmin:true,termsCurrent:true,openConsentCurrent:true}}));
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{tasks:[],pickRounds:[{round:"demo-round",n:3}]}}));
  await page.route("**/api/pick-one/demo-round/**",r=>{
    const path=new URL(r.request().url()).pathname.split("/").slice(4);
    if (path[0]==="next") {
      const next=items.find(i=>!answers.has(i.id));
      return r.fulfill({json:{item:next??null}});
    }
    const item=items.find(i=>i.id===path[0])!;
    if (path[1]==="crop") return r.fulfill({body:png,contentType:"image/png"});
    if (path[1]==="answer") { answers.set(item.id,r.request().postDataJSON()); return r.fulfill({json:{ok:true}}); }
    return r.fulfill({json:{item:{...item,...(answers.has(item.id)?{answer:answers.get(item.id)}:{})}}});
  });
  await page.goto("/app/?lang="+lang+"#tasks");
  await page.locator('a[href="#task/pick/demo-round"]').click();
  await expect(page.locator(".po-reading mark")).toHaveText(["ג","ד"]);
  await expect(page.locator(".po-progress")).toContainText(mobile?"חלק 1 מתוך 2":"Slice 1 of 2");
  await expect(page.locator(".po-crop")).toBeVisible();
  await page.screenshot({path:`test-results/pick-one-${lang}.png`});
  await page.locator(".po-note").fill("note");
  await page.getByRole("button",{name:"2 · Gemini"}).click();
  await expect(page.locator(".po-meta")).toContainText("demo-00002");
  await page.keyboard.press("1");
  await expect(page.getByRole("status")).toContainText(mobile?"חלק 1 הושלם":"Slice 1 is done");
  await page.getByRole("button",{name:mobile?"להמשיך לחלק הבא":"Continue to the next slice"}).click();
  await expect(page.locator(".po-meta")).toContainText("demo-00003");
  await page.getByRole("button",{name:mobile?"חזרה":"Back"}).click();
  await expect(page.locator(".po-meta")).toContainText("demo-00002");
  await expect(page.locator(".po-saved")).toHaveText("1 · A");
  await page.getByRole("button",{name:mobile?"3 · אף אחת":"3 · Neither"}).click();
  await expect(page.locator(".po-meta")).toContainText("demo-00003");
  await page.keyboard.press("3");
  await expect(page.getByText(mobile?"כל השורות הושלמו.":"All lines are done.")).toBeVisible();
  expect(Object.fromEntries(answers)).toEqual({"demo-00001":{choice:"Gemini",note:"note"},
    "demo-00002":{choice:"neither",note:""},"demo-00003":{choice:"neither",note:""}});
});

test("the note field is readable in every theme",async({page})=>{
  const item={id:"demo-00001",a:"אבג",gemini:"אבד",diff:[["replace",2,3,2,3]],type:"letters",category:"letter_pair",letterPairs:[],
    slice:0,slices:1,sliceDone:0,sliceTotal:1,done:0,total:1};
  await page.route("**/api/config",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),openContribution:true}});
  });
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000002",isAdmin:true,termsCurrent:true,openConsentCurrent:true}}));
  await page.route("**/api/pick-one/demo-round/next",r=>r.fulfill({json:{item}}));
  await page.route("**/api/pick-one/demo-round/*/crop",r=>r.fulfill({status:404}));
  const colours=()=>page.locator(".po-note").evaluate(el=>{const s=getComputedStyle(el);return [s.backgroundColor,s.color];});
  // A light page on a dark system: the case that drew a dark grey field under dark text.
  await page.emulateMedia({colorScheme:"dark"});
  await page.goto("/app/?lang=en#task/pick/demo-round");
  await expect(page.locator(".po-note")).toBeVisible();
  await page.evaluate(()=>document.documentElement.setAttribute("data-theme","light"));
  expect(await colours()).toEqual(["rgb(255, 255, 255)","rgb(12, 18, 34)"]);
  await page.evaluate(()=>document.documentElement.removeAttribute("data-theme"));
  expect(await colours()).toEqual(["rgb(20, 20, 20)","rgb(236, 235, 232)"]);
  await page.emulateMedia({colorScheme:"light"});
  expect(await colours()).toEqual(["rgb(255, 255, 255)","rgb(12, 18, 34)"]);
});
