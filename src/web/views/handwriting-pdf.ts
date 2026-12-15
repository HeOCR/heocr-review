import type { NotebookPage } from "../../shared/notebook";

// Two A4 faces per assignment. Browser text shaping preserves RTL, vowel marks
// and mixed runs without sending a writer code or text to a rendering service.
const scale = 8; // pixels/mm, ~203 dpi
const width = 210 * scale, height = 297 * scale;
const labels = {
  he: ["הטקסט להעתקה", "דף לכתיבה", "העתיקו כל שורה לשורה המתאימה בדף הכתיבה, בלי המספרים.", "צלמו או סרקו רק את הדף הזה, כולל הקוד."],
  en: ["Text to copy", "Writing sheet", "Copy each line onto the matching rule on the writing sheet. Leave out the numbers.", "Photograph or scan only this sheet, including the code."],
} as const;

function draw(ctx: CanvasRenderingContext2D, page: NotebookPage, lang: "he" | "en", sheet: boolean) {
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, width, height);
  const copy = labels[lang];
  function text(value: string, x: number, y: number, size: number, rtl: boolean, max = 178, bold = false) {
    ctx.direction = rtl ? "rtl" : "ltr";
    ctx.textAlign = "start";
    ctx.fillStyle = "#172632";
    ctx.font = `${bold ? "bold " : ""}${size * scale}px Arial, sans-serif`;
    ctx.fillText(value, x * scale, y * scale, max * scale);
  }
  text("HeOCR   /   " + page.code, 16, 21, 5, false, 94, true);
  text(copy[sheet ? 1 : 0], lang === "he" ? 194 : 144, 21, 6, lang === "he", 65, true);
  text(copy[sheet ? 3 : 2], lang === "he" ? 194 : 16, 30, 4, lang === "he");
  const step = 237 / page.lines.length;
  page.lines.forEach((line, index) => {
    const y = 34 + step * (index + 1);
    text(String(index + 1), 187, y, 3.4, false, 7);
    if (sheet) {
      ctx.fillStyle = "#a2b0bb";
      ctx.fillRect(16 * scale, y * scale, 167 * scale, 1.5);
    } else {
      text(line, 183, y, Math.min(4.6, step * .72), true, 167);
    }
  });
  text(page.title + "  ·  " + page.author, 194, 281, 3.5, true, 116);
  text("review.heocr.org/write/print", 16, 281, 3.5, false, 56);
}

// A small image-only PDF. No contributor strings enter the PDF object syntax.
export async function handwritingPDF(pages: NotebookPage[], lang: "he" | "en") {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("canvas unavailable");
  const parts: BlobPart[] = [], offsets: number[] = [];
  let bytes = 0;
  const add = (data: string | Blob) => {
    parts.push(data);
    bytes += typeof data === "string" ? data.length : data.size; // ASCII only
  };
  function object(body: string, stream?: Blob) {
    offsets.push(bytes);
    add(`${offsets.length} 0 obj\n<< ${body} >>\n`);
    if (stream) {
      add("stream\n");
      add(stream);
      add("\nendstream\n");
    }
    add("endobj\n");
  }
  add("%PDF-1.4\n");
  object("/Type /Catalog /Pages 2 0 R");
  const ids = Array.from({length:pages.length * 2}, (_, i) => `${4 + 2 * i} 0 R`);
  object(`/Type /Pages /Count ${ids.length} /Kids [${ids.join(" ")}]`);
  const paint = new Blob(["q 595.28 0 0 841.89 0 0 cm /Pic Do Q"]);
  object(`/Length ${paint.size}`, paint);
  for (const page of pages) for (const sheet of [false, true]) {
    draw(ctx, page, lang, sheet);
    const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", .94));
    if (jpeg?.type !== "image/jpeg") throw new Error("encoding failed");
    object(`/Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Contents 3 0 R /Resources << /XObject << /Pic ${offsets.length + 2} 0 R >> >>`);
    object(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.size}`, jpeg);
  }
  canvas.width = canvas.height = 0;
  const xref = bytes;
  add(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets) add(String(offset).padStart(10, "0") + " 00000 n \n");
  add(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}
