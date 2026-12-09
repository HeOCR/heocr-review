/**
 * The handwriting rating contract: `hw_rating_manifest.v1` in (from the handwriting session), `hw_ratings_export.v1`
 * out. Item metadata is kept server-side and returned only in the admin export.
 */
import { HW_BATCH_SIZE, type HwKind, type HwUnit } from "../../shared/hw_rating";

export const HW_MANIFEST_SCHEMA = "hw_rating_manifest.v1";
export const HW_EXPORT_SCHEMA = "hw_ratings_export.v1";
export const HW_MAX_ITEMS = 5000;
export const HW_MAX_TRIALS = 5000;
export const HW_MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const HW_CONTENT_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" } as const;

const TOKEN = /^[A-Za-z0-9._-]{1,100}$/;
const SHA = /^[0-9a-f]{64}$/;

export interface HwManifestItem {
  item_id: string;
  unit: HwUnit;
  path: string;
  sha256: string;
  meta?: Record<string, unknown>;
}

export interface HwManifestTrial {
  trial_id: string;
  kind: HwKind;
  item_a: string;
  item_b?: string;
  prompt?: string;
}

export interface HwManifest {
  schema: typeof HW_MANIFEST_SCHEMA;
  session_id: string;
  title: string;
  items: HwManifestItem[];
  trials: HwManifestTrial[];
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isUnit = (x: unknown): x is HwUnit => x === "glyph" || x === "line";

export function contentTypeOf(path: string): string | null {
  const ext = /\.[a-z]+$/i.exec(path)?.[0]?.toLowerCase() as keyof typeof HW_CONTENT_TYPES | undefined;
  return ext && Object.hasOwn(HW_CONTENT_TYPES, ext) ? HW_CONTENT_TYPES[ext] : null;
}

/** Every problem with a manifest; an empty list means it can be imported. */
export function manifestProblems(raw: unknown): string[] {
  if (!isObject(raw)) return ["the manifest is not a JSON object"];
  const problems: string[] = [];
  if (raw.schema !== HW_MANIFEST_SCHEMA) problems.push(`schema must be ${HW_MANIFEST_SCHEMA}`);
  if (typeof raw.session_id !== "string" || !TOKEN.test(raw.session_id)) problems.push("session_id must be 1-100 of A-Z a-z 0-9 . _ -");
  if (typeof raw.title !== "string" || !raw.title.trim() || raw.title.length > 160) problems.push("title must be 1-160 characters");
  if (!Array.isArray(raw.items) || !raw.items.length || raw.items.length > HW_MAX_ITEMS) problems.push(`items must be a list of 1-${HW_MAX_ITEMS}`);
  if (!Array.isArray(raw.trials) || !raw.trials.length || raw.trials.length > HW_MAX_TRIALS) problems.push(`trials must be a list of 1-${HW_MAX_TRIALS}`);
  if (problems.length) return problems;

  const units = new Map<string, HwUnit>();
  const hashes = new Set<string>();
  (raw.items as unknown[]).forEach((item, i) => {
    const at = `items[${i}]`;
    if (!isObject(item)) return problems.push(`${at} is not an object`);
    if (typeof item.item_id !== "string" || !TOKEN.test(item.item_id)) return problems.push(`${at}.item_id is not a token`);
    if (units.has(item.item_id)) problems.push(`${at}.item_id ${item.item_id} is repeated`);
    if (!isUnit(item.unit)) problems.push(`${at}.unit must be glyph or line`);
    if (typeof item.path !== "string" || !/^images\/[A-Za-z0-9._-]{1,120}$/.test(item.path) || !contentTypeOf(item.path)) {
      problems.push(`${at}.path must be images/<name>.png|jpg|jpeg|webp`);
    }
    if (typeof item.sha256 !== "string" || !SHA.test(item.sha256)) problems.push(`${at}.sha256 is not a lowercase SHA-256`);
    else if (hashes.has(item.sha256)) problems.push(`${at} repeats the bytes of another item`);
    else hashes.add(item.sha256);
    if (item.meta !== undefined && !isObject(item.meta)) problems.push(`${at}.meta must be an object`);
    if (item.meta !== undefined && JSON.stringify(item.meta).length > 4000) problems.push(`${at}.meta is over 4,000 characters`);
    units.set(item.item_id, isUnit(item.unit) ? item.unit : "glyph");
  });

  const trialIds = new Set<string>();
  const used = new Set<string>();
  (raw.trials as unknown[]).forEach((trial, i) => {
    const at = `trials[${i}]`;
    if (!isObject(trial)) return problems.push(`${at} is not an object`);
    if (typeof trial.trial_id !== "string" || !TOKEN.test(trial.trial_id)) problems.push(`${at}.trial_id is not a token`);
    else if (trialIds.has(trial.trial_id)) problems.push(`${at}.trial_id ${trial.trial_id} is repeated`);
    else trialIds.add(trial.trial_id);
    if (trial.kind !== "pair" && trial.kind !== "score") return problems.push(`${at}.kind must be pair or score`);
    const a = typeof trial.item_a === "string" ? units.get(trial.item_a) : undefined;
    if (!a) problems.push(`${at}.item_a is not a listed item`);
    else used.add(trial.item_a as string);
    if (trial.kind === "pair") {
      const b = typeof trial.item_b === "string" ? units.get(trial.item_b) : undefined;
      if (!b) problems.push(`${at}.item_b is not a listed item`);
      else if (trial.item_b === trial.item_a) problems.push(`${at} compares an item with itself`);
      else if (a && a !== b) problems.push(`${at} compares a glyph with a line`);
      else used.add(trial.item_b as string);
    } else if (trial.item_b !== undefined) problems.push(`${at}: a score trial has no item_b`);
    if (trial.prompt !== undefined && (typeof trial.prompt !== "string" || trial.prompt.length > 300)) {
      problems.push(`${at}.prompt must be text of at most 300 characters`);
    }
  });
  const unused = [...units.keys()].filter((id) => !used.has(id));
  if (unused.length) problems.push(`${unused.length} item(s) are in no trial, e.g. ${unused[0]}`);
  return problems;
}

export function parseManifest(raw: unknown): HwManifest {
  const problems = manifestProblems(raw);
  if (problems.length) throw new Error(`invalid ${HW_MANIFEST_SCHEMA}:\n- ${problems.slice(0, 20).join("\n- ")}`);
  return raw as HwManifest;
}

/** One answer row joined with its trial, as the export query returns it. */
export interface HwExportRow {
  trial_id: string;
  position: number;
  kind: HwKind;
  unit: HwUnit;
  item_a: string;
  item_b: string | null;
  prompt: string | null;
  rater_id: string;
  value: number | null;
  skipped: number;
  flagged: number;
  flag_reason: string | null;
  swapped: number;
  latency_ms: number | null;
  answered_at: number;
  /** The rater's batch holding this position; null for an admin, who rates the whole round. */
  batch: number | null;
}

export interface HwBatchRow {
  rater_id: string;
  batch: number;
  first_position: number;
  last_position: number;
  assigned_at: number;
  answered: number;
}

export const HW_EXPORT_SQL = `SELECT t.trial_id, t.position, t.kind, t.unit, t.item_a, t.item_b, t.prompt,
    a.rater_id, a.value, a.skipped, a.flagged, a.flag_reason, a.swapped, a.latency_ms, a.answered_at, b.batch
  FROM hw_rating_answers a JOIN hw_rating_trials t ON t.session_id = a.session_id AND t.position = a.position
    LEFT JOIN hw_rating_batches b ON b.session_id = a.session_id AND b.rater_id = a.rater_id
      AND a.position BETWEEN b.first_position AND b.last_position
  WHERE a.session_id = ?1 AND a.answered_at IS NOT NULL
  ORDER BY t.position, a.rater_id`;

/** Every batch handed out in a round, with how many of its trials were answered. */
export const HW_BATCHES_SQL = `SELECT b.rater_id, b.batch, b.first_position, b.last_position, b.assigned_at,
    (SELECT COUNT(*) FROM hw_rating_answers a WHERE a.session_id = b.session_id AND a.rater_id = b.rater_id
      AND a.answered_at IS NOT NULL AND a.position BETWEEN b.first_position AND b.last_position) AS answered
  FROM hw_rating_batches b WHERE b.session_id = ?1
  ORDER BY b.batch, b.assigned_at, b.rater_id`;

export function hwExport(session: { id: string; title: string; manifest_sha256: string; trials: number },
  rows: HwExportRow[], items: { item_id: string; unit: HwUnit; sha256: string; meta_json: string }[], exportedAt: string,
  batches: HwBatchRow[] = []) {
  return {
    schema: HW_EXPORT_SCHEMA,
    session_id: session.id,
    title: session.title,
    manifest_sha256: session.manifest_sha256,
    exported_at: exportedAt,
    trials: session.trials,
    raters: [...new Set(rows.map((r) => r.rater_id))].sort(),
    batch_size: HW_BATCH_SIZE,
    batches: batches.map((b) => ({ rater: b.rater_id, batch: b.batch, first_position: b.first_position, last_position: b.last_position,
      assigned_at: new Date(b.assigned_at).toISOString(), answered: b.answered })),
    items: items.map((i) => ({ item_id: i.item_id, unit: i.unit, sha256: i.sha256, meta: JSON.parse(i.meta_json) as unknown })),
    answers: rows.map((r) => {
      const pair = r.kind === "pair";
      const outcome = !pair || r.value === null ? null : r.value === 2 ? "tie" : r.value === 0 ? "a" : "b";
      return {
        trial_id: r.trial_id,
        position: r.position,
        kind: r.kind,
        unit: r.unit,
        item_a: r.item_a,
        item_b: r.item_b,
        prompt: r.prompt,
        rater: r.rater_id,
        rater_role: r.batch === null ? "admin" : "rater",
        batch: r.batch,
        outcome,
        winner_item_id: outcome === "a" ? r.item_a : outcome === "b" ? r.item_b : null,
        score: !pair ? r.value : null,
        skipped: r.skipped === 1,
        flagged: r.flagged === 1,
        flag_reason: r.flag_reason,
        shown_first: pair ? (r.swapped ? r.item_b : r.item_a) : r.item_a,
        latency_ms: r.latency_ms,
        answered_at: new Date(r.answered_at).toISOString(),
      };
    }),
  };
}
