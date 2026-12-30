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
  await expect(page.locator(".stream-list a")).toHaveCount(TASK_KINDS.length+1);
  await expect(page.locator('.stream-list a[href="#task/handwriting/hw-r13-demo"]')).toContainText("R13");
  await expect(page.locator(".stream-list a").first()).toContainText(lang==="he"?"כדקה":"min");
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
  await expect(page.locator(".task-dedication")).toBeVisible();
  await page.locator(".task-help").click();
  await expect(page.locator("dialog.task-rules")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog.task-rules")).toHaveCount(0);
  await expect(page.locator(".stream-task textarea")).toHaveValue("עץ");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.locator(".stream-task button.primary").click();
  await expect.poll(()=>sent).toEqual({ticket,answer:"עץ"});
  await expect(page.locator(".stream-task textarea")).toHaveCount(0);
});

test("a blind letter in the public stream submits identification, score and flags together",async({page})=>{
  await page.setViewportSize({width:360,height:800});
  await page.route("**/api/config",async route=>{
    const r=await route.fetch();
    await route.fulfill({response:r,json:{...await r.json(),openContribution:true}});
  });
  await page.route("**/api/me",route=>route.fulfill({json:{reviewerId:"rv_00000002",termsCurrent:true,isAdmin:false,hwOnly:true,openConsentCurrent:true}}));
  const id="c".repeat(64),ticket="d".repeat(64);
  const task={kind:"letter",prompt:null,variant:null,ticket,id,attribution:"Visible credit",
    images:["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="]};
  let sent:unknown;
  await page.route("**/api/public-tasks",route=>route.fulfill({json:{tasks:[{kind:"letter",queued:120,reserve:0}]}}));
  await page.route("**/api/public-tasks/letter/next",route=>route.fulfill({json:{task:sent?null:task}}));
  await page.route("**/api/public-tasks/"+id+"/answer",route=>{
    sent=route.request().postDataJSON();
    return route.fulfill({json:{ok:true}});
  });
  await page.goto("/app/#tasks");
  await page.locator('.stream-list a[href="#task/letter"]').click();
  const panel=page.locator(".hw-letter-panel");
  await expect(page.getByText("Visible credit")).toBeVisible();
  await expect(panel.locator(".primary")).toBeDisabled();
  await panel.getByRole("button",{name:"ם",exact:true}).click();
  await expect(panel.locator(".primary")).toBeDisabled();
  await panel.locator(".hw-letter-score button").nth(3).click();
  await panel.locator(".hw-letter-flags button").first().click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await panel.locator(".primary").click();
  await expect.poll(()=>sent).toEqual({ticket,answer:{value:4,letter:{identification:"ם",flags:["extra_stroke"]}}});
});

for(const admin of [false,true]) test("one task hub, account permissions and uploads for "+(admin?"admins":"volunteers"),async({page})=>{
  await page.setViewportSize({width:360,height:780});
  await page.route("**/api/config",r=>r.fulfill({json:{openContribution:true,openIntake:true,contributorEnabled:true,notebook:true,environment:"production"}}));
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000012",isAdmin:admin,hwOnly:!admin,
    termsCurrent:true,openConsentCurrent:true,refCorrect:admin}}));
  await page.route("**/api/batches",r=>r.fulfill({json:{batches:[]}}));
  await page.route("**/api/ref-correct",r=>r.fulfill({json:{rounds:[{lines:30,reviewed:5,status:"open"}]}}));
  await page.route("**/api/hw-rating",r=>r.fulfill({json:{sessions:[{total:100,completed:4,status:"open"}]}}));
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{tasks:TASK_KINDS.map(kind=>({kind,queued:200,reserve:16}))}}));
  await page.goto("/app/?lang=he#open");
  await expect(page.locator("#nav > *")).toHaveCount(3);
  await expect(page.locator("#nav > a")).toHaveText(["משימות","העלאת דפים"]);
  await expect(page.locator("#foot a[href='#conventions']")).toHaveCount(1);
  await expect(page.locator(".hub-card[href^='#task/'] .hub-minutes")).toHaveCount(TASK_KINDS.length);
  await expect(page.locator(".hub-contribute").getByText("משימות תרומה")).toBeVisible();
  await expect(page.locator(".hub-card[href='#task/correct']")).toContainText("כולל הקלדה");
  await expect(page.locator(".hub-public .hub-left")).toHaveCount(0);
  if(admin) await expect(page.locator(".hub-card[href='#rc'] .hub-left")).toContainText("25");
  await page.locator("#nav summary").click();
  for(const hash of ["admin","settings"]) {
    const link=page.locator("#nav a[href='#"+hash+"']");
    if(admin) await expect(link).toBeVisible();
    else await expect(link).toHaveCount(0);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.keyboard.press("Escape");
  await expect(page.locator("#nav details[open]")).toHaveCount(0);
  await page.locator("#nav a[href='#uploads']").click();
  await expect(page.locator('a[href="/contribute?lang=he"]')).toBeVisible();
  await expect(page.locator('a[href="#notebook"]')).toHaveCount(admin?0:1);
  await page.locator("#nav a[href='#tasks']").click();
  await expect(page.locator(".hub-title")).toHaveText("משימות");
});

