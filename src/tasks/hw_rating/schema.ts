/**
 * The handwriting rating contract (heocr-hw's spec, 2026-12-09; docs/runbooks/hw-rating.md): `round.json` in, JSONL
 * out, one row per rater and task. The task's other fields (anchor, question, …) stay server-side and come back only
 * in the export.
 */
import type { HwType } from "../../shared/hw_rating";

export const HW_EXPORT_FILE = "hw_ratings.jsonl";
export const HW_MAX_TASKS = 5000;
export const HW_MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const HW_MAX_CELLS = 200;
export const HW_CONTENT_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" } as const;

const TOKEN = /^[A-Za-z0-9._-]{1,100}$/;
const PATH = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._/-]{1,200}\.(?:png|jpe?g|webp)$/i;
/** Fields the app reads; every other field of a task is kept as metadata for the export. */
const STRUCTURAL = new Set(["id", "type", "a", "b", "image", "text", "cells", "grid", "labels", "cell_order"]);

export interface HwRoundTask {
  id: string;
  type: HwType;
  /** Image paths: a and b for a pair, a alone (from `image`) for a line or a sheet. */
  a: string;
  b: string | null;
  text: string | null;
  sheet: { cells: number; cols: number; rows: number; labels: string[]; order: "rtl" | "ltr" } | null;
  meta: Record<string, unknown>;
}

export interface HwRound {
  round: string;
  title: string;
  manifest_sha256: string | null;
  tasks: HwRoundTask[];
  /** Every image path, once. */
  images: string[];
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isInt = (x: unknown, lo: number, hi: number): x is number => typeof x === "number" && Number.isInteger(x) && x >= lo && x <= hi;

export function contentTypeOf(path: string): string | null {
  const ext = /\.[a-z]+$/i.exec(path)?.[0]?.toLowerCase() as keyof typeof HW_CONTENT_TYPES | undefined;
  return ext && Object.hasOwn(HW_CONTENT_TYPES, ext) ? HW_CONTENT_TYPES[ext] : null;
}

function labelsOf(raw: unknown): string[] | null {
  if (typeof raw === "string") return Array.from(raw);
  if (Array.isArray(raw) && raw.every((x) => typeof x === "string" && x.length > 0 && x.length <= 8)) return raw as string[];
  return null;
}

/** Validate round.json. Throws with every problem found. */
export function parseRound(raw: unknown): HwRound {
  const problems: string[] = [];
  if (!isObject(raw)) throw new Error("invalid round.json: not a JSON object");
  const round = raw.round;
  if (typeof round !== "string" || !TOKEN.test(round)) problems.push("round must be 1-100 of A-Z a-z 0-9 . _ -");
  const title = raw.title === undefined ? round : raw.title;
  if (typeof title !== "string" || !title.trim() || title.length > 160) problems.push("title must be 1-160 characters");
  const manifest = raw.manifest_sha256 ?? null;
  if (manifest !== null && (typeof manifest !== "string" || !/^[0-9A-Za-z:_-]{1,128}$/.test(manifest))) problems.push("manifest_sha256 must be a short hash string");
  if (!Array.isArray(raw.tasks) || !raw.tasks.length || raw.tasks.length > HW_MAX_TASKS) {
    throw new Error(`invalid round.json:\n- ${[...problems, `tasks must be a list of 1-${HW_MAX_TASKS}`].join("\n- ")}`);
  }
  const ids = new Set<string>();
  const images = new Set<string>();
  const tasks: HwRoundTask[] = [];
  raw.tasks.forEach((task: unknown, i: number) => {
    const at = `tasks[${i}]`;
    if (!isObject(task)) return problems.push(`${at} is not an object`);
    const id = task.id;
    if (typeof id !== "string" || !TOKEN.test(id)) problems.push(`${at}.id must be 1-100 of A-Z a-z 0-9 . _ -`);
    else if (ids.has(id)) problems.push(`${at}: id ${id} is repeated`);
    else ids.add(id);
    const name = typeof id === "string" ? id : at;
    const path = (key: string) => {
      const p = task[key];
      if (typeof p !== "string" || !PATH.test(p)) { problems.push(`${name}: ${key} must be a relative .png, .jpg or .webp path`); return null; }
      images.add(p);
      return p;
    };
    const text = task.text ?? null;
    if (text !== null && (typeof text !== "string" || text.length > 500)) problems.push(`${name}: text must be a string of up to 500 characters`);
    const meta = Object.fromEntries(Object.entries(task).filter(([k]) => !STRUCTURAL.has(k)));
    if (JSON.stringify(meta).length > 4000) problems.push(`${name}: the other fields are longer than 4000 characters`);
    const base = { id: name, text: text as string | null, meta };
    if (task.type === "pair") {
      const a = path("a"), b = path("b");
      if (a && a === b) problems.push(`${name}: a pair needs two different images`);
      if (a && b) tasks.push({ ...base, type: "pair", a, b, sheet: null });
    } else if (task.type === "line") {
      const a = path("image");
      if (a) tasks.push({ ...base, type: "line", a, b: null, sheet: null });
    } else if (task.type === "sheet") {
      const a = path("image");
      const cells = task.cells, grid = task.grid, labels = labelsOf(task.labels);
      const order = task.cell_order ?? "rtl";
      if (!isInt(cells, 1, HW_MAX_CELLS)) problems.push(`${name}: cells must be 1-${HW_MAX_CELLS}`);
      else if (!Array.isArray(grid) || grid.length !== 2 || !isInt(grid[0], 1, 50) || !isInt(grid[1], 1, 50) ||
        grid[0] * grid[1] < cells || grid[0] * (grid[1] - 1) >= cells) problems.push(`${name}: grid must be [columns, rows] that fit the cells`);
      else if (!labels || labels.length !== cells) problems.push(`${name}: labels must give one label per cell`);
      else if (order !== "rtl" && order !== "ltr") problems.push(`${name}: cell_order must be rtl or ltr`);
      else if (a) tasks.push({ ...base, type: "sheet", a, b: null, sheet: { cells, cols: grid[0], rows: grid[1], labels, order } });
    } else problems.push(`${name}: type must be pair, line or sheet`);
  });
  if (problems.length) throw new Error(`invalid round.json:\n- ${problems.join("\n- ")}`);
  return { round: round as string, title: (title as string).trim(), manifest_sha256: manifest as string | null, tasks, images: [...images] };
}

/**
 * A rater's order: the round's tasks shuffled, then each hidden repeat placed at least `gap` steps after its
 * original (at the end when there is no room). `rand` returns a float in [0, 1).
 */
export function buildOrder(trials: { position: number; repeatOf: number | null }[], rand: () => number): number[] {
  const shuffle = <T>(list: T[]) => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [list[i], list[j]] = [list[j]!, list[i]!];
    }
    return list;
  };
  const order = shuffle(trials.filter((t) => t.repeatOf === null).map((t) => t.position));
  const gap = Math.max(1, Math.min(10, Math.floor(order.length / 3)));
  for (const repeat of shuffle(trials.filter((t) => t.repeatOf !== null))) {
    const from = order.indexOf(repeat.repeatOf!) + gap + 1;
    const at = from >= order.length ? order.length : from + Math.floor(rand() * (order.length - from + 1));
    order.splice(at, 0, repeat.position);
  }
  return order;
}

