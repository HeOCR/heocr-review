import type { ContributeEvent } from "./index";

const escapeHtml = (text: string) => text.replace(/[&<>"']/g,ch =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[ch]!);

/** Both languages are in the page; the script shows one. Hebrew first. */
export const STRINGS = {
  he: {
    title:"העלאת צילומים וסריקות",
    intro:"הדפסתם חבילה של HeOCR וצילמתם או סרקתם את הדפים? העלו אותם כאן, מהטלפון או מהמחשב, הכול בבת אחת או בכמה פעמים. כל דף מזוהה לפי הקוד המודפס עליו, כך שאין צורך לסדר או לשנות שמות.",
    package:"חבילה",
    tipsTitle:"לפני שמעלים",
    tips:["צלמו את הדף כולו, ישר מלמעלה, באור טוב ובלי מבזק.","ודאו ששני הקודים בפינות הדף נראים וחדים.","אין צורך לצלם את דף השער.","סורק או מכונת צילום: אפשר להעלות PDF. נתוני מיקום בקובצי PDF מוסרים כשאנחנו מעבדים אותם."],
    consentTitle:"הסכמה",
    camera:"צלמו עכשיו",
    gallery:"בחרו מהגלריה",
    files:"קבצים (PDF או תמונות)",
    filesHint:"אפשר לצלם דף אחרי דף, ולבחור כמה תמונות או קבצים יחד. JPEG, HEIC, PNG (עד 20 מגה־בייט) או PDF (עד 30 מגה־בייט).",
    clear:"ניקוי הבחירה",
    chosen:"נבחרו {n} קבצים",
    chosen1:"נבחר קובץ אחד",
    send:"העלאה",
    sending:"מעלה {i} מתוך {n}…",
    done:"הועלו {n} קבצים",
    done1:"הועלה קובץ אחד",
    failedSome:"לא הועלו {n}",
    failedSome1:"קובץ אחד לא הועלה",
    codeTitle:"קוד התרומה שלכם",
    codeHint:"הקוד נשמר במכשיר הזה. כדי להמשיך ממכשיר אחר, רשמו אותו שם.",
    codeOther:"יש לי קוד מפעם קודמת",
    codeUse:"שימוש בקוד",
    codeBad:"הקוד צריך להיות 10 תווים, כמו בקבלה",
    thanks:"תודה! הדפים יעזרו לאמן את HeOCR.",
    more:"אפשר להוסיף עוד קבצים בכל זמן.",
    /** The switch, as shown on a page in this language: it offers the other. */
    language:"English",
    errors:{
      consent_required:"יש לאשר את נוסח ההסכמה",
      adult_required:"ההעלאה פתוחה רק למי שמלאו לו 18",
      unsupported_or_unsafe_file:"הקובץ אינו צילום או PDF שאפשר לקבל",
      body_too_large:"הקובץ גדול מדי",
      file_required:"יש לבחור קובץ",
      rate_limited:"הרבה העלאות ברגע אחד. נסו שוב בעוד דקה",
      code_daily_limit:"הגעתם למכסה היומית. אפשר להמשיך מחר",
      daily_limit:"המכסה של היום התמלאה. אפשר להמשיך מחר",
      invalid_filename:"שם הקובץ אינו תקין",
      invalid_code:"קוד התרומה אינו תקין",
      not_found:"ההעלאה סגורה כרגע",
      network:"אין חיבור או שההעלאה נכשלה. נסו שוב",
      other:"ההעלאה נכשלה",
    },
  },
  en: {
    title:"Upload photos and scans",
    intro:"Printed a HeOCR package and photographed or scanned its pages? Upload them here, from your phone or a computer, all at once or a few at a time. Each page is recognised by the code printed on it, so there is nothing to sort or rename.",
    package:"Package",
    tipsTitle:"Before you upload",
    tips:["Photograph the whole page, straight from above, in good light, without flash.","Make sure both codes in the page's corners are visible and sharp.","There is no need to photograph the cover.","Scanner or copier: PDF files are welcome. Location data in PDF files is removed when we process them."],
    consentTitle:"Consent",
    camera:"Take a photo now",
    gallery:"Choose from the gallery",
    files:"Files (PDF or photos)",
    filesHint:"You can photograph page after page, and pick several photos or files at once. JPEG, HEIC, PNG (up to 20 MB) or PDF (up to 30 MB).",
    clear:"Clear the choice",
    chosen:"{n} files chosen",
    chosen1:"1 file chosen",
    send:"Upload",
    sending:"Uploading {i} of {n}…",
    done:"{n} files uploaded",
    done1:"1 file uploaded",
    failedSome:"{n} not uploaded",
    failedSome1:"1 not uploaded",
    codeTitle:"Your contribution code",
    codeHint:"It is saved on this device. To continue from another device, enter it there.",
    codeOther:"I have a code from before",
    codeUse:"Use this code",
    codeBad:"The code has 10 characters, as on your receipt",
    thanks:"Thank you! These pages will help train HeOCR.",
    more:"You can add more files at any time.",
    language:"עברית",
    errors:{
      consent_required:"Please confirm the consent wording",
      adult_required:"Uploads are open to people aged 18 or over only",
      unsupported_or_unsafe_file:"This file is not a photo or PDF we can accept",
      body_too_large:"The file is too large",
      file_required:"Please choose a file",
      rate_limited:"Many uploads at once. Please try again in a minute",
      code_daily_limit:"You have reached today's limit. You can continue tomorrow",
      daily_limit:"Today's limit is full. Please continue tomorrow",
      invalid_filename:"The file name is not valid",
      invalid_code:"The contribution code is not valid",
      not_found:"Uploads are closed at the moment",
      network:"No connection, or the upload failed. Please try again",
      other:"The upload failed",
    },
  },
};

export function contributePage(event: ContributeEvent, o: {lang:"he"|"en"; package:string|null; manifest?:string; preview:string|null}) {
  const he = STRINGS.he;
  const {consent} = event;
  const block = (lang: "he"|"en", html: string, tag: string) =>
    `<${tag} data-lang="${lang}" lang="${lang}" dir="${lang==="he" ? "rtl" : "ltr"}"${lang===o.lang ? "" : " hidden"}>${html}</${tag}>`;
  /** Both languages of a piece: a div for headings and paragraphs, a span inside a label or a button. */
  const both = (pick: (s: typeof he, lang: "he"|"en") => string, tag = "div") =>
    block("he",pick(STRINGS.he,"he"),tag)+block("en",pick(STRINGS.en,"en"),tag);
  return `<!doctype html>
<html lang="${o.lang}" dir="${o.lang==="he" ? "rtl" : "ltr"}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(STRINGS[o.lang].title)} · HeOCR</title>
<style>
  :root{--accent:#2447f9;--accent-press:#1a36c4;--accent-soft:#eef1ff;--on-accent:#fff;--ink:#141a2e;--muted:#4b5470;--paper:#f6f7fb;--card:#fff;--line:#d9ddea;--bad:#b3261e;--good:#146c43}
  @media (prefers-color-scheme:dark){:root{--accent:#8fa3ff;--accent-press:#a9b9ff;--accent-soft:#1b2040;--on-accent:#0b1020;--ink:#e9ecf6;--muted:#aab2cc;--paper:#0f1322;--card:#171c2f;--line:#2b3352;--bad:#ff8a80;--good:#7fd3a6}}
  *{box-sizing:border-box}body{margin:0;font:1.05rem/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--paper)}
  main{max-width:36rem;margin:auto;padding:1.25rem 1rem 3rem}
  header{display:flex;justify-content:space-between;align-items:center;gap:1rem;margin-bottom:.5rem}
  .brand{font-weight:800;color:var(--accent);letter-spacing:.02em}
  h1{font-size:1.75rem;line-height:1.25;margin:.25rem 0 .5rem}h2{font-size:1.15rem;margin:0 0 .5rem}
  p{margin:.4rem 0 1rem}.muted{color:var(--muted);font-size:.95rem}
  section{background:var(--card);border:1px solid var(--line);border-radius:1rem;padding:1rem 1.1rem;margin:0 0 1rem}
  ul{margin:.25rem 0 0;padding-inline-start:1.25rem}li{margin:.2rem 0}
  .pkg{display:inline-block;background:var(--accent-soft);color:var(--accent);border-radius:999px;padding:.15rem .8rem;font-weight:700}
  label.check{display:flex;align-items:flex-start;gap:.75rem;margin:.6rem 0;cursor:pointer}
  label.check input{flex:none;width:1.6rem;height:1.6rem;margin:.1rem 0 0;accent-color:var(--accent)}
  .big{display:flex;align-items:center;justify-content:center;width:100%;min-height:3.6rem;border-radius:.85rem;font:inherit;font-size:1.15rem;font-weight:700;border:0;cursor:pointer;text-align:center;padding:.5rem 1rem}
  .primary{background:var(--accent);color:var(--on-accent)}.primary:active{background:var(--accent-press)}
  .secondary{background:var(--accent-soft);color:var(--accent);border:2px dashed var(--accent)}
  .big:disabled{opacity:.55;cursor:not-allowed}
  input[type=file]{position:absolute;width:1px;height:1px;opacity:0}
  .pickers{display:grid;gap:.6rem;margin-bottom:.4rem}
  .link{background:none;border:0;color:var(--accent);font:inherit;text-decoration:underline;cursor:pointer;padding:.3rem 0}
  .code{font:700 1.5rem/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em;direction:ltr;unicode-bidi:isolate}
  input.text{font:inherit;width:100%;min-height:3rem;border:1px solid var(--line);border-radius:.6rem;padding:.4rem .7rem;background:var(--card);color:inherit;direction:ltr;text-transform:uppercase}
  progress{width:100%;height:.8rem;accent-color:var(--accent)}
  #status{font-weight:700;margin:.75rem 0 0}.ok{color:var(--good)}.bad{color:var(--bad)}
  #failed li bdi{font-weight:600}
  :focus-visible{outline:3px solid var(--accent);outline-offset:2px}
  [hidden]{display:none!important}
</style>
<script src="/contribute/upload.js" defer></script></head>
<body><main id="app" data-version="${escapeHtml(consent.version)}" data-lang="${o.lang}"${o.package ? ` data-package="${escapeHtml(o.package)}"` : ""}${o.manifest ? ` data-manifest="${escapeHtml(o.manifest)}"` : ""}${o.preview ? ` data-preview="${escapeHtml(o.preview)}"` : ""}>
<header><span class="brand" dir="ltr">HeOCR</span><button type="button" id="switch" class="link">${escapeHtml(STRINGS[o.lang].language)}</button></header>
${both(s => `<h1>${escapeHtml(s.title)}</h1><p>${escapeHtml(s.intro)}</p>`)}
${o.package ? both(s => `<p>${escapeHtml(s.package)}: <span class="pkg" dir="ltr">${escapeHtml(o.package!)}</span></p>`) : ""}
<section>${both(s => `<h2>${escapeHtml(s.tipsTitle)}</h2><ul>${s.tips.map(t => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`)}</section>
<section>
  ${both(s => `<h2>${escapeHtml(s.consentTitle)}</h2>`)}
  <label class="check"><input type="checkbox" id="consent">${both((_,lang) => escapeHtml(consent.text[lang]),"span")}</label>
  <label class="check"><input type="checkbox" id="adult">${both((_,lang) => escapeHtml(event.adult[lang]),"span")}</label>
</section>
<section>
  <div class="pickers">
  <input id="camera" type="file" accept="image/*" capture="environment">
  <label for="camera" class="big secondary">${both(s => escapeHtml(s.camera),"span")}</label>
  <input id="gallery" type="file" accept="image/*" multiple>
  <label for="gallery" class="big secondary">${both(s => escapeHtml(s.gallery),"span")}</label>
  <input id="files" type="file" accept="application/pdf,image/*" multiple>
  <label for="files" class="big secondary">${both(s => escapeHtml(s.files),"span")}</label>
  </div>
  ${both(s => `<p class="muted">${escapeHtml(s.filesHint)}</p>`)}
  <p id="chosen" hidden></p>
  <button type="button" class="link" id="clear" hidden>${both(s => escapeHtml(s.clear),"span")}</button>
  <button type="button" id="send" class="big primary" disabled>${both(s => escapeHtml(s.send),"span")}</button>
  <progress id="progress" value="0" max="1" hidden></progress>
  <p id="status" role="status" aria-live="polite"></p>
  <ul id="failed" hidden></ul>
  <div id="after" hidden>${both(s => `<p class="ok">${escapeHtml(s.thanks)}</p><p class="muted">${escapeHtml(s.more)}</p>`)}</div>
</section>
<section>
  ${both(s => `<h2>${escapeHtml(s.codeTitle)}</h2>`)}
  <p class="code" id="code"></p>
  ${both(s => `<p class="muted">${escapeHtml(s.codeHint)}</p>`)}
  <button type="button" class="link" id="other">${both(s => escapeHtml(s.codeOther),"span")}</button>
  <div id="otherBox" hidden><input class="text" id="otherCode" maxlength="11" autocomplete="off" inputmode="text" aria-label="code">
    <p id="otherBad" class="bad" hidden>${both(s => escapeHtml(s.codeBad))}</p>
    <button type="button" class="big secondary" id="useOther">${both(s => escapeHtml(s.codeUse),"span")}</button></div>
</section>
</main></body></html>`;
}

export const contributeScript = `"use strict";
const S = ${JSON.stringify(STRINGS)};
const app = document.querySelector("#app");
const $ = id => document.getElementById(id);
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const VALID = /^[2-9A-HJKMNP-TV-Z]{10}$/;
let lang = app.dataset.lang === "en" ? "en" : "he";
const t = (key, vars) => String(vars.n === 1 && S[lang][key + "1"] ? S[lang][key + "1"] : S[lang][key]).replace(/\\{(\\w+)\\}/g, (_, k) => vars[k]);
function show() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "he" ? "rtl" : "ltr";
  for (const el of document.querySelectorAll("[data-lang]")) if (el !== app) el.hidden = el.dataset.lang !== lang;
  $("switch").textContent = S[lang].language;
  document.title = S[lang].title + " · HeOCR";
  pickedText();
}
function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, b => ALPHABET[b % ALPHABET.length]).join("");
}
let code = null;
try { code = localStorage.getItem("heocr-contribution-code"); } catch {}
if (!code || !VALID.test(code)) code = newCode();
function keep() { try { localStorage.setItem("heocr-contribution-code", code); } catch {} }
const shown = c => c.slice(0, 5) + "-" + c.slice(5);
$("code").textContent = shown(code);
const consent = $("consent"), adult = $("adult"), send = $("send");
const pickers = [$("camera"), $("gallery"), $("files")];
let picked = [];
const same = (a, b) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
function ready() { send.disabled = busy || !(consent.checked && adult.checked && picked.length); }
function pickedText() {
  const n = picked.length;
  $("chosen").hidden = !n; $("clear").hidden = !n;
  $("chosen").textContent = n ? t("chosen", {n}) : "";
}
let busy = false;
/** The last round's "uploaded" and thanks must not stand beside new files that are still waiting. */
function earlier() {
  $("status").textContent = ""; $("status").className = "";
  $("progress").hidden = true; $("failed").hidden = true; $("after").hidden = true;
}
$("switch").addEventListener("click", () => {
  lang = lang === "he" ? "en" : "he";
  consent.checked = false;
  show(); ready();
});
consent.addEventListener("change", ready);
adult.addEventListener("change", ready);
for (const input of pickers) input.addEventListener("change", () => {
  for (const file of Array.from(input.files)) if (!picked.some(p => same(p, file))) picked.push(file);
  input.value = "";  // the same button can add more
  if (picked.length && !busy) earlier();
  pickedText(); ready();
});
$("clear").addEventListener("click", () => { if (!busy) { picked = []; pickedText(); ready(); } });
$("other").addEventListener("click", () => { $("otherBox").hidden = !$("otherBox").hidden; });
$("useOther").addEventListener("click", () => {
  const typed = $("otherCode").value.toUpperCase().replace(/[^0-9A-Z]/g, "");
  $("otherBad").hidden = VALID.test(typed);
  if (!VALID.test(typed)) return;
  code = typed; keep();
  $("code").textContent = shown(code);
  $("otherBox").hidden = true;
});
send.addEventListener("click", async () => {
  if (send.disabled) return;
  busy = true; ready();
  const list = picked.slice(), left = [];
  const failed = $("failed"), status = $("status"), progress = $("progress");
  failed.replaceChildren(); failed.hidden = true;
  status.className = "";
  progress.hidden = false; progress.max = list.length; progress.value = 0;
  let uploaded = 0, failures = 0;
  for (const [i, file] of list.entries()) {
    status.textContent = t("sending", {i: i + 1, n: list.length});
    let error = null;
    try {
      const response = await fetch("/api/contribute/upload", {
        method: "POST", credentials: "omit", body: file, headers: {
          "content-type": "application/octet-stream",
          "x-contrib-code": code,
          "x-contrib-consent": "confirmed",
          "x-contrib-consent-version": app.dataset.version,
          "x-contrib-consent-language": lang,
          "x-contrib-adult": "confirmed",
          "x-contrib-filename": encodeURIComponent(file.name || "file"),
          ...(app.dataset.package ? {"x-contrib-package": app.dataset.package} : {}),
          ...(app.dataset.manifest ? {"x-contrib-manifest": app.dataset.manifest} : {}),
          ...(app.dataset.preview ? {"x-contrib-preview": app.dataset.preview} : {})
        }
      });
      let result = {};
      try { result = await response.json(); } catch {}
      if (response.ok) { uploaded++; keep(); }
      else error = S[lang].errors[result.error] || S[lang].errors.other;
    } catch { error = S[lang].errors.network; }
    if (error) {
      failures++; left.push(file);
      const row = document.createElement("li");
      const name = document.createElement("bdi");
      name.textContent = file.name;
      row.append(name, " – " + error);
      failed.append(row);
    }
    progress.value = i + 1;
  }
  status.textContent = t("done", {n: uploaded}) + (failures ? " · " + t("failedSome", {n: failures}) : "");
  status.className = failures ? "bad" : "ok";
  failed.hidden = !failures;
  $("after").hidden = !uploaded;
  for (const el of $("after").querySelectorAll("[data-lang]")) el.hidden = el.dataset.lang !== lang;
  picked = left;  // what failed stays chosen, to try again
  busy = false; pickedText(); ready();
});
show();
`;
