import { estimateNotebookLines, notebookCode, NOTEBOOK_API, NOTEBOOK_MAX_BYTES,
  type NotebookChoices, type NotebookPage, type NotebookUpload } from "../../shared/notebook";
import { ApiFailure, get, post } from "../api";
import { handwritingPDF } from "./handwriting-pdf";
import { h } from "../dom";
import { lang } from "../i18n";

export const NOTEBOOK_COPY = {
  he: {
    title: "כתיבה במחברת", printTitle: "הדפסה וכתיבה ביד", label: "בחירת סוג הטקסט", choose: "בחרו סוג טקסט", another: "עמוד אקראי נוסף",
    download: "הורדת חבילה חדשה (PDF)", count: "מספר דפי הכתיבה", exhausted: "אין עוד עמודים לבחירה הזאת. בחרו סוג אחר או חבילה קטנה יותר.",
    printInstructions: "הדפיסו על דפי A4 בצד אחד. לכל טקסט מצורף דף שורות עם אותו קוד. העתיקו כל שורה לשורה המתאימה, בלי המספרים. העלו בנפרד צילום או סריקה של כל דף כתוב עם הקוד שלו.",
    printPhoto: "צילום או סריקה של דף הכתיבה", page: "הטקסט להעתקה", code: "קוד העמוד", open: "פתיחת עמוד לפי קוד",
    instructions: "השתמשו במחברת רגילה, עם שורות או משבצות ברורות, וכתבו את קוד העמוד בראש הדף. העתיקו כל שורה ממוספרת לשורה נפרדת במחברת, בלי המספר. צלמו את כל הדף מלמעלה.",
    photo: "צילום עמוד המחברת", upload: "שליחת צילום", privacy: "בצילום רואים רק את הדף הזה, בלי פרטים אישיים או אנשים.",
    sent: "הצילום התקבל וממתין לבדיקה.", flagged: "הצילום התקבל וממתין לבדיקה של מספר השורות.",
    badPhoto: "לא הצלחנו לקרוא את הצילום. בחרו תמונה ברורה בפורמט JPEG או PNG.",
    already: "כבר התקבל צילום לקוד הזה.", retry: "לא הצלחנו להשלים את הפעולה. אפשר לנסות שוב.",
    unavailable: "כתיבה במחברת אינה זמינה כרגע.",
    sheetsFirst: "הכנו לכם שלושה דפים משלכם. נשמח שתכתבו קודם אותם.", sheetsLink: "לשלושת הדפים שלכם",
  },
  en: {
    title: "Notebook mode", printTitle: "Print and handwrite", label: "Genre", choose: "Choose a genre", another: "Another random page",
    download: "Download a new PDF pack", count: "Writing sheets", exhausted: "No more pages for this choice. Try a different genre or a smaller pack.",
    printInstructions: "Print one-sided on A4. Each text comes with a ruled sheet bearing the same code. Copy each line onto the matching rule without the numbers. Upload a photo or scan of each completed sheet separately with its code.",
    printPhoto: "Photo or scan of your writing sheet", page: "Text to copy", code: "Page code", open: "Open page by code",
    instructions: "Use an ordinary lined or grid notebook with clear lines and write the page code at the top. Copy each numbered entry onto its own notebook line, leaving out the number. Photograph the whole page from directly above.",
    photo: "Photo of your notebook page", upload: "Upload photo", privacy: "The photo shows only this page, with no personal details or people.",
    sent: "Photo received and waiting for review.", flagged: "Photo received and flagged for a line-count check.",
    badPhoto: "We couldn’t read this photo. Choose a clear JPEG or PNG.",
    already: "A photo has already been received for this code.", retry: "That didn’t go through. Please try again.",
    unavailable: "Notebook mode is currently unavailable.",
    sheetsFirst: "We prepared three sheets just for you. Please write those first.", sheetsLink: "Go to your three sheets",
  },
} as const;

