import { expect, test } from "@playwright/test";
import { OPEN_CONSENT } from "../../src/shared/open-contribution";

for (const language of ["he", "en"] as const) {
  test(`shows the approved ${language} consent copy on the signed-out public entry`, async ({ page }) => {
    await page.addInitScript(lang => localStorage.setItem("heocr-review.prefs.v1", JSON.stringify({ lang })), language);
    await page.route("**/api/config", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), openContribution: true } });
    });
    await page.goto("/app/#open");
    const copy = OPEN_CONSENT[language];
    await expect(page.getByText(copy.body, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: copy.accept, exact: true })).toHaveCount(0);

    await page.goto("/app/");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page.getByText(copy.body, { exact: true })).toHaveCount(0);
  });
}

test("a root link to a round opens it in the app, and a signed-out visitor's target is kept for after sign-in", async ({ page }) => {
  await page.route("**/api/me", route => route.fulfill({ status: 401, json: { error: "sign_in_required" } }));
  await page.goto("/#hw/s/hw-r05-styles");
  await expect(page).toHaveURL(/\/app\/#hw\/s\/hw-r05-styles$/);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("heocr-review.after-sign-in"))).toBe("hw/s/hw-r05-styles");
});

test("a rater with only the handwriting rating is sent to it from any other address", async ({ page }) => {
  await page.route("**/api/me", route => route.fulfill({ json: { reviewerId: "rv_00000002", termsCurrent: true, isAdmin: false, hwOnly: true } }));
  await page.route("**/api/batches", route => route.fulfill({ json: { batches: [] } }));
  await page.route("**/api/hw-rating", route => route.fulfill({ json: { rater: false, admin: false, sessions: [] } }));
  await page.goto("/app/#tasks");
  await expect(page).toHaveURL(/\/app\/#hw$/);
  await expect(page.locator("#nav a")).toHaveCount(2);
  await expect(page.locator('#nav a[href="#tasks"]')).toHaveCount(0);
});
