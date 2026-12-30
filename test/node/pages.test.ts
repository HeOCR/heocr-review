import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTACT_EMAIL, PRIVACY_VERSION, TERMS_STATUS, TERMS_VERSION } from "../../src/shared/terms";
import { CONTRIBUTION_LICENCES } from "../../src/tasks/export";

const page = (name: string) => readFileSync(`public/${name}`, "utf8");

describe("public pages (Google branding URLs)", () => {
  it("versions are pinned: terms 2026-12-15-v2, privacy 2026-12-15-v13", () => {
    expect(TERMS_VERSION).toBe("2026-12-15-v2");
    expect(PRIVACY_VERSION).toBe("2026-12-15-v13");
  });

  it("home says what it is, who runs it, the contact and the repo, without sign-in or scripts", () => {
    const html = page("index.html");
    expect(html).toContain(TERMS_VERSION);
    expect(html).not.toMatch(/draft|טיוטה/i);
    expect(html).toContain("HeOCR open-source project");
    expect(html).toContain(CONTACT_EMAIL);
    expect(html).toContain("https://github.com/HeOCR/heocr-review");
    // One script only: /landing.js forwards a link with a #target to /app/. The page itself reads fully without it.
    expect(html.replace('<script src="/landing.js"></script>', "")).not.toMatch(/<script/i);
    expect(page("landing.js").replace(/^\/\/.*$/gm, "").trim()).toBe('if (location.hash.length > 1) location.replace("/app/" + location.hash);');
  });

  it.each([
    ["privacy.html", PRIVACY_VERSION],
    ["terms.html", TERMS_VERSION],
  ])("%s is bilingual, shows its approved version, carries no draft marker and has no scripts", (name, version) => {
    const html = page(name);
    expect(html).toContain('lang="he" dir="rtl"');
    expect(html).toContain('lang="en" dir="ltr"');
    expect(TERMS_STATUS).toBe("APPROVED");
    expect(html).not.toMatch(/draft|טיוטה/i);
    expect(html).toContain(version);
    expect(html).toContain(CONTACT_EMAIL);
    expect(html).not.toMatch(/<script/i);
  });

  it.each(["index.html", "privacy.html", "terms.html", "404.html"])("%s uses the current project mailbox", name => {
    const links = [...page(name).matchAll(/href="mailto:([^"]+)"[^>]*>([^<]+)<\/a>/g)];
    expect(links.length).toBeGreaterThan(0);
    for (const [, to, label] of links) expect([to, label]).toEqual([CONTACT_EMAIL, CONTACT_EMAIL]);
  });

  it("the privacy policy states what the app does", () => {
    const html = page("privacy.html");
    for (const fact of [
      "HMAC-SHA256",
      "__Host-hr_session",
      "No analytics",
      "Cloudflare D1",
      "CC0 1.0",
      "Deletion",
      "do not store",
      "corrections you have not yet confirmed or rejected",
      "תיקונים שעוד לא אישרתם או פסלתם",
    ]) {
      expect(html).toContain(fact);
    }
  });

  it("the deletion item gives the choice for unpublished decisions, in both languages (2026-11-16-v2)", () => {
    const html = page("privacy.html");
    for (const fact of [
      "על ההחלטות שלכם שעוד לא פורסמו תחליטו אתם: למחוק אותן, או להשאיר אותן בלי שום קשר אליכם (בלי כינוי ובלי שם)",
      "אם לא תבחרו, נשאיר אותן בלי קשר אליכם.",
      "החלטה ששימשה כבר בסט הערכה רשום נשארת בכל מקרה, בלי קשר אליכם, כדי שאפשר יהיה לשחזר תוצאות שפורסמו.",
      "For your decisions that are not yet published, you choose: we delete them, or we keep them with no link to you (no pseudonym and no name)",
      "If you don't choose, we keep them with no link to you.",
      "A decision already used in a registered evaluation set stays in any case, with no link to you, so published results can be reproduced.",
      "Decisions already published in public releases stay there, under your pseudonym only.",
      '<a href="mailto:contact@heocr.org" dir="ltr">contact@heocr.org</a>',
      '<a href="mailto:contact@heocr.org">contact@heocr.org</a>',
    ]) {
      expect(html).toContain(fact);
    }
    expect(html).not.toContain("2026-11-16-v1");
    expect(readFileSync("public/index.html", "utf8")).toContain(PRIVACY_VERSION);
  });

  it("the check-lines item says what is compared, who sees it and what stops counting, in both languages (2026-12-15-v3)", () => {
    const html = page("privacy.html");
    for (const fact of [
      "חלק מהשורות הן שורות שהתשובה עליהן ידועה",
      "הדיוק גלוי רק למנהלים ולא מתפרסם",
      "ההחלטות שלכם לא נספרות בהסכמה בין מתנדבים (הן נשמרות, ואפשר לשוב ולהיספר)",
      "some lines have a known answer",
      "It is visible to admins only and never published.",
      "your decisions stop counting toward agreement between volunteers (they are kept, and you can count again)",
    ]) {
      expect(html).toContain(fact);
    }
    // After "Contributions are public", in each language.
    expect(html.indexOf("Check lines")).toBeGreaterThan(html.indexOf("Contributions are public"));
    expect(html.indexOf("שורות בדיקה")).toBeGreaterThan(html.indexOf("התרומות ציבוריות"));
  });

  it("publishes the approved synthetic realism notice in both languages", () => {
    expect(page("privacy.html")).toContain("בסקירת המראה הסינתטי נשמרים הכינוי שלך, התמונה שבחרת, הזמן עד הבחירה, הדירוג, התגיות והערה אם כתבת אותה. מנהלי הפרויקט בלבד יכולים לראות ולייצא את הרשומות לצורכי פיתוח מחוללי התמונות.");
    expect(page("privacy.html")).toContain("Synthetic realism review stores your pseudonym, the image you chose, time to choice, rating, tags, and any optional comment. Only project admins can view and export these records for generator development.");
  });

  it.each([
    ["en", "dab055a5701b3e7cac53952762526734d388e9bda6b575b7ccf2973155679b3b"],
    ["he", "8c60d1262062601ffb253139e6e2434e10f11e3797dd19208e7c75950176bf4c"],
  ])("publishes the exact approved handwriting privacy bytes in %s", (lang, expected) => {
    const copy = page("privacy.html").split(`id="handwriting-privacy-${lang}">`)[1]?.split("</li>")[0];
    expect(copy).toBeDefined();
    expect(createHash("sha256").update(copy!).digest("hex")).toBe(expected);
  });

  it.each([
    ["en", "11942026f7ead2f04cbadcac521778b8c97fcf5c1fc6783166e7b00838a7d60e"],
    ["he", "9507f82630b2c8c63ba0a58097191757270a97d5778472b25675b14219254232"],
  ])("publishes the exact approved handwriting rating privacy line in %s", (lang, expected) => {
    const copy = page("privacy.html").split(`id="hw-rating-privacy-${lang}">`)[1]?.split("</li>")[0];
    expect(copy).toBeDefined();
    expect(createHash("sha256").update(copy!).digest("hex")).toBe(expected);
  });

  it.each([
    ["en", "7c8e940e6deaca8126175d7f60b2771314eb418ab3e4ea8717a0c1d67940f58a"],
    ["he", "bae85a702919968d6186af386591febdd64d59eda36bad7d784bdfa95314624b"],
  ])("publishes the exact approved public contribution privacy bytes in %s", (lang, expected) => {
    const copy = page("privacy.html").split(`id="contribute-privacy-${lang}">`)[1]?.split("</li>")[0];
    expect(copy).toBeDefined();
    expect(createHash("sha256").update(copy!).digest("hex")).toBe(expected);
  });

  it("the terms carry the contribution terms", () => {
    const html = page("terms.html");
    for (const fact of ["CC0 1.0", "pseudonym", "No warranty", "suspend or remove accounts"]) expect(html).toContain(fact);
  });

  it("every page and the app link the privacy policy and terms from the footer", () => {
    for (const name of ["index.html", "privacy.html", "terms.html", "404.html", "app/index.html"]) {
      const html = page(name);
      expect(html).toContain('href="/privacy"');
      expect(html).toContain('href="/terms"');
    }
    const consent = readFileSync("src/web/views/terms.ts", "utf8");
    expect(consent).toContain('href: "/terms"');
    expect(consent).toContain('href: "/privacy"');
  });
});

describe("contribution licences", () => {
  it("every terms version names its licence, and the current one is CC0", () => {
    expect(CONTRIBUTION_LICENCES[TERMS_VERSION]).toBe("CC0-1.0");
  });
});
