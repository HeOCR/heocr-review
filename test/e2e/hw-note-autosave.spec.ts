import { expect, test } from "@playwright/test";

// A 1×1 PNG stands in for a handwriting sample.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

test("a note saves itself, apart from the score, and a score keeps it", async ({ page }) => {
  let revision = 0, note: string | null = null, position = 1;
  const sent: Record<string, unknown>[] = [];
  const trial = () => ({ position, revision, kind: "score", unit: "line", prompt: null, note,
    images: [`/api/hw-rating/s/r11/t/${position}/image/0`] });
  const state = () => ({ total: 3, completed: position - 1, batch: null, current: trial(), next: null, previous: null });
  await page.route("**/api/me", route => route.fulfill({ json: { reviewerId: "rv_00000001", termsCurrent: true, isAdmin: true } }));
  await page.route("**/api/hw-rating/s/r11/next", route => route.fulfill({ json: state() }));
  await page.route("**/api/hw-rating/s/r11/t/*/image/0", route => route.fulfill({ contentType: "image/png", body: PNG }));
  await page.route("**/api/hw-rating/s/r11/t/*/answer", async route => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    sent.push(body);
    expect(body.revision).toBe(revision);              // a stale revision would be dropped by the server
    if (typeof body.note === "string") note = body.note || null;
    revision += 1;
    if (body.note_only !== true) { position += 1; revision = 0; note = null; }
    await route.fulfill({ json: state() });
  });
  await page.goto("/app/#hw/s/r11");
  await expect(page.locator(".hw-scorebtn").first()).toBeEnabled();
  const box = page.locator("#hw-note");
  await box.fill("שורה חתוכה");
  await expect(page.locator(".hw-note-tick")).toHaveText(/נשמר|Saved/, { timeout: 5000 });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ note_only: true, note: "שורה חתוכה" });
  expect(sent[0]!.value).toBeUndefined();
  await expect(box).toHaveValue("שורה חתוכה");        // typing is not interrupted by a redraw

  await box.fill("שורה חתוכה ועוד");
  await box.blur();                                    // blur saves at once
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toMatchObject({ note_only: true, note: "שורה חתוכה ועוד", revision: 1 });

  await page.locator(".hw-scorebtn").nth(2).click();   // the score carries the note and the newest revision
  await expect.poll(() => sent.length).toBe(3);
  expect(sent[2]).toMatchObject({ value: 3, note: "שורה חתוכה ועוד", revision: 2 });
  expect(sent[2]!.note_only).toBeUndefined();
});

test("after the reply to a note is lost, the next note and the score are still saved", async ({ page }) => {
  let revision = 0, note: string | null = null, position = 1, lose = true;
  const scores: { position: number; value: unknown; note: string | null }[] = [];
  const trial = () => ({ position, revision, kind: "score", unit: "line", prompt: null, note,
    images: [`/api/hw-rating/s/r11/t/${position}/image/0`] });
  const state = () => ({ total: 3, completed: position - 1, batch: null, current: trial(), next: null, previous: null });
  await page.route("**/api/me", route => route.fulfill({ json: { reviewerId: "rv_00000001", termsCurrent: true, isAdmin: true } }));
  await page.route("**/api/hw-rating/s/r11/next", route => route.fulfill({ json: state() }));
  await page.route("**/api/hw-rating/s/r11/t/*/image/0", route => route.fulfill({ contentType: "image/png", body: PNG }));
  await page.route("**/api/hw-rating/s/r11/t/*/answer", async route => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    if (body.revision === revision) {                  // as the server: a write with another revision changes nothing
      if (typeof body.note === "string") note = body.note.trim() || null;
      revision += 1;
      if (body.note_only !== true) {
        scores.push({ position, value: body.value, note });
        position += 1; revision = 0; note = null;
      }
    }
    if (lose) { lose = false; return route.abort("connectionreset"); }   // stored, but the reply never arrives
    await route.fulfill({ json: state() });
  });
  await page.goto("/app/#hw/s/r11");
  const score = page.locator(".hw-scorebtn"), box = page.locator("#hw-note"), tick = page.locator(".hw-note-tick");
  await expect(score.first()).toBeEnabled();
  await box.fill("הערה");
  await box.blur();
  await expect(tick).toHaveText(/לנסות|again/);
  await box.fill("הערה ועוד");
  await box.blur();
  await expect(tick).toHaveText(/נשמר|Saved/);
  expect(note).toBe("הערה ועוד");                      // the tick is true

  await score.nth(2).click();
  await expect(page.locator(".realism-counter")).toContainText("2");
  await expect(score.first()).toBeEnabled();
  lose = true;
  await box.fill("הערה שנייה");
  await box.blur();
  await expect(tick).toHaveText(/לנסות|again/);
  await score.nth(3).click();                          // straight after the lost reply
  await expect.poll(() => scores).toEqual([{ position: 1, value: 3, note: "הערה ועוד" }, { position: 2, value: 4, note: "הערה שנייה" }]);
});
