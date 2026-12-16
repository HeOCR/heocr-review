import { expect, test } from "@playwright/test";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";

for (const lang of ["he", "en"] as const) {
  test("one account receipt, explicit guardian branch and task return in " + lang, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.addInitScript(l => {
      localStorage.setItem("heocr-review.prefs.v1", JSON.stringify({lang:l}));
      localStorage.setItem("heocr-review.contributor.language.v1", l);
    }, lang);
    const me = { reviewerId:"rv_00000002", termsCurrent:false, isAdmin:false, hwOnly:true, openConsentCurrent:false };
    const receipts: unknown[] = [];
    let enrolments = 0, next = 0;
    await page.route("**/api/config", async route => {
      const response = await route.fetch();
      await route.fulfill({response, json:{...await response.json(), openContribution:true, contributorEnabled:true}});
    });
    await page.route("**/api/me", r => r.fulfill({json:me}));
    await page.route("**/api/public-tasks", r => r.fulfill({json:{tasks:[{kind:"correct",queued:200,reserve:0}]}}));
    await page.route("**/api/public-tasks/correct/next", r => {
      next++;
      return r.fulfill({json:{task:null}});
    });
    await page.route("**/api/contributor/v1/enrolments", r => {
      enrolments++;
      return r.fulfill({json:{enrolments:[],signup:{guardianOnly:true,version:"fixture",
        guardian:{[lang]:{text:"Guardian agreement",sha256:"a".repeat(64)}}}}});
    });
    await page.route("**/api/me/open-consent", r => {
      receipts.push(r.request().postDataJSON());
      me.openConsentCurrent = me.termsCurrent = true;
      return r.fulfill({json:me});
    });
    await page.goto("/app/#tasks");
    await expect(page.locator(".hub-title")).toBeVisible();
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    await page.locator('a[href="#task/correct"]').click();
    const check = page.getByRole("checkbox", {name:/CC0/});
    const submit = page.locator("form button[type=submit]");
    await expect(check).not.toBeChecked();
    await expect(submit).toBeDisabled();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    expect(enrolments).toBe(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    const secondary = page.locator(".guardian-choice");
    const primary = (await submit.boundingBox())!;
    expect((await secondary.boundingBox())!.y).toBeGreaterThanOrEqual(primary.y + primary.height);
    await secondary.press("Enter");
    await expect(page.getByRole("textbox")).toBeVisible();
    await expect(page.getByText("Guardian agreement")).toBeVisible();
    await page.getByRole("button",{name:lang==="he"?"חזרה":"Back",exact:true}).click();
    await expect(check).not.toBeChecked();
    expect(receipts).toHaveLength(0);
    expect(next).toBe(0);
    await check.check();
    await submit.click();
    await expect.poll(()=>next).toBe(1);
    expect(receipts).toEqual([{accept:true,version:OPEN_CONSENT_VERSION,copySha256:openConsentHash(lang),language:lang}]);
    await page.goto("/app/#contributor");
    await expect(page.locator(".hub-title")).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".hub-title")).toBeVisible();
    await expect(check).toHaveCount(0);
    expect(receipts).toHaveLength(1);
  });
}
