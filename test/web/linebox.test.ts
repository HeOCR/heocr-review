import { describe, expect, it } from "vitest";
import { findLineBox, readingScale } from "../../src/web/linebox";

type Rgb = [number, number, number];
const PARCHMENT: Rgb = [196, 168, 120];
const DARK_PARCHMENT: Rgb = [184, 128, 48];
const OUTLINE: Rgb = [208, 120, 32];
const INK: Rgb = [40, 30, 20];

function image(width: number, height: number, background: Rgb) {
  const data = new Uint8ClampedArray(width * height * 4);
  const set = (x: number, y: number, [r, g, b]: Rgb) => {
    const i = (y * width + x) * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(x, y, background);
  const rect = (x0: number, y0: number, x1: number, y1: number, colour: Rgb, thickness = 2) => {
    for (let t = 0; t < thickness; t++) {
      for (let x = x0; x <= x1; x++) { set(x, y0 + t, colour); set(x, y1 - t, colour); }
      for (let y = y0; y <= y1; y++) { set(x0 + t, y, colour); set(x1 - t, y, colour); }
    }
  };
  return { data, set, rect };
}

describe("findLineBox", () => {
  it("finds the outline around the reviewed line", () => {
    const img = image(300, 90, PARCHMENT);
    for (let x = 20; x < 280; x += 3) for (let y = 40; y < 50; y++) img.set(x, y, INK);
    img.rect(5, 30, 294, 59, OUTLINE);
    expect(findLineBox(img.data, 300, 90)).toEqual({ x: 5, y: 30, width: 290, height: 30 });
  });

  it("ignores brown parchment of the same hue and stray orange specks", () => {
    const img = image(300, 90, PARCHMENT);
    for (let y = 0; y < 90; y++) for (let x = 0; x < 300; x += 2) if (y < 12) img.set(x, y, DARK_PARCHMENT);
    img.set(150, 5, OUTLINE);
    img.set(151, 5, OUTLINE);
    img.rect(3, 30, 296, 60, OUTLINE);
    expect(findLineBox(img.data, 300, 90)).toEqual({ x: 3, y: 30, width: 294, height: 31 });
  });

  it("returns null when there is no outline", () => {
    const img = image(120, 40, PARCHMENT);
    for (let x = 10; x < 110; x += 4) img.set(x, 20, INK);
    expect(findLineBox(img.data, 120, 40)).toBeNull();
    expect(findLineBox(new Uint8ClampedArray(0), 0, 0)).toBeNull();
  });

  it("finds a tall narrow outline around a single letter", () => {
    const img = image(55, 224, [240, 236, 220]);
    img.rect(6, 74, 49, 150, OUTLINE);
    expect(findLineBox(img.data, 55, 224)).toEqual({ x: 6, y: 74, width: 44, height: 77 });
  });
});

describe("readingScale", () => {
  const vh = 800;
  it("fits the width when the line is already tall enough", () => {
    expect(readingScale({ x: 0, y: 100, width: 500, height: 110 }, { width: 560, height: 324 }, 560, vh)).toBe(1);
  });
  it("enlarges a wide, short line past the container width so it can be read", () => {
    // A 1,500-pixel-wide crop fitted to a phone leaves a 120-pixel line 27 CSS pixels tall.
    expect(readingScale({ x: 10, y: 114, width: 1478, height: 120 }, { width: 1498, height: 348 }, 340, vh)).toBeCloseTo(0.6);
  });
  it("never enlarges past 3x the image's own pixels", () => {
    expect(readingScale({ x: 0, y: 17, width: 237, height: 23 }, { width: 237, height: 56 }, 200, vh)).toBe(3);
    expect(readingScale(null, { width: 100, height: 30 }, 1000, vh)).toBe(3);
  });
  it("keeps a tall crop within about half the screen", () => {
    // One letter, 211 x 616 pixels: fitting a 340-pixel width would make it 990 pixels tall.
    const s = readingScale({ x: 22, y: 236, width: 168, height: 244 }, { width: 211, height: 616 }, 340, vh);
    expect(s * 616).toBeCloseTo(360);
  });
});