export const HW_EXPORT_SQL = `SELECT t.task_id, t.repeat, t.type, t.meta_json, a.rater_id, a.choice, a.readable, a.realism, a.bad_cells,
    a.skipped, a.broken, a.swapped, a.changed, a.latency_ms, a.answered_at
  FROM hw_rating_answers a JOIN hw_rating_trials t ON t.round_id=a.round_id AND t.position=a.position
  WHERE a.round_id=?1 AND a.answered_at IS NOT NULL ORDER BY a.rater_id, a.step`;

export interface HwExportRow {
  task_id: string; repeat: number; type: HwType; meta_json: string; rater_id: string;
  choice: number | null; readable: number | null; realism: number | null; bad_cells: string | null;
  skipped: number; broken: number; swapped: number; changed: number; latency_ms: number | null; answered_at: number;
}

/** The JSONL rows heocr-hw reads: one per rater and task (a hidden repeat is its own row, marked repeat). */
export function hwExportLines(round: { id: string; round_sha256: string; manifest_sha256: string | null }, rows: HwExportRow[]): string[] {
  return rows.map((r) => {
    const meta = JSON.parse(r.meta_json) as Record<string, unknown>;
    const row: Record<string, unknown> = {
      round: round.id, task: r.task_id, type: r.type, rater: r.rater_id,
      ms: r.latency_ms, ts: new Date(r.answered_at).toISOString().replace(/\.\d{3}Z$/, "Z"), changed: r.changed,
    };
    if (r.skipped) row.skipped = true;
    if (r.broken) row.broken = true;
    if (r.type === "pair") {
      row.answer = r.choice === null ? null : ["A", "B", "same"][r.choice];
      row.shown_left = r.swapped ? "b" : "a";
    } else if (r.type === "line") {
      row.correct = r.readable === null ? null : r.readable === 1;
      row.realism = r.realism;
    } else {
      row.realism = r.realism;
      row.bad_cells = r.bad_cells === null ? null : JSON.parse(r.bad_cells);
    }
    if (r.repeat) row.repeat = true;
    if (meta.anchor !== undefined) row.anchor = meta.anchor;
    row.manifest_sha256 = round.manifest_sha256;
    row.round_sha256 = round.round_sha256;
    return JSON.stringify(row);
  });
}
