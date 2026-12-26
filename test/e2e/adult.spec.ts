import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { ADULT_API } from "../../src/shared/adult";
import { NOTEBOOK_API } from "../../src/shared/notebook";
import { OPEN_CONSENT } from "../../src/shared/open-contribution";

test.use({ viewport: { width: 390, height: 844 } });

for (const width of [320, 360]) for (const lang of ["he", "en"]) test(`the page fits a ${width}px phone in ${lang}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 740 });
  await page.route("**/api/config", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), openContribution: true, adult: true } });
  });
  await page.route("**/api/me", route => route.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: true, isAdmin: false, openConsentCurrent: true } }));
  await page.route(`**${ADULT_API}`, route => route.fulfill({ json: { goal: 40, writers: 7, sheets: 38, prompts: [{ id: "ad1-001", text: "משפט מומצא" }] } }));
  await page.goto(`/app/?lang=${lang}#adult`);
  await expect(page.getByText("ad1-001")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

for (const isAdmin of [false, true]) test(`${isAdmin ? "an admin" : "an adult"} sees the plan, the counter and a prompt, and sends a photo of a sheet from a phone`, async ({ page }) => {
  await page.route("**/api/config", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), openContribution: true, adult: true } });
  });
  await page.route("**/api/auth/dev", route => route.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: !isAdmin, isAdmin, openConsentCurrent: true } }));
  await page.route(`**${ADULT_API}`, route => route.fulfill({ json: { goal: 40, writers: 7, sheets: 38,
    prompts: [{ id: "ad1-001", text: "משפט לדוגמה להעתקה בכתב יד." }] } }));
  const sent: Record<string, string>[] = [];
  await page.route(`**${ADULT_API}/photo`, async route => {
    sent.push(route.request().headers());
    await route.fulfill({ status: 201, json: { received: true, duplicate: false } });
  });
  await page.goto("/app/?lang=en#uploads");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("link", { name: /Adult handwriting/ }).first().click();     // the hub card is there for admins too
  await expect(page.getByRole("heading", { name: /Adult handwriting/ })).toBeVisible();
  await expect(page.getByText("7 writers so far, goal 40")).toBeVisible();
  await expect(page.getByText("משפט לדוגמה להעתקה בכתב יד.")).toBeVisible();
  await expect(page.getByText("ad1-001")).toBeVisible();
  await expect(page.getByText(/Plus one free page of your own/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Download the copy sheets/ })).toHaveAttribute("href", /adult_drive_v1\.2\.pdf$/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);                                           // no sideways scroll on a phone

  const raster = await sharp({ create: { width: 60, height: 80, channels: 3, background: "white" } }).png().toBuffer();
  await page.getByLabel("Sheet number (printed at the top, e.g. 3/38)").fill("3");
  await page.getByLabel(/Photo of the page/).setInputFiles({ name: "invented.png", mimeType: "image/png", buffer: raster });
  await expect(page.getByText(/Any paper is welcome/)).toBeVisible();
  await page.getByLabel("Ink").selectOption("black");
  await page.getByLabel("Written on both sides?").selectOption("yes");
  await page.getByRole("checkbox", { name: /photo shows only the page/ }).check();
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(/Thank you! The photo was received/)).toBeVisible();
  expect(sent[0]).toMatchObject({ "x-adult-kind": "sheet", "x-adult-ref": "3", "x-adult-privacy": "confirmed", "content-type": "image/jpeg",
    "x-adult-ink": "black", "x-adult-notebook": "", "x-adult-two-sided": "yes" });
  await page.screenshot({ path: test.info().outputPath(`adult-phone-${isAdmin ? "admin" : "adult"}.png`), fullPage: true });
});

test("a person who withdrew is told so, not asked to try again", async ({ page }) => {
  await page.route("**/api/config", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), openContribution: true, adult: true } });
  });
  await page.route("**/api/me", route => route.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: true, isAdmin: false, openConsentCurrent: true } }));
  await page.route(`**${ADULT_API}`, route => route.fulfill({ json: { goal: 40, writers: 7, sheets: 38, prompts: [{ id: "ad1-001", text: "משפט מומצא" }] } }));
  await page.route(`**${ADULT_API}/photo`, route => route.fulfill({ status: 403, json: { error: "withdrawn" } }));
  await page.goto("/app/?lang=en#adult");
  const raster = await sharp({ create: { width: 60, height: 80, channels: 3, background: "white" } }).png().toBuffer();
  await page.getByLabel("What is in the photo").selectOption("free");
  await page.getByLabel(/Photo of the page/).setInputFiles({ name: "invented.png", mimeType: "image/png", buffer: raster });
  await page.getByRole("checkbox", { name: /photo shows only the page/ }).check();
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(/You have withdrawn/)).toBeVisible();
});

