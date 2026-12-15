import { test, expect } from "@playwright/test";
import { TASK_KINDS } from "../../src/shared/public-tasks";

for (const lang of ["he","en"]) test("public task discovery and correction in "+lang,async({page})=>{
  await page.setViewportSize({width:360,height:800});
  await page.addInitScript(l=>localStorage.setItem("heocr-review.prefs.v1",JSON.stringify({lang:l})),lang);
  await page.route("**/api/config",async route=>{
    const r=await route.fetch();
    await route.fulfill({response:r,json:{...await r.json(),openContribution:true}});
  });
  await page.route("**/api/public-tasks",route=>route.fulfill({json:{rounds:[{kind:"handwriting",id:"hw-r13-demo",n:75}],tasks:TASK_KINDS.map(kind=>({kind,queued:200,reserve:50}))}}));
  await page.goto("/app/#tasks");
  await expect(page.locator(".stream-list a")).toHaveCount(8);
  await expect(page.locator('.stream-list a[href="#task/handwriting/hw-r13-demo"]')).toContainText("R13");
  await expect(page.locator(".stream-list a").first()).toContainText(lang==="he"?"דקות":"min");
  await page.locator('.stream-list a[href="#task/correct"]').click();
  await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem("heocr-review.after-sign-in"))).toBe("task/correct");
  await page.route("**/api/me",route=>route.fulfill({json:{reviewerId:"rv_00000002",termsCurrent:true,isAdmin:false,hwOnly:true,openConsentCurrent:true}}));
  const id="a".repeat(64),ticket="b".repeat(64);
  const task={attribution:"Example credit · CC BY 4.0",kind:"correct",prompt:"עלה",variant:"עץ",ticket,id,
    images:["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="]};
  let sent:unknown;
  await page.route("**/api/public-tasks/correct/next",route=>route.fulfill({json:{task:sent?null:task}}));
  await page.route("**/api/public-tasks/"+id+"/answer",route=>{
    sent=route.request().postDataJSON();
    return route.fulfill({json:{ok:true}});
  });
  await page.reload();
  await expect(page.getByText("Example credit · CC BY 4.0")).toBeVisible();
  await expect(page.locator(".task-dedication")).toHaveText(lang==="he" ?
    "התשובות שלך משוחררות לנחלת הכלל (CC0)" : "Your answers are dedicated to the public domain (CC0)");
  await expect(page.locator(".stream-task textarea")).toHaveValue("עלה");
  await page.locator(".stream-task .rc-chip").last().click();
  await expect(page.locator(".stream-task textarea")).toHaveValue("עץ");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.locator(".stream-task button.primary").click();
  await expect.poll(()=>sent).toEqual({ticket,answer:"עץ"});
  await expect(page.locator(".stream-task textarea")).toHaveCount(0);
});
