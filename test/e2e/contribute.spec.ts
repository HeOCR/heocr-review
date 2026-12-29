import { expect, test } from "@playwright/test";
import { contributePage, contributeScript } from "../../src/worker/contribute/page";

const event = { event: "contrib-fixture", prefix: "contrib/contrib-fixture/", dailyCap: 4, perCodeDaily: 3,
  consent: { version: "contrib-fixture-1", text: { he: "נוסח מומצא", en: "Invented consent" } },
  adult: { he: "שורת גיל מומצאת", en: "Invented age line" } };
const photo = (name: string) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(name) });

test("files chosen after an upload are not shown as already uploaded", async ({ page }) => {
  await page.route("**/contribute?lang=en", route => route.fulfill({ contentType: "text/html; charset=utf-8",
    body: contributePage(event, { lang: "en", package: null, preview: null }) }));
  await page.route("**/contribute/upload.js", route => route.fulfill({ contentType: "application/javascript; charset=utf-8", body: contributeScript }));
  const sent: string[] = [];
  let refuse = "";
  await page.route("**/api/contribute/upload", route => {
    const name = route.request().headers()["x-contrib-filename"]!;
    if (name === refuse) return route.fulfill({ status: 415, json: { error: "unsupported_or_unsafe_file" } });
    sent.push(name);
    return route.fulfill({ status: 201, json: { uploaded: 1 } });
  });
  await page.goto("/contribute?lang=en");
  await page.locator("#consent").check();
  await page.locator("#adult").check();
  await page.locator("#gallery").setInputFiles([photo("one.jpg"), photo("two.jpg")]);
  await page.locator("#send").click();
  await expect(page.locator("#status")).toHaveText("2 files uploaded");
  await expect(page.locator("#after")).toBeVisible();

  // The camera gives one photo at a time.
  await page.locator("#camera").setInputFiles(photo("three.jpg"));
  await expect(page.locator("#chosen")).toHaveText("1 file chosen");
  await expect(page.locator("#status")).toBeEmpty();
  await expect(page.locator("#after")).toBeHidden();
  await expect(page.locator("#progress")).toBeHidden();
  await page.locator("#camera").setInputFiles(photo("four.jpg"));
  await expect(page.locator("#chosen")).toHaveText("2 files chosen");

  // A file that failed stays chosen when another is added.
  refuse = "four.jpg";
  await page.locator("#send").click();
  await expect(page.locator("#status")).toHaveText("1 file uploaded · 1 not uploaded");
  await expect(page.locator("#failed")).toContainText("four.jpg");
  await page.locator("#camera").setInputFiles(photo("five.jpg"));
  await expect(page.locator("#chosen")).toHaveText("2 files chosen");
  await expect(page.locator("#failed")).toBeHidden();
  refuse = "";
  await page.locator("#send").click();
  await expect(page.locator("#status")).toHaveText("2 files uploaded");
  expect(sent).toEqual(["one.jpg", "two.jpg", "three.jpg", "four.jpg", "five.jpg"]);
});