test("the sentence on screen stays the same when the phone reloads the page, and its id goes with the photo", async ({ page }) => {
  await page.route("**/api/config", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), openContribution: true, adult: true } });
  });
  await page.route("**/api/me", route => route.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: true, isAdmin: false, openConsentCurrent: true } }));
  const prompts = Array.from({ length: 200 }, (_, i) => ({ id: `ad1-${String(i + 1).padStart(3, "0")}`, text: `משפט מומצא ${i + 1}` }));
  await page.route(`**${ADULT_API}`, route => route.fulfill({ json: { goal: 40, writers: 7, sheets: 38, prompts } }));
  const sent: string[] = [];
  await page.route(`**${ADULT_API}/photo`, async route => {
    sent.push(route.request().headers()["x-adult-ref"]!);
    await route.fulfill({ status: 201, json: { received: true, duplicate: false } });
  });
  await page.goto("/app/?lang=en#adult");
  const id = page.locator(".adult small");
  await expect(id).toHaveText(/^ad1-/);
  const copied = await id.innerText();
  for (let i = 0; i < 3; i++) {
    await page.reload();
    await expect(id).toHaveText(copied);
  }
  const raster = await sharp({ create: { width: 60, height: 80, channels: 3, background: "white" } }).png().toBuffer();
  await page.getByLabel("What is in the photo").selectOption("prompt");
  await page.getByLabel(/Photo of the page/).setInputFiles({ name: "invented.png", mimeType: "image/png", buffer: raster });
  await page.getByRole("checkbox", { name: /photo shows only the page/ }).check();
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(/Thank you! The photo was received/)).toBeVisible();
  expect(sent).toEqual([copied]);
});

for (const width of [320, 390]) for (const lang of ["he", "en"]) test(`a writer copies their own three sheets one by one on a ${width}px phone in ${lang}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 740 });
  await page.route("**/api/config", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), openContribution: true, adult: true } });
  });
  await page.route("**/api/me", route => route.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: true, isAdmin: false, openConsentCurrent: true } }));
  const pack = [1, 2, 3].map(n => ({ sent: false, lines: Array.from({ length: 10 }, (_, i) =>
    `בגיליון ${n} כתוב משפט מומצא וארוך למדי, מספר ${i + 1}, כדי לבדוק שהשורה נשברת יפה במסך צר.`) }));
  await page.route(`**${ADULT_API}`, route => route.fulfill({ json: { goal: 40, writers: 4, sheets: 38, prompts: [{ id: "ad1-001", text: "משפט מומצא" }], pack } }));
  const sent: string[] = [];
  await page.route(`**${ADULT_API}/photo`, async route => {
    const headers = route.request().headers();
    sent.push(`${headers["x-adult-kind"]}:${headers["x-adult-ref"]}`);
    if (headers["x-adult-kind"] === "pack") pack[Number(headers["x-adult-ref"]) - 1]!.sent = true;
    await route.fulfill({ status: 201, json: { received: true, duplicate: false } });
  });
  await page.goto(`/app/?lang=${lang}#adult`);
  const sheets = page.locator(".adult-sheet"), kind = page.locator(".adult select").first();
  await expect(sheets).toHaveCount(3);
  await expect(sheets.first().locator("li")).toHaveCount(10);
  await expect(sheets.first().locator("li").last()).toBeVisible();
  await expect(sheets.nth(1).locator("li").first()).toBeHidden();                    // one open sheet at a time to begin with
  await expect(page.getByText("ad1-001")).toHaveCount(0);                             // no general sheets beside their own
  await expect(page.locator('a[href$="adult_drive_v1.2.pdf"]')).toHaveCount(0);
  await expect(page.locator(".adult > p[role=status]")).toBeHidden();                 // four writers: too few to show
  const chosen = page.locator(".adult-chosen");
  await expect(page.locator(".adult-photo .act")).toHaveText(lang === "he" ? "צילום או בחירת תמונה" : "Take or choose a photo");
  await page.locator('.adult input[type="checkbox"]').check();
  await page.locator('.adult button[type="submit"]').click();                         // no photo yet: said in the page's language
  await expect(page.getByText(lang === "he" ? "בחרו צילום וסמנו את האישור." : "Choose a photo and tick the box.")).toBeVisible();
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), page.locator(".adult-photo .act").click({ force: true })]);
  expect(picker.isMultiple()).toBe(false);
  const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await fits();
  await page.screenshot({ path: test.info().outputPath(`pack-${lang}-${width}.png`), fullPage: true });

  const raster = await sharp({ create: { width: 60, height: 80, channels: 3, background: "white" } }).png().toBuffer();
  for (const expected of ["pack:1", "pack:2", "pack:3", "free"]) {
    await expect(kind).toHaveValue(expected);
    await page.locator('.adult input[type="file"]').setInputFiles({ name: "invented.png", mimeType: "image/png", buffer: raster });
    await expect(chosen).toContainText("invented.png");
    if (expected === "pack:1") await page.screenshot({ path: test.info().outputPath(`chosen-${lang}-${width}.png`), fullPage: true });
    await page.locator('.adult input[type="checkbox"]').check();
    await page.locator('.adult button[type="submit"]').click();
    await expect(page.locator('.adult input[type="checkbox"]')).not.toBeChecked();
    await expect(chosen).toBeEmpty();
  }
  expect(sent).toEqual(["pack:1", "pack:2", "pack:3", "free:"]);
  await expect(sheets.first().locator("summary")).toContainText(lang === "he" ? "נשלח" : "sent");
  await fits();
});

