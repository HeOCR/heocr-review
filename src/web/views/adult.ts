import { ADULT_API, ADULT_COUNTER_FROM, ADULT_GOAL, ADULT_PDF, ADULT_SHEETS, type AdultKind, type AdultPackSheet, type AdultPrompt, type AdultState, type AdultUpload } from "../../shared/adult";
import { ApiFailure, get } from "../api";
import { bdi, h } from "../dom";
import { lang } from "../i18n";
import { preparePhoto } from "./notebook";

export const ADULT_COPY = {
  he: {
    hub: "כתב יד של מבוגרים", unavailable: "דף כתב היד של מבוגרים סגור כרגע בשרת הזה (התרומה הפתוחה כבויה). נסו שוב מאוחר יותר.",
    title: "כתב יד של מבוגרים: דף אחד, בטלפון",
    intro: "ההשתתפות מגיל 18 ומעלה. כותבים בכתב היד הרגיל שלכם, מצלמים ושולחים. הכול נתרם לנחלת הכלל (CC0), בלי שם ובלי פרטים אישיים.",
    counter: (n: number, goal: number) => `כבר ${n} כותבים וכותבות, היעד ${goal}`,
    step1: "1. מה כותבים", sheets: "הורדת דפי ההעתקה להדפסה (PDF)", or: "או: כתבו על כל נייר את המשפט שעל המסך",
    sheetHint: `בדפי ההעתקה יש ${ADULT_SHEETS} דפים ממוספרים וגם דף ריק אחרון. אפשר לכתוב דף אחד או כמה.`,
    another: "משפט אחר", writeOn: "העתיקו את המשפט בכתב ידכם, שורה אחת או שתיים, על נייר רגיל.",
    free: "ועוד דף אחד חופשי משלכם: פתק, מכתב או רשימה, על נייר רגיל, בכתב ידכם, לפחות עשר שורות. בלי פרטים אישיים או רגישים.",
    packTitle: "כתב יד של מבוגרים: שלושה דפים, בטלפון",
    packIntro: "הכנו לכם שלושה דפים, עשר שורות בכל דף. העתיקו כל דף בכתב ידכם על נייר נפרד, שורה מתחת לשורה, ואז צלמו ושלחו אותו.",
    packTime: "אפשר לעצור ולחזור: הדפים יחכו לכם כאן. נשמח לקבל את הצילום הראשון בתוך שבועיים.",
    packSheet: (n: number, sent: boolean) => `דף ${n}${sent ? " (נשלח, תודה)" : ""}`,
    paperHint: "כל נייר מתאים, ועדיף דף מפנקס רגיל עם שורות. עט כחול או שחור, שניהם בסדר.",
    optional: "פרטים אפשריים (לא חובה)", ink: "צבע העט", inkBlue: "כחול", inkBlack: "שחור", notebookQ: "דף מפנקס עם שורות?", twoSidedQ: "הדף כתוב משני הצדדים?",
    unset: "לא צוין", yes: "כן", no: "לא",
    step2: "2. מצלמים ושולחים", kind: "מה בצילום", kSheet: "דף מדפי ההעתקה", kPrompt: "המשפט שעל המסך", kFree: "דף חופשי",
    sheetNo: "מספר הדף (למעלה בדף, למשל 3/38)", photo: "צילום הדף, ישר מלמעלה ובאור טוב", pick: "צילום או בחירת תמונה", picked: "✓ נבחרה תמונה: ",
    privacy: "בצילום רואים רק את הדף, בלי שמות, פרטים אישיים או אנשים.", send: "שליחה",
    sent: "תודה! הצילום התקבל. אפשר לשלוח עוד דף.", dup: "הצילום הזה כבר התקבל.",
    bad: "לא הצלחנו לקרוא את הצילום. בחרו תמונה ברורה (JPEG או PNG).", limit: "הגעתם למספר הצילומים שאפשר לשלוח ביום. התמונה לא נשמרה. אפשר להמשיך מחר.", withdrawn: "ההשתתפות שלך הופסקה, ולכן אי אפשר לשלוח תמונות נוספות. התמונה לא נשמרה.", retry: "לא הצלחנו לשלוח. אפשר לנסות שוב.", need: "בחרו צילום וסמנו את האישור.",
  },
  en: {
    hub: "Adult handwriting", unavailable: "The adult handwriting page is closed on this server right now (open contribution is off). Please try again later.",
    title: "Adult handwriting: one page, on your phone",
    intro: "For people aged 18 or over. Write in your usual handwriting, photograph it and send it. Everything is donated to the public domain (CC0), with no name and no personal details.",
    counter: (n: number, goal: number) => `${n} writers so far, goal ${goal}`,
    step1: "1. What to write", sheets: "Download the copy sheets to print (PDF)", or: "Or: write the sentence on screen on any paper",
    sheetHint: `The copy sheets have ${ADULT_SHEETS} numbered pages and a blank last one. Write one page or several.`,
    another: "Another sentence", writeOn: "Copy the sentence in your own handwriting, one or two lines, on ordinary paper.",
    free: "Plus one free page of your own: a note, letter or list, on ordinary paper, in your handwriting, at least ten lines. Nothing personal or sensitive.",
    packTitle: "Adult handwriting: three sheets, on your phone",
    packIntro: "We prepared three sheets for you, ten lines each. Copy each sheet in your own handwriting onto its own piece of paper, line under line, then photograph and send it.",
    packTime: "You can stop and come back: the sheets stay here for you. We would be glad to get the first photo within two weeks.",
    packSheet: (n: number, sent: boolean) => `Sheet ${n}${sent ? " (sent, thank you)" : ""}`,
    paperHint: "Any paper is welcome, and a page from an ordinary lined notebook is best. A blue or black pen are both fine.",
    optional: "Optional details", ink: "Ink", inkBlue: "Blue", inkBlack: "Black", notebookQ: "Lined notebook page?", twoSidedQ: "Written on both sides?",
    unset: "Not specified", yes: "Yes", no: "No",
    step2: "2. Photograph and send", kind: "What is in the photo", kSheet: "A copy-sheet page", kPrompt: "The sentence on screen", kFree: "A free page",
    sheetNo: "Sheet number (printed at the top, e.g. 3/38)", photo: "Photo of the page, straight from above, in good light", pick: "Take or choose a photo", picked: "✓ Photo chosen: ",
    privacy: "The photo shows only the page, with no names, personal details or people.", send: "Send",
    sent: "Thank you! The photo was received. You can send another page.", dup: "This photo was already received.",
    bad: "We couldn’t read this photo. Choose a clear picture (JPEG or PNG).", limit: "You have reached the number of photos you can send in a day. This photo was not saved. You can continue tomorrow.", withdrawn: "You have withdrawn, so no more photos can be sent. This photo was not saved.", retry: "That didn’t go through. Please try again.", need: "Choose a photo and tick the box.",
  },
} as const;

