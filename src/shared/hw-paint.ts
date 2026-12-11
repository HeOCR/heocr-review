/** Geometry is in source pixels, independent of the viewport and device pixel ratio. */
export type PaintPoint = [x: number, y: number];
export type PaintTool = "extra" | "missing" | "erase";
export type PaintOutcome = "painted" | "clean" | "skip";
export interface PaintStroke { tool: PaintTool; size: number; points: PaintPoint[] }

export const PAINT_MAX_BRUSH = 32;
export const PAINT_MAX_STROKES = 300;
export const PAINT_MAX_POINTS = 6000;
export const PAINT_MAX_WORK = 10_000_000;
export const PAINT_MAX_PIXELS = 1_048_576;
export const PAINT_MAX_DIMENSION = 8192;
export const PAINT_MAX_BODY = 112 * 1024;

function integer(value: unknown, lo: number, hi: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= lo && value <= hi;
}

export function paintDimensions(width: unknown, height: unknown): boolean {
  return integer(width, 1, PAINT_MAX_DIMENSION) && integer(height, 1, PAINT_MAX_DIMENSION) && width * height <= PAINT_MAX_PIXELS;
}

export function paintPointWork(size: number, point: PaintPoint, prev?: PaintPoint): number {
  const distance = prev ? Math.max(Math.abs(point[0] - prev[0]), Math.abs(point[1] - prev[1])) : 1;
  return Math.max(1, distance) * size * size;
}

export function readPaintStrokes(input: unknown, width: number, height: number): PaintStroke[] | null {
  if (!Array.isArray(input) || input.length > PAINT_MAX_STROKES) return null;
  let count = 0, work = 0;
  const strokes: PaintStroke[] = [];
  for (const entry of input as unknown[]) {
    if (!entry || typeof entry !== "object") return null;
    const { tool, size, points } = entry as Record<string, unknown>;
    if ((tool !== "extra" && tool !== "missing" && tool !== "erase") || !integer(size, 1, PAINT_MAX_BRUSH) ||
        !Array.isArray(points) || !points.length || count + points.length > PAINT_MAX_POINTS) return null;
    const coordinates: PaintPoint[] = [];
    for (const pair of points as unknown[]) {
      if (!Array.isArray(pair) || pair.length !== 2 || !integer(pair[0], 0, width - 1) || !integer(pair[1], 0, height - 1)) return null;
      const point: PaintPoint = [pair[0], pair[1]];
      work += paintPointWork(size, point, coordinates.at(-1));
      if (work > PAINT_MAX_WORK) return null;
      coordinates.push(point);
    }
    count += coordinates.length;
    strokes.push({ tool, size, points: coordinates });
  }
  return strokes;
}

/** Paint order is significant. The latest stroke wins and erasing returns a pixel to zero. */
export function paintStroke(mask: Uint8Array, width: number, height: number, stroke: PaintStroke): void {
  const { size, tool, points } = stroke;
  const color = tool === "extra" ? 1 : tool === "missing" ? 2 : 0;
  const offset = size % 2 === 0 ? 0.5 : 0;
  const radius = size / 2;
  const draw = (x: number, y: number) => {
    const cx = x - offset, cy = y - offset;
    for (let row = Math.max(0, Math.ceil(cy - radius)); row <= Math.min(height - 1, Math.floor(cy + radius)); row++) {
      const half = Math.sqrt(radius ** 2 - (row - cy) ** 2);
      const start = Math.max(0, Math.ceil(cx - half));
      const end = Math.min(width - 1, Math.floor(cx + half));
      if (start <= end) mask.fill(color, row * width + start, row * width + end + 1);
    }
  };
  const first = points[0];
  if (!first) return;
  draw(...first);
  for (let i = 1; i < points.length; i++) {
    let [x, y] = points[i - 1]!;
    const [endX, endY] = points[i]!;
    const dx = Math.abs(endX - x), dy = -Math.abs(endY - y);
    const sx = x < endX ? 1 : -1, sy = y < endY ? 1 : -1;
    let error = dx + dy;
    while (x !== endX || y !== endY) {
      const twice = 2 * error;
      if (twice >= dy) { error += dy; x += sx; }
      if (twice <= dx) { error += dx; y += sy; }
      draw(x, y);
    }
  }
}

export function paintMask(width: number, height: number, strokes: readonly PaintStroke[]): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (const stroke of strokes) paintStroke(mask, width, height, stroke);
  return mask;
}