for (const lang of ["he", "en"]) for (const route of ["notebook", "print-handwriting"]) for (const sheetsFirst of [true, false])
  test(`the ${route} page in ${lang} ${sheetsFirst ? "sends a pack writer to their three sheets" : "says nothing about sheets to others"}`, async ({ page }) => {
    await page.route("**/api/config", async r => {
      const response = await r.fetch();
      await r.fulfill({ response, json: { ...await response.json(), openContribution: true, adult: true, notebook: true } });
    });
    await page.route("**/api/me", r => r.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: true, isAdmin: false, openConsentCurrent: true } }));
    await page.route(`**${NOTEBOOK_API}`, r => r.fulfill({ json: { catalogSha256: "a".repeat(64), choices: [{ id: "story", title: { he: "סיפור", en: "Story" } }], sheetsFirst } }));
    await page.goto(`/app/?lang=${lang}#${route}`);
    await expect(page.getByRole("combobox").first()).toBeEnabled();
    const link = page.locator('main a[href="#adult"]');
    await expect(link).toBeVisible({ visible: sheetsFirst });
    expect(await page.locator("main").innerText()).not.toMatch(/DEV|TRAIN/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    if (sheetsFirst) await page.screenshot({ path: test.info().outputPath(`sheets-first-${route}-${lang}.png`) });
  });

test("signed out, the adult page says who may take part and what is released", async ({ page }) => {
  await page.route("**/api/config", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), openContribution: true, adult: true } });
  });
  await page.goto("/app/?lang=en#adult");
  await expect(page.getByText(OPEN_CONSENT.en.body)).toBeVisible();
});

test("a photo refused at the daily limit says so", async ({ page }) => {
  await page.route("**/api/config", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), openContribution: true, adult: true } });
  });
  await page.route("**/api/me", route => route.fulfill({ json: { reviewerId: "rv_00000002", hwOnly: true, isAdmin: false, openConsentCurrent: true } }));
  await page.route(`**${ADULT_API}`, route => route.fulfill({ json: { goal: 40, writers: 7, sheets: 38, prompts: [{ id: "ad1-001", text: "משפט מומצא" }] } }));
  await page.route(`**${ADULT_API}/photo`, route => route.fulfill({ status: 429, json: { error: "daily_limit" } }));
  await page.goto("/app/?lang=en#adult");
  const raster = await sharp({ create: { width: 60, height: 80, channels: 3, background: "white" } }).png().toBuffer();
  await page.getByLabel(/Sheet number/).fill("3");
  await page.getByLabel(/Photo of the page/).setInputFiles({ name: "invented.png", mimeType: "image/png", buffer: raster });
  await page.getByRole("checkbox", { name: /photo shows only the page/ }).check();
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(/number of photos you can send in a day. This photo was not saved/)).toBeVisible();
});