export async function preparePhoto(file: File) {
  if (file.size > 20 * 1024 * 1024) throw new Error("photo too large");
  const image = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    function canvas(maxEdge: number, read = false) {
      const target = document.createElement("canvas");
      const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
      target.width = Math.max(1, Math.round(image.width * scale));
      target.height = Math.max(1, Math.round(image.height * scale));
      const ctx = target.getContext("2d", { alpha: false, willReadFrequently: read });
      if (!ctx) throw new Error("canvas unavailable");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, target.width, target.height);
      ctx.drawImage(image, 0, 0, target.width, target.height);
      return { target, ctx };
    }
    const { target: thumb, ctx } = canvas(960, true);
    const pixels = ctx.getImageData(0, 0, thumb.width, thumb.height).data;
    const detected = estimateNotebookLines(pixels, thumb.width, thumb.height);
    // Re-encode upright pixels to keep filenames and original camera metadata out of the upload.
    const { target } = canvas(2400);
    const blob = await new Promise<Blob | null>(resolve => target.toBlob(resolve, "image/jpeg", .92));
    if (!blob || blob.size > NOTEBOOK_MAX_BYTES) throw new Error("photo too large");
    return { blob, detected };
  } finally {
    image.close();
  }
}

export function notebookView(signedOut: () => void, printSize = 0) {
  const language = lang(), copy = NOTEBOOK_COPY[language];
  const notice = h("p", { role: "status", "aria-live": "polite" });
  const uploadNotice = h("p", { role: "status", "aria-live": "polite" });
  const choices = h("select", { disabled: true });
  const sizes = h("select", {}, ...[1, 2, 5, 10, 15, 20, 30].map(n => h("option", {value:n,selected:n===printSize}, String(n))));
  const issue = h("button", { type: "button", class: "act primary", disabled: true }, printSize ? copy.download : copy.another);
  const code = h("input", { required: true, maxLength: 15, dir: "ltr", autocomplete: "off", spellcheck: false,
    autocapitalize: "characters", pattern: "NB-[0-9A-F]{12}", oninput: () => { code.value = code.value.toUpperCase(); } });
  const file = h("input", { type: "file", accept: "image/*", required: true });
  const privacy = h("input", { type: "checkbox", required: true });
  const upload = h("button", { type: "submit", class: "act primary", disabled: true }, copy.upload);
  const existing = h("button", { type: "button", class: "act", disabled: true }, copy.open);
  const prompt = h("section", { class: "card", hidden: true });
  const sheets = h("section", { class: "card", hidden: true }, h("p", {}, copy.sheetsFirst), h("p", {}, h("a", { href: "#adult" }, copy.sheetsLink)));
  let catalogSha256 = "", stopped = false;

  function busy(active: boolean) {
    choices.disabled = sizes.disabled = existing.disabled = code.disabled = file.disabled = privacy.disabled = active;
    issue.disabled = active || !choices.value;
    upload.disabled = active || !notebookCode.test(code.value);
  }
  code.addEventListener("input", () => {
    upload.disabled = !notebookCode.test(code.value);
    file.value = "";
    privacy.checked = false;
  });
  function fail(error: unknown, where = notice) {
    if (stopped) return;
    if (error instanceof ApiFailure && error.status === 401) return signedOut();
    if (error instanceof ApiFailure && error.code === "notebook_exhausted") {
      notice.textContent = copy.exhausted;
      return;
    }
    where.textContent = error instanceof ApiFailure && error.status === 404 ? copy.unavailable : copy.retry;
  }

  function attribution(page: NotebookPage) {
    return h("p", { class: "small", dir: "auto" }, h("bdi", {}, page.title), " · ", h("bdi", {}, page.author));
  }
  function show(page: NotebookPage) {
    code.value = page.code;
    prompt.replaceChildren(h("h2", {}, copy.page),
      h("p", {}, copy.code, " ", h("bdi", { dir: "ltr" }, page.code)),
      h("ol", { dir: "rtl", lang: "he" }, ...page.lines.map(line => h("li", {}, line))),
      attribution(page));
    prompt.hidden = false;
  }
  async function load(openExisting = false) {
    busy(true);
    notice.textContent = "";
    uploadNotice.textContent = "";
    prompt.hidden = true;
    if (!openExisting) code.value = "";
    file.value = "";
    privacy.checked = false;
    try {
      if (openExisting) {
        const requested = code.value.trim().toUpperCase();
        if (!notebookCode.test(requested)) throw new Error("page code");
        const page = await get<NotebookPage>(`${NOTEBOOK_API}/pages/${requested}`);
        if (!stopped) show(page);
        return;
      }
      const pages = await post<NotebookPage[]>(`${NOTEBOOK_API}/pages`, {
        genre: choices.value, catalogSha256, mode: printSize ? "print" : "notebook", count: printSize ? Number(sizes.value) : 1,
      });
      if (stopped) return;
      if (!printSize) return show(pages[0]!);
      const pdf = await handwritingPDF(pages, language);
      if (stopped) return;
      const url = URL.createObjectURL(pdf);
      const link = h("a", { href: url, download: `HeOCR-${pages[0]!.code}.pdf` });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      code.value = pages.length === 1 ? pages[0]!.code : "";
      prompt.replaceChildren(...pages.map(page => h("div", {},
        h("button", { type: "button", class: "act", dir: "ltr", onclick: () => {
          if (existing.disabled) return;
          code.value = page.code;
          file.value = "";
          privacy.checked = false;
          upload.disabled = false;
          code.focus();
        } }, page.code), attribution(page))));
      prompt.hidden = false;
    } catch (error) {
      fail(error);
    } finally {
      busy(false);
    }
  }

  choices.onchange = () => {
    issue.disabled = !choices.value;
    if (!printSize && choices.value) void load();
  };
  issue.onclick = () => { void load(); };
  existing.onclick = () => { void load(true); };
  const form = h("form", { class: "card", onsubmit: async (event: Event) => {
    event.preventDefault();
    const image = file.files?.[0], value = code.value.trim().toUpperCase();
    if (!image || !privacy.checked || !notebookCode.test(value)) return;
    busy(true);
    uploadNotice.textContent = "";
    try {
      const photo = await preparePhoto(image).catch(() => null);
      if (stopped) return;
      if (!photo) { uploadNotice.textContent = copy.badPhoto; return; }
      const headers = new Headers({ "content-type": "image/jpeg", "x-notebook-privacy": "confirmed" });
      if (photo.detected !== null && photo.detected <= 200) headers.set("x-notebook-lines", String(photo.detected));
      const response = await fetch(`${NOTEBOOK_API}/pages/${value}/photo`, { method: "POST", headers, body: photo.blob });
      if (response.status === 401) return signedOut();
      if (response.status === 409) { uploadNotice.textContent = copy.already; return; }
      if (!response.ok) throw new Error("upload");
      const result = await response.json() as NotebookUpload;
      uploadNotice.textContent = result.flag ? copy.flagged : copy.sent;
      file.value = "";
      privacy.checked = false;
    } catch (error) {
      fail(error, uploadNotice);
    } finally {
      busy(false);
    }
  }}, h("label", {}, copy.code, " ", code), existing,
  h("label", {}, printSize ? copy.printPhoto : copy.photo, " ", file), h("label", {}, privacy, " ", copy.privacy), upload, uploadNotice);

  void get<NotebookChoices>(NOTEBOOK_API).then(result => {
    if (stopped) return;
    catalogSha256 = result.catalogSha256;
    sheets.hidden = !result.sheetsFirst;
    choices.replaceChildren(h("option", {value:"", disabled:true, selected:true}, copy.choose), ...result.choices.map(item => h("option", { value: item.id }, item.title[language])));
    busy(false);
  }).catch(fail);

  return { el: h("div", {}, h("h1", {}, printSize ? copy.printTitle : copy.title), sheets, h("p", {}, printSize ? copy.printInstructions : copy.instructions),
    h("p", {}, h("a", { href: `/write/${printSize ? "print" : "notebook"}?lang=${language === "he" ? "en" : "he"}&size=${printSize}`, lang: language === "he" ? "en" : "he" },
      language === "he" ? "English" : "עברית"), " · ",
      h("a", { href: printSize ? "#notebook" : "#print-handwriting" }, printSize ? copy.title : copy.printTitle)),
    h("section", {class:"card"}, h("label", {}, copy.label, " ", choices), " ",
      printSize ? h("label", {}, copy.count, " ", sizes) : null, " ", issue), notice, prompt, form),
    dispose: () => { stopped = true; },
  };
}
