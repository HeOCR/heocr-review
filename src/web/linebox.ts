/**
 * Finds the orange outline a line-review image draws around the line under review.
 *
 * Review images are page crops with the line outlined in orange and about one line of context above and below.
 * Knowing where the outline is lets the page show the outlined line at a readable size instead of fitting the whole
 * crop into a small box. Brown parchment shares the outline's hue, so a pixel's colour alone is not enough: the
 * outline is found by its two vertical edges (the columns with the most outline-coloured pixels) and the rows
 * between them that are mostly outline-coloured (its top and bottom).
 */
export interface LineBox { x: number; y: number; width: number; height: number }

/** Outline orange: hue 15–40°, saturated and bright. Parchment is darker or greyer. */
function isOutline(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max < 153 || max === 0 || (max - min) / max < 0.6 || max !== r) return false;
  const hue = (60 * (g - b)) / (max - min);
  return hue >= 14.4 && hue <= 39.6;
}

/** `data` is RGBA, row by row, as ImageData gives it. Returns null when the image has no outline. */
export function findLineBox(data: ArrayLike<number>, width: number, height: number): LineBox | null {
  if (width < 4 || height < 4 || data.length < width * height * 4) return null;
  const mask = new Uint8Array(width * height);
  const cols = new Uint32Array(width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (isOutline(data[i]!, data[i + 1]!, data[i + 2]!)) { mask[y * width + x] = 1; cols[x]!++; }
    }
  }
  let peak = 0;
  for (const c of cols) peak = Math.max(peak, c);
  if (peak < 8) return null;
  let left = -1;
  let right = -1;
  for (let x = 0; x < width; x++) {
    if (cols[x]! >= 0.7 * peak) { if (left < 0) left = x; right = x; }
  }
  if (right - left < 8) return null;
  const span = right - left + 1;
  // The top and bottom lie on the vertical edges' longest unbroken run (gaps of up to 8 pixels allowed, where ink or
  // JPEG noise crosses an edge), so parchment above or below the outline cannot pass for an edge row.
  const run = (x: number): [number, number] => {
    let best: [number, number] = [-1, -2];
    let start = -1;
    let last = -100;
    for (let y = 0; y < height; y++) {
      if (!mask[y * width + x]) continue;
      if (y - last > 9) start = y;
      last = y;
      if (last - start > best[1] - best[0]) best = [start, last];
    }
    return best;
  };
  const [l0, l1] = run(left);
  const [r0, r1] = run(right);
  const lo = Math.max(0, Math.min(l0, r0) - 2);
  const hi = Math.min(height - 1, Math.max(l1, r1) + 2);
  let top = -1;
  let bottom = -1;
  for (let y = lo; y <= hi; y++) {
    let n = 0;
    for (let x = left; x <= right; x++) n += mask[y * width + x]!;
    if (n >= 0.5 * span) { if (top < 0) top = y; bottom = y; }
  }
  if (top < 0 || bottom - top < 4) return null;
  return { x: left, y: top, width: span, height: bottom - top + 1 };
}

/**
 * The scale (CSS pixels per image pixel) at which the outlined line is shown: at least what fits the crop's width,
 * enough to make the outline `target` CSS pixels tall, and never more than 3× the image's own pixels. A tall crop
 * (one letter, or a line written down the page) stops at 45% of the viewport's height, unless the outline needs more.
 */
export function readingScale(box: LineBox | null, image: { width: number; height: number },
  containerWidth: number, viewportHeight: number, target = 72): number {
  const fit = containerWidth / Math.max(1, image.width);
  const legible = box ? target / Math.max(1, box.height) : 0;
  const tallest = Math.max(legible, (0.45 * viewportHeight) / Math.max(1, image.height));
  return Math.min(3, Math.max(legible, Math.min(fit, tallest)));
}
