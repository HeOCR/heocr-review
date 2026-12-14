import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { NOTEBOOK_API } from "../../src/shared/notebook";
import { OPEN_CONSENT } from "../../src/shared/open-contribution";

test("a signed-in adult can choose and upload a notebook page without printing", async ({ page }) => {
  const fixtureCode = "NB-123456789ABC";
  const pin = "1".repeat(64);
  await page.route("**/api/config", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), openContribution: true, notebook: true } });
  });
  await page.route("**/api/auth/dev", route => route.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: true, openConsentCurrent: false } }));
  await page.route("**/api/me/open-consent", async route => {
    expect(route.request().postDataJSON()).toMatchObject({ accept: true, language: "en" });
    await route.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: true, openConsentCurrent: true } });
  });
  await page.route(`**${NOTEBOOK_API}`, route => route.fulfill({ json: { catalogSha256: pin,
    choices: [{ id: "garden", title: { en: "Garden" } }, { id: "cloud", title: { en: "Cloud" } }] } }));
  await page.route(`**${NOTEBOOK_API}/pages`, async route => {
    const { promptId, catalogSha256 } = route.request().postDataJSON();
    expect(catalogSha256).toBe(pin);
    await route.fulfill({ json: { id: promptId, code: fixtureCode, title: { en: promptId },
      source: { url: "https://example.invalid/text" }, lines: Array.from({ length: 32 }, (_, index) => `שורה דמיונית ${index + 1}`) } });
  });
  await page.route(`**${NOTEBOOK_API}/pages/${fixtureCode}/photo`, async route => {
    expect(route.request().headers()["content-type"]).toBe("image/jpeg");
    expect(route.request().headers()["x-notebook-privacy"]).toBe("confirmed");
    await route.fulfill({ status: 201, json: { code: fixtureCode, flag: "line_count_unavailable" } });
  });

  await page.goto("/app/?lang=en#notebook");
  await expect(page.getByText(OPEN_CONSENT.en.body, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const agree = page.getByRole("button", { name: OPEN_CONSENT.en.accept, exact: true });
  await expect(agree).toBeDisabled();
  await page.getByRole("checkbox", { name: OPEN_CONSENT.en.body }).check();
  await agree.click();
  await expect(page.getByRole("heading", { name: "Notebook mode" })).toBeVisible();
  await expect(page.locator("main ol > li")).toHaveCount(32);
  await page.getByLabel("Choose a text").selectOption("cloud");
  await expect(page.getByRole("link", { name: "cloud", exact: true })).toBeVisible();
  await expect(page.getByLabel("Page code")).toHaveValue(fixtureCode);
  const raster = await sharp({ create: { width: 60, height: 80, channels: 3, background: "white" } }).png().toBuffer();
  await page.getByLabel("Photo of your notebook page").setInputFiles({ name: "invented.png", mimeType: "image/png", buffer: raster });
  await page.getByRole("checkbox", { name: /photo shows only this page/ }).check();
  await page.getByRole("button", { name: "Upload photo" }).click();
  await expect(page.getByText("Photo received and flagged for a line-count check.")).toBeVisible();
});
