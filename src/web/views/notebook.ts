import { estimateNotebookLines, notebookCode, NOTEBOOK_API, NOTEBOOK_MAX_BYTES,
  type NotebookPage, type NotebookPrompt, type NotebookUpload } from "../../shared/notebook";
import { ApiFailure, get, post } from "../api";
import { h } from "../dom";
import { lang } from "../i18n";

export const NOTEBOOK_COPY = {
  he: {
    title: "כתיבה במחברת", label: "בחירת טקסט", page: "הטקסט להעתקה", code: "קוד העמוד", open: "פתיחת עמוד לפי קוד",
    instructions: "השתמשו במחברת עם שורות ברורות וכתבו את קוד העמוד בראש הדף. העתיקו כל שורה ממוספרת לשורה נפרדת במחברת, בלי המספר. צלמו את כל הדף מלמעלה.",
    photo: "צילום עמוד המחברת", upload: "שליחת צילום", privacy: "בצילום רואים רק את הדף הזה, בלי פרטים אישיים או אנשים.",
    sent: "הצילום התקבל וממתין לבדיקה.", flagged: "הצילום התקבל וממתין לבדיקה של מספר השורות.",
    badPhoto: "לא הצלחנו לקרוא את הצילום. בחרו תמונה ברורה בפורמט JPEG או PNG.",
    already: "כבר התקבל צילום לקוד הזה.", retry: "לא הצלחנו להשלים את הפעולה. אפשר לנסות שוב.",
    unavailable: "כתיבה במחברת אינה זמינה כרגע.",
  },
  en: {
    title: "Notebook mode", label: "Choose a text", page: "Text to copy", code: "Page code", open: "Open page by code",
    instructions: "Use a notebook with clear ruled lines and write the page code at the top. Copy each numbered entry onto its own notebook line, leaving out the number. Photograph the whole page from directly above.",
    photo: "Photo of your notebook page", upload: "Upload photo", privacy: "The photo shows only this page, with no personal details or people.",
    sent: "Photo received and waiting for review.", flagged: "Photo received and flagged for a line-count check.",
    badPhoto: "We couldn’t read this photo. Choose a clear JPEG or PNG.",
    already: "A photo has already been received for this code.", retry: "That didn’t go through. Please try again.",
    unavailable: "Notebook mode is currently unavailable.",
  },
} as const;

async function preparePhoto(file: File) {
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

export function notebookView(signedOut: () => void) {
  const language = lang(), copy = NOTEBOOK_COPY[language];
  const notice = h("p", { role: "status", "aria-live": "polite" });
  const choices = h("select", { disabled: true });
  const code = h("input", { required: true, maxLength: 15, dir: "ltr", autocomplete: "off", spellcheck: false,
    autocapitalize: "characters", pattern: "NB-[0-9A-F]{12}", oninput: () => { code.value = code.value.toUpperCase(); } });
  const file = h("input", { type: "file", accept: "image/*", required: true });
  const privacy = h("input", { type: "checkbox", required: true });
  const upload = h("button", { type: "submit", class: "act primary", disabled: true }, copy.upload);
  const existing = h("button", { type: "button", class: "act", disabled: true }, copy.open);
  const prompt = h("section", { class: "card", hidden: true });
  let catalogSha256 = "", stopped = false;

  function fail(error: unknown) {
    if (stopped) return;
    if (error instanceof ApiFailure && error.status === 401) return signedOut();
    notice.textContent = error instanceof ApiFailure && error.status === 404 ? copy.unavailable : copy.retry;
  }

  function show(page: NotebookPage) {
    if (stopped) return;
    code.value = page.code;
    if (Array.from(choices.options).some(option => option.value === page.id)) choices.value = page.id;
    prompt.replaceChildren(h("h2", {}, copy.page),
      h("p", {}, `${copy.code} `, h("bdi", { dir: "ltr" }, page.code)),
      h("ol", { dir: "rtl", lang: "he" }, ...page.lines.map(line => h("li", {}, line))),
      h("p", { class: "small" }, h("a", { href: page.source.url, rel: "noreferrer" }, page.title[language])));
    prompt.hidden = false;
  }

  async function load(openExisting = false) {
    existing.disabled = choices.disabled = upload.disabled = true;
    notice.textContent = "";
    try {
      if (openExisting) {
        const requested = code.value.trim().toUpperCase();
        if (!notebookCode.test(requested)) throw new Error("page code");
        show(await get<NotebookPage>(`${NOTEBOOK_API}/pages/${requested}`));
      } else {
        show(await post<NotebookPage>(`${NOTEBOOK_API}/pages`, { promptId: choices.value, catalogSha256 }));
      }
      upload.disabled = false;
    } catch (error) {
      fail(error);
    } finally {
      choices.disabled = existing.disabled = false;
    }
  }

  choices.onchange = () => { void load(); };
  existing.onclick = () => { void load(true); };
  const form = h("form", { class: "card", onsubmit: async (event: Event) => {
    event.preventDefault();
    const image = file.files?.[0], value = code.value.trim().toUpperCase();
    if (!image || !privacy.checked || !notebookCode.test(value)) return;
    choices.disabled = existing.disabled = upload.disabled = true;
    notice.textContent = "";
    try {
      const photo = await preparePhoto(image).catch(() => null);
      if (stopped) return;
      if (!photo) { notice.textContent = copy.badPhoto; return; }
      const headers = new Headers({ "content-type": "image/jpeg", "x-notebook-privacy": "confirmed" });
      if (photo.detected !== null && photo.detected <= 200) headers.set("x-notebook-lines", String(photo.detected));
      const response = await fetch(`${NOTEBOOK_API}/pages/${value}/photo`, { method: "POST", headers, body: photo.blob });
      if (response.status === 401) return signedOut();
      if (response.status === 409) { notice.textContent = copy.already; return; }
      if (!response.ok) throw new Error("upload");
      const result = await response.json() as NotebookUpload;
      notice.textContent = result.flag ? copy.flagged : copy.sent;
      file.value = "";
      privacy.checked = false;
    } catch (error) {
      fail(error);
    } finally {
      choices.disabled = existing.disabled = upload.disabled = false;
    }
  }}, h("label", {}, copy.code, " ", code), existing,
  h("label", {}, copy.photo, " ", file), h("label", {}, privacy, " ", copy.privacy), upload);

  void get<{ catalogSha256: string; choices: Pick<NotebookPrompt, "id" | "title">[] }>(NOTEBOOK_API).then(result => {
    if (stopped) return;
    catalogSha256 = result.catalogSha256;
    choices.replaceChildren(...result.choices.map(item => h("option", { value: item.id }, item.title[language])));
    return load();
  }).catch(fail);

  return { el: h("div", {}, h("h1", {}, copy.title), h("p", {}, copy.instructions),
    h("p", {}, h("a", { href: `/write/notebook?lang=${language === "he" ? "en" : "he"}`, lang: language === "he" ? "en" : "he" },
      language === "he" ? "English" : "עברית")), h("label", {}, copy.label, " ", choices), prompt, form, notice),
    dispose: () => { stopped = true; },
  };
}