/**
 * The sentence on screen, by id. A phone may reload the page while its camera is open, and the photo must carry the
 * sentence that was copied, not a new random one.
 */
const SENTENCE = "heocr-review.adult-sentence";
function keptSentence(): string | null {
  try { return sessionStorage.getItem(SENTENCE); } catch { return null; }
}
function keepSentence(id: string): void {
  try { sessionStorage.setItem(SENTENCE, id); } catch { /* storage blocked: the page still works */ }
}

export function adultView(signedOut: () => void) {
  const language = lang(), copy = ADULT_COPY[language];
  let stopped = false, planned = false, prompts: AdultPrompt[] = [], current: AdultPrompt | null = null;
  const counter = h("p", { class: "muted", role: "status", hidden: true });
  const promptBox = h("blockquote", { dir: "rtl", lang: "he", class: "adult-prompt" });
  const idLine = h("small", { dir: "ltr" });
  const notice = h("p", { role: "status", "aria-live": "polite" });
  const title = h("h1", {}, copy.title);
  const kind = h("select");
  const what = h("section", { class: "card" }, h("h2", {}, copy.step1));
  const sheet = h("input", { type: "number", min: 1, max: ADULT_SHEETS, inputmode: "numeric", dir: "ltr" });
  const sheetLabel = h("label", {}, copy.sheetNo, " ", sheet);
  // The browser's own file button is in the browser's language, so ours covers it and says when a photo was chosen.
  const chosen = h("p", { class: "adult-chosen", role: "status" });
  const showChosen = () => { chosen.replaceChildren(...(file.files?.[0] ? [copy.picked, bdi(file.files[0].name)] : [])); };
  const file = h("input", { type: "file", accept: "image/*", onchange: showChosen });
  const privacy = h("input", { type: "checkbox", required: true });
  const choice = (...options: [string, string][]) => h("select", {}, h("option", { value: "" }, copy.unset), ...options.map(([v, l]) => h("option", { value: v }, l)));
  const ink = choice(["blue", copy.inkBlue], ["black", copy.inkBlack]);
  const notebook = choice(["yes", copy.yes], ["no", copy.no]);
  const twoSided = choice(["yes", copy.yes], ["no", copy.no]);
  const send = h("button", { type: "submit", class: "act primary" }, copy.send);
  const draw = (kept: string | null = null) => {
    current = prompts.find(p => p.id === kept) ?? prompts[Math.floor(Math.random() * prompts.length)] ?? null;
    if (current) keepSentence(current.id);
    promptBox.textContent = current?.text ?? "";
    idLine.textContent = current?.id ?? "";
  };
  const sync = () => { sheetLabel.hidden = kind.value !== "sheet"; };
  kind.onchange = sync;
  /** What to write and what a photo may show: the writer's own sheets, or the general ones. */
  const plan = (pack: AdultPackSheet[] | undefined) => {
    const next = pack?.findIndex(s => !s.sent) ?? -1;
    const options: [string, string][] = pack ? pack.map((s, i) => [`pack:${i + 1}`, copy.packSheet(i + 1, s.sent)]) : [["sheet", copy.kSheet], ["prompt", copy.kPrompt]];
    kind.replaceChildren(...[...options, ["free", copy.kFree] as const].map(([value, label]) => h("option", { value }, label)));
    kind.value = !pack ? "sheet" : next < 0 ? "free" : `pack:${next + 1}`;
    sync();
    title.textContent = pack ? copy.packTitle : copy.title;
    what.replaceChildren(h("h2", {}, copy.step1), ...(pack ? [
      h("p", {}, copy.packIntro), h("p", { class: "muted" }, copy.packTime),
      ...pack.map((s, i) => h("details", { class: "adult-sheet", open: i === next }, h("summary", {}, copy.packSheet(i + 1, s.sent)),
        h("ol", { dir: "rtl", lang: "he" }, ...s.lines.map(line => h("li", {}, line))))),
    ] : [
      h("p", {}, h("a", { href: ADULT_PDF, class: "act primary", download: "" }, copy.sheets)), h("p", { class: "muted" }, copy.sheetHint),
      h("p", {}, copy.or), promptBox, idLine, h("p", { class: "muted" }, copy.writeOn),
      h("button", { type: "button", class: "act quiet", onclick: () => draw() }, copy.another),
    ]), h("p", {}, copy.free), h("p", { class: "muted" }, copy.paperHint));
  };

  const form = h("form", { class: "card", onsubmit: async (event: Event) => {
    event.preventDefault();
    const image = file.files?.[0];
    const [k, own = ""] = kind.value.split(":") as [AdultKind, string?];
    const ref = k === "pack" ? own : k === "sheet" ? sheet.value.trim() : k === "prompt" ? current?.id ?? "" : "";
    if (!image || !privacy.checked || (k !== "free" && !ref)) { notice.textContent = copy.need; return; }
    send.disabled = true;
    notice.textContent = "";
    try {
      const photo = await preparePhoto(image).catch(() => null);
      if (stopped) return;
      if (!photo) { notice.textContent = copy.bad; return; }
      const response = await fetch(`${ADULT_API}/photo`, { method: "POST", body: photo.blob, headers: {
        "content-type": "image/jpeg", "x-adult-kind": k, "x-adult-ref": ref, "x-adult-privacy": "confirmed",
        "x-adult-ink": ink.value, "x-adult-notebook": notebook.value, "x-adult-two-sided": twoSided.value } });
      if (response.status === 401) return signedOut();
      if (response.status === 403 || response.status === 429) {
        const { error } = await response.json() as { error?: string };
        notice.textContent = error === "withdrawn" ? copy.withdrawn : error === "daily_limit" ? copy.limit : copy.retry;
        return;
      }
      if (!response.ok) { notice.textContent = response.status === 400 || response.status === 415 ? copy.bad : copy.retry; return; }
      const result = await response.json() as AdultUpload;
      notice.textContent = result.duplicate ? copy.dup : copy.sent;
      file.value = "";
      showChosen();
      privacy.checked = false;
      if (k === "prompt") draw();
      if (k === "pack") planned = false;
      void refresh();
    } catch {
      if (!stopped) notice.textContent = copy.retry;
    } finally {
      send.disabled = false;
    }
  } }, h("label", {}, copy.kind, " ", kind), sheetLabel, h("label", { class: "adult-photo" }, copy.photo, file, h("span", { class: "act", "aria-hidden": "true" }, copy.pick)), chosen,
    h("fieldset", {}, h("legend", {}, copy.optional), h("label", {}, copy.ink, " ", ink), " ", h("label", {}, copy.notebookQ, " ", notebook), " ",
      h("label", {}, copy.twoSidedQ, " ", twoSided)),
    h("label", { class: "check" }, privacy, h("span", {}, copy.privacy)), send, notice);

  async function refresh() {
    try {
      const state = await get<AdultState>(ADULT_API);
      if (stopped) return;
      prompts = state.prompts;
      if (!planned) plan(state.pack);
      planned = true;
      counter.hidden = state.writers < ADULT_COUNTER_FROM;
      counter.textContent = copy.counter(state.writers, state.goal || ADULT_GOAL);
      if (!current) draw(keptSentence());
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) return signedOut();
      if (stopped) return;
      if (!kind.options.length) plan(undefined);
      notice.textContent = copy.retry;
    }
  }
  void refresh();

  const el = h("div", { class: "adult" }, title, h("p", {}, copy.intro), counter,
    what,
    h("section", { class: "card" }, h("h2", {}, copy.step2), form));
  return { el, dispose: () => { stopped = true; } };
}
