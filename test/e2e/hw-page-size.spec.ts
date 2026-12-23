import { expect, test } from "@playwright/test";

const svg = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#ccc"/></svg>`;

test("a page of several lines is shown at the column width, a single line at its notebook size", async ({ page }) => {
  const sizes = [[1000, 183], [1000, 124]] as const;
  let position = 1;
  const trial = () => ({ position, revision: 0, kind: "score", unit: "line", prompt: null, images: [`/api/hw-rating/s/r12/t/${position}/image/0`] });
  const state = () => ({ total: 2, completed: position - 1, batch: null, current: trial(), next: null, previous: null });
  await page.route("**/api/me", route => route.fulfill({ json: { reviewerId: "rv_00000001", termsCurrent: true, isAdmin: true } }));
  await page.route("**/api/hw-rating/s/r12/next", route => route.fulfill({ json: state() }));
  await page.route("**/api/hw-rating/s/r12/t/*/image/0", route => {
    const [width, height] = sizes[Number(/\/t\/(\d+)\//.exec(route.request().url())![1]) - 1]!;
    return route.fulfill({ contentType: "image/svg+xml", body: svg(width, height) });
  });
  await page.route("**/api/hw-rating/s/r12/t/*/answer", route => { position += 1; return route.fulfill({ json: state() }); });
  await page.goto("/app/#hw/s/r12");

  const image = page.locator(".hw-sample img");
  await expect(page.locator(".hw-scorebtn").first()).toBeEnabled();
  const shown = (await image.boundingBox())!;
  const column = (await page.locator(".hw-sample").boundingBox())!;
  // The page is as wide as the column, unless 60% of the screen height is reached first.
  const viewport = page.viewportSize()!;
  expect(shown.height > 62 && (shown.width > column.width * 0.9 || shown.height >= viewport.height * 0.6 - 1)).toBe(true);
  expect(shown.height).toBeLessThanOrEqual(viewport.height * 0.6 + 1);

  await page.keyboard.press("4");
  await expect.poll(() => position).toBe(2);
  await expect(page.locator(".hw-scorebtn").first()).toBeEnabled();
  expect((await image.boundingBox())!.height).toBeLessThanOrEqual(63);
});
