import { expect, test, type Page } from "@playwright/test";
import { OPEN_CONSENT, OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";

// Invented, in-memory lines. Neither real scans nor an active control key are fixtures.
const image="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const lines=Array.from({length:5},(_,i)=>({image,readings:["דג","רג"],correct:i%2}));
const me={reviewerId:"rv_00000002",termsCurrent:false,isAdmin:false,hwOnly:true,openConsentCurrent:false};

async function mock(page:Page, signed=false) {
  await page.route("**/api/config",r=>r.fulfill({json:{
    environment:"production",openContribution:true,googleClientId:"invented",githubAuth:true}}));
  await page.route("**/api/me",r=>r.fulfill(signed?{json:{...me,termsCurrent:true,openConsentCurrent:true}}:
    {status:401,json:{error:"sign_in_required"}}));
  await page.route("**/api/public-tasks/trial",r=>r.fulfill({json:{lines}}));
  await page.route("**/api/public-tasks/progress",r=>r.fulfill({json:{lines:1234}}));
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{
    tasks:[{kind:"transcribe",queued:200,reserve:500}],publicPages:50,pickLines:1001,chooseLines:1001,typeLines:1001}}));
  await page.route("**/api/pick-one/public/next",r=>r.fulfill({json:{item:null}}));
}

for (const lang of ["he","en"] as const) test("five local choices and return through consent in "+lang,async({page,context})=>{
  await page.setViewportSize({width:375,height:812});
  await mock(page);
  await page.goto("/app/?lang="+lang+"#open");
  const choices=page.locator(".trial-option");
  await expect(choices).toHaveCount(2);
  await expect(page.getByText(OPEN_CONSENT[lang].body)).toHaveCount(0);
  const saved=()=>page.evaluate(()=>[JSON.stringify(localStorage),JSON.stringify(sessionStorage)]);
  const before=await saved();
  await page.evaluate(()=>document.fonts.ready);
  await context.setOffline(true);
  const requests:string[]=[];
  page.on("request",r=>requests.push(r.url()));
  for (let i=0;i<5;i++) {
    await expect(page.locator(".trial-scan img")).toHaveAccessibleName(new RegExp(String(i+1)));
    await choices.first().press("Enter");
    await expect(page.locator(".trial-result mark")).toHaveText(i%2?"ר":"ד");
    await expect(page.locator(".trial h1")).toBeFocused();
    if (i===1) {
      await page.locator("#nav button").click();
      await expect(page.locator(".trial-step")).toContainText("3");
      await page.locator("#nav button").click();
    }
  }
  await expect(page.locator(".trial-end")).toBeVisible();
  await expect(page.locator(".trial-auth p").first()).toHaveText(OPEN_CONSENT[lang].body);
  await expect(page.locator(".trial-providers button")).toHaveAccessibleName(/Google/);
  await expect(page.locator(".trial-providers a")).toHaveAccessibleName(/GitHub/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  expect(await saved()).toEqual(before);
  expect(requests).toEqual([]);
  await context.setOffline(false);
  // Same tab, as for a GitHub callback. No consent receipt until the person explicitly submits it.
  await page.route("**/api/auth/github/start",r=>r.fulfill({status:303,headers:{Location:"/app/"}}));
  await page.route("**/api/me",r=>r.fulfill({json:me}));
  const receipts:unknown[]=[];
  await page.route("**/api/me/open-consent",r=>{
    receipts.push(r.request().postDataJSON());
    return r.fulfill({json:{...me,openConsentCurrent:true}});
  });
  await page.locator(".trial-providers a").click();
  await expect(page.locator("form.open-consent")).toBeVisible();
  expect(receipts).toEqual([]);
  await page.getByRole("checkbox").check();
  await page.locator(".open-consent button.primary").click();
  await expect(page).toHaveURL(/#task\/pick\/public$/);
  await expect(page.locator(".pick-one")).toBeVisible();
  expect(receipts).toEqual([{version:OPEN_CONSENT_VERSION,copySha256:openConsentHash(lang),language:lang,accept:true}]);
});

test("a signed-in visitor sees short choices before typing and a shared total",async({page})=>{
  await mock(page,true);
  await page.goto("/app/#open");
  await expect(page.locator(".hub-progress")).toContainText("1,234");
  await expect(page.locator(".trial")).toHaveCount(0);
  const cards=page.locator(".hub-public .hub-card");
  await expect(cards.first()).toHaveAttribute("href","#task/pick/public");
  await expect(cards.nth(1)).toHaveAttribute("href","#task/choose/public");
  await expect(cards.locator(".hub-example")).toHaveCount(5);
  await expect(page.locator(".hub-public")).not.toContainText("1,000+");
});

test("Google loads only on request and returns a consenting volunteer to a reading",async({page})=>{
  await mock(page);
  let loads=0;
  await page.route("https://accounts.google.com/gsi/client",r=>{
    loads++;
    return r.fulfill({contentType:"text/javascript",body:`
      window.google={accounts:{id:{
        initialize(opts){this.done=opts.callback},
        renderButton(el){
          const button=document.createElement("button");
          button.textContent="Mock provider";
          button.onclick=()=>this.done({credential:"invented"});
          el.append(button);
        }
      }}};`});
  });
  await page.route("**/api/auth/google",r=>r.fulfill({json:{...me,openConsentCurrent:true}}));
  await page.goto("/app/#open");
  await page.locator(".trial-skip").click();
  expect(loads).toBe(0);
  await page.locator(".trial-providers button").click();
  await page.getByText("Mock provider").click();
  await expect(page.locator(".pick-one")).toBeVisible();
  expect(loads).toBe(1);
});

test("a legacy invitation still opens sign-in directly",async({page})=>{
  await mock(page);
  await page.route("**/api/config",r=>r.fulfill({json:{openContribution:true,githubAuth:true,environment:"production"}}));
  await page.goto("/app/?lang=en#hw/join/invented");
  await expect(page.getByText(OPEN_CONSENT.en.body)).toBeVisible();
  await expect(page.locator(".trial")).toHaveCount(0);
  await expect(page).toHaveURL(/#open$/);
});
