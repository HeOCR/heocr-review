import { expect, test } from "@playwright/test";

// A 1×1 PNG stands in for a handwriting sample.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

test("a flag asks why in one more tap, by key or by click, and sends the reason", async ({ page }) => {
  const trial = (position: number) => ({ position, revision: 0, kind: "score", unit: "line", prompt: null,
    images: [`/api/hw-rating/s/r6/t/${position}/image/0`] });
  const sent: Record<string, unknown>[] = [];
  let position = 1;
  const state = () => ({ total: 3, completed: position - 1, batch: null, current: trial(position), next: null, previous: null });
  await page.route("**/api/me", route => route.fulfill({ json: { reviewerId: "rv_00000001", termsCurrent: true, isAdmin: true } }));
  await page.route("**/api/hw-rating/s/r6/next", route => route.fulfill({ json: state() }));
  await page.route("**/api/hw-rating/s/r6/t/*/image/0", route => route.fulfill({ contentType: "image/png", body: PNG }));
  await page.route("**/api/hw-rating/s/r6/t/*/answer", async route => {
    sent.push(route.request().postDataJSON() as Record<string, unknown>);
    position += 1;
    await route.fulfill({ json: state() });
  });
  await page.goto("/app/#hw/s/r6");
  const reasons = page.locator(".hw-reasons");
  await expect(page.locator(".hw-scorebtn").first()).toBeEnabled();
  await expect(reasons).toBeHidden();

  await page.keyboard.press("x");
  await expect(reasons).toBeVisible();
  await expect(page.locator(".hw-reason")).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(reasons).toBeHidden();
  expect(sent).toEqual([]);

  await page.keyboard.press("x");
  await page.keyboard.press("3");
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ skip: true, flag: true, flag_reason: "stray_marks" });

  await expect(page.locator(".hw-scorebtn").first()).toBeEnabled();
  await page.getByRole("button", { name: /^(Broken sample|דוגמה פגומה)$/ }).click();
  await page.locator(".hw-reason").nth(3).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toMatchObject({ skip: true, flag: true, flag_reason: "digits" });
  expect(sent.every(b => b.value === undefined)).toBe(true);
});
