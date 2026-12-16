import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { NOTEBOOK_API } from "../../src/shared/notebook";
import { OPEN_CONSENT } from "../../src/shared/open-contribution";

async function mockCatalog(page: Page, consented = false) {
  const fixtureCode = "NB-123456789ABC";
  const pin = "1".repeat(64);
  await page.route("**/api/config", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), openContribution: true, notebook: true } });
  });
  await page.route("**/api/auth/dev", route => route.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: true, openConsentCurrent: consented } }));
  await page.route("**/api/me/open-consent", async route => {
    expect(route.request().postDataJSON()).toMatchObject({ accept: true, language: "en" });
    await route.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: true, openConsentCurrent: true } });
  });
  await page.route(`**${NOTEBOOK_API}`, route => route.fulfill({ json: { catalogSha256: pin,
    choices: [{ id:"mixed", title:{en:"Mixed",he:"מעורב"} }, { id:"story", title:{en:"Stories",he:"סיפורים"} }] } }));
  let issued = 0;
  await page.route(`**${NOTEBOOK_API}/pages`, async route => {
    const { genre, catalogSha256, count, mode } = route.request().postDataJSON();
    expect(catalogSha256).toBe(pin);
    expect(["mixed","story"]).toContain(genre);
    await route.fulfill({ json: Array.from({length:count}, () => {
      const n = issued++;
      return { page_id:"fixture-" + n, genre:"story", mode, code:n ? "NB-" + String(n).padStart(12,"0") : fixtureCode,
        title:"ספר לדוגמה " + n, author:"מחבר דמיוני", source:{rights:"public-domain"},
        lines:Array.from({length:32}, (_, index) => `שורת בדיקה בעברית עם מספר ${index + 1} וסימני פיסוק, להעתקה בכתב יד.`) };
    }) });
  });
  await page.route(`**${NOTEBOOK_API}/pages/${fixtureCode}/photo`, async route => {
    expect(route.request().headers()["content-type"]).toBe("image/jpeg");
    expect(route.request().headers()["x-notebook-privacy"]).toBe("confirmed");
    await route.fulfill({ status: 201, json: { code: fixtureCode, flag: "line_count_unavailable" } });
  });

  return fixtureCode;
}

test("a signed-in adult can choose and upload a notebook page without printing", async ({ page }) => {
  const fixtureCode = await mockCatalog(page);
  await page.goto("/app/?lang=en#notebook");
  await expect(page.getByText(OPEN_CONSENT.en.body, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const agree = page.getByRole("button", { name: OPEN_CONSENT.en.accept, exact: true });
  await expect(agree).toBeDisabled();
  await page.getByRole("checkbox", { name: /I agree to release my answers/ }).check();
  await agree.click();
  await expect(page.getByRole("heading", { name: "Notebook mode" })).toBeVisible();
  await expect(page.locator("main ol > li")).toHaveCount(0);
  await page.getByLabel("Genre").selectOption("story");
  await expect(page.locator("main ol > li")).toHaveCount(32);
  await expect(page.getByText("ספר לדוגמה 0")).toBeVisible();
  await expect(page.getByText("מחבר דמיוני")).toBeVisible();
  await expect(page.getByLabel("Page code")).toHaveValue(fixtureCode);
  const raster = await sharp({ create: { width: 60, height: 80, channels: 3, background: "white" } }).png().toBuffer();
  await page.getByLabel("Photo of your notebook page").setInputFiles({ name: "invented.png", mimeType: "image/png", buffer: raster });
  await page.getByRole("checkbox", { name: /photo shows only this page/ }).check();
  await page.getByRole("button", { name: "Upload photo" }).click();
  await expect(page.getByText("Photo received and flagged for a line-count check.")).toBeVisible();
});

for (const lang of ["he","en"]) test(`a fresh coded A4 pack on every ${lang} download`,async ({page},info) => {
  await mockCatalog(page,true);
  await page.setViewportSize({width:360,height:740});
  await page.goto("/app/?lang=" + lang + "#print-handwriting/2");
  await page.locator("main form button").first().click();
  const genre = page.getByLabel(lang === "en" ? "Genre" : "בחירת סוג הטקסט");
  await genre.selectOption("mixed");
  await expect(page.getByLabel(lang === "en" ? "Writing sheets" : "מספר דפי הכתיבה")).toHaveValue("2");
  const download = page.getByRole("button",{name:/PDF/});
  for (const n of [0,2]) {
    const event = page.waitForEvent("download");
    await download.click();
    const pdf = await event;
    await pdf.saveAs(info.outputPath("pack-" + n + ".pdf"));
    expect(pdf.suggestedFilename()).toContain(n ? "NB-000000000002" : "NB-123456789ABC");
    await expect(page.getByText("ספר לדוגמה " + n,{exact:true})).toBeVisible();
    await expect(page.getByText("מחבר דמיוני")).toHaveCount(2);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