for (const lang of ["he","en"]) test("verify or correct a line retains its own stream in "+lang,async({page})=>{
  await page.setViewportSize({width:360,height:800});
  await page.route("**/api/config",async route=>{
    const r=await route.fetch();
    await route.fulfill({response:r,json:{...await r.json(),openContribution:true}});
  });
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{tasks:[],plenaryLines:217}}));
  await page.goto("/app/?lang="+lang+"#tasks");
  const label=lang==="he"?"בדיקה ותיקון של שורה":"Verify or correct a line";
  const link=page.locator('.stream-list a[href="#task/correct/plenary"]');
  await expect(link).toContainText(label);
  await expect(link).toContainText(lang==="he"?"כולל הקלדה":"Includes typing");
  await link.click();
  await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem("heocr-review.after-sign-in"))).toBe("task/correct/plenary");
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000002",termsCurrent:true,isAdmin:false,hwOnly:true,openConsentCurrent:true}}));
  const task={id:"8".repeat(64),ticket:"9".repeat(64),kind:"correct",prompt:"עלה",variant:"עץ",
    images:["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="]};
  await page.route("**/api/public-tasks/correct/next?round=plenary",r=>r.fulfill({json:{task}}));
  await page.reload();
  await expect(page.locator(".stream-task h1")).toHaveText(label);
  await expect(page.locator(".stream-task img")).toHaveCount(1);
  await expect(page.locator(".stream-task textarea")).toHaveValue("עלה");
  await page.locator(".stream-task .rc-chip").last().click();
  await expect(page.locator(".stream-task textarea")).toHaveValue("עץ");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

for (const [lang,none] of [["he","אין כרגע משימות פתוחות"],["en","No open tasks right now"]] as const) test("an empty task list says so in "+lang,async({page})=>{
  await page.setViewportSize({width:360,height:800});
  await page.route("**/api/config",async route=>{
    const r=await route.fetch();
    await route.fulfill({response:r,json:{...await r.json(),openContribution:true}});
  });
  await page.route("**/api/public-tasks",route=>route.fulfill({json:{tasks:[]}}));
  await page.goto("/app/?lang="+lang+"#tasks");
  await expect(page.getByText(none)).toBeVisible();
  await page.screenshot({path:test.info().outputPath("empty-tasks-"+lang+".png"),fullPage:true});
});

test("an answer refused at the daily limit is kept on screen with the reason",async({page})=>{
  await page.setViewportSize({width:360,height:800});
  await page.route("**/api/config",async route=>{
    const r=await route.fetch();
    await route.fulfill({response:r,json:{...await r.json(),openContribution:true}});
  });
  await page.route("**/api/me",route=>route.fulfill({json:{reviewerId:"rv_00000002",termsCurrent:true,isAdmin:false,hwOnly:true,openConsentCurrent:true}}));
  const id="e".repeat(64);
  const task={kind:"transcribe",prompt:null,variant:null,ticket:"f".repeat(64),id,
    images:["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="]};
  await page.route("**/api/public-tasks/transcribe/next",route=>route.fulfill({json:{task}}));
  await page.route("**/api/public-tasks/"+id+"/answer",route=>route.fulfill({status:429,json:{error:"daily_limit"}}));
  await page.goto("/app/?lang=en#task/transcribe");
  await page.locator(".stream-task textarea").fill("שורה מומצאת");
  await page.locator(".stream-task button.primary").click();
  await expect(page.getByText(/number of answers you can send in a day. This answer was not saved/)).toBeVisible();
  await expect(page.locator(".stream-task textarea")).toHaveValue("שורה מומצאת");
  await expect(page.locator(".stream-task textarea")).toBeEnabled();
});
