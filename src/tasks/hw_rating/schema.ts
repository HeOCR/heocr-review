/**
 * The handwriting rating contract: `hw_rating_manifest.v1` in (from the handwriting session), `hw_ratings_export.v1`
 * out. Item metadata is kept server-side and returned only in the admin export.
 */
import { FIX_CHOICE, HW_BATCH_SIZE, OCR_REVIEW_CHOICES, OCR_REVIEW_MODES, type HwKind, type HwUnit, type OcrReviewMode } from "../../shared/hw_rating";
import { isCharacter, type LetterAnswer } from "../../shared/hw-letter";
import { paintDimensions } from "../../shared/hw-paint";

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
  reference?: string;
}

export interface HwManifest {
  schema: typeof HW_MANIFEST_SCHEMA;
  session_id: string;
  title: string;
  mode?: OcrReviewMode | "paint";
  cohort_sha256?: string;
  notes?: boolean;
  /** draft_check only: every item is a line of this split, and a round never mixes DEV and TRAIN. */
  split?: "dev" | "train";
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
export function manifestProblems(raw: unknown, publicRound = false): string[] {
  if (!isObject(raw)) return ["the manifest is not a JSON object"];
  const problems: string[] = [];
  if (raw.schema !== HW_MANIFEST_SCHEMA) problems.push(`schema must be ${HW_MANIFEST_SCHEMA}`);
  if (typeof raw.session_id !== "string" || !TOKEN.test(raw.session_id)) problems.push("session_id must be 1-100 of A-Z a-z 0-9 . _ -");
  if (typeof raw.title !== "string" || !raw.title.trim() || raw.title.length > 160) problems.push("title must be 1-160 characters");
  if (raw.notes !== undefined && typeof raw.notes !== "boolean") problems.push("notes must be a boolean");
  if (!Array.isArray(raw.items) || !raw.items.length || raw.items.length > HW_MAX_ITEMS) problems.push(`items must be a list of 1-${HW_MAX_ITEMS}`);
  if (!Array.isArray(raw.trials) || !raw.trials.length || raw.trials.length > HW_MAX_TRIALS) problems.push(`trials must be a list of 1-${HW_MAX_TRIALS}`);
  if (problems.length) return problems;

  const letters = (raw.trials as unknown[]).some(trial => isObject(trial) && trial.kind === "letter");
  if (letters && (raw.mode !== undefined || raw.notes === true)) {
    problems.push("blind letters require a rating round without notes");
  }
  const mode = raw.mode as HwManifest["mode"];
  if (mode !== undefined && mode !== "paint" && !OCR_REVIEW_MODES.includes(mode)) return ["invalid review mode"];
  if (publicRound && mode === "paint") problems.push("use a screened public subset for a paint round");
  if (publicRound && raw.split !== undefined && raw.split !== "train" && raw.split !== "dev") problems.push("invalid public split");
  if (mode === "draft_check" ? raw.split !== "dev" && raw.split !== "train" : !publicRound && raw.split !== undefined) {
    problems.push(mode === "draft_check" ? "draft_check needs split dev or train" : "split is for draft_check rounds only");
  }
  if (mode === "paint" && (typeof raw.cohort_sha256 !== "string" || !SHA.test(raw.cohort_sha256))) {
    problems.push("paint requires the original input cohort SHA-256");
  } else if (mode !== "paint" && raw.cohort_sha256 !== undefined) problems.push("cohort_sha256 is for paint rounds only");
  const units = new Map<string, HwUnit>();
  const sourceIds = new Set<string>();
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
    if (letters) {
      const meta = isObject(item.meta) ? item.meta : {};
      if (publicRound && meta.synthetic !== true) problems.push(`${at} public blind letters must be synthetic`);
      if (meta.task !== "blind_letter" || item.unit !== "glyph" || !isCharacter(meta.target) || typeof meta.synthetic !== "boolean" ||
          meta.split !== "train" || typeof meta.source_id !== "string" || !meta.source_id.trim()) {
        problems.push(`${at} needs a TRAIN glyph, target, synthetic boolean and source_id`);
      } else if (sourceIds.has(meta.source_id)) problems.push(`${at} repeats a source_id`);
      else sourceIds.add(meta.source_id);
    }
    if (mode !== undefined) {
      const split = publicRound ? raw.split ?? (mode === "error_triage" ? "dev" : "train") :
        mode === "error_triage" ? "dev" : mode === "draft_check" ? String(raw.split) : "train";
      const meta = isObject(item.meta) ? item.meta : {};
      if (item.unit !== "line" || meta.split !== split || typeof meta.source_id !== "string" || !meta.source_id.trim()) {
        problems.push(`${at} needs a ${String(split).toUpperCase()} line and a source_id`);
      } else if (mode !== "paint" && sourceIds.has(meta.source_id)) {
        problems.push(`${at} repeats a source_id`);
      } else sourceIds.add(meta.source_id);
      if (mode === "paint" && (typeof item.path !== "string" || contentTypeOf(item.path) !== "image/png" || meta.synthetic !== true ||
          (meta.generation !== "gen6" && meta.generation !== "gen7") || !paintDimensions(meta.width, meta.height))) {
        problems.push(`${at} needs a native-size synthetic gen6/gen7 PNG`);
      }
    }
    if (publicRound && isObject(item.meta) && item.meta.split !== undefined && item.meta.split !== (raw.split ?? (mode === "error_triage" ? "dev" : "train"))) {
      problems.push(`${at} has a different public split`);
    }
    units.set(item.item_id, isUnit(item.unit) ? item.unit : "glyph");
  });

  const trialIds = new Set<string>();
  const used = new Set<string>();
  const usage = new Map<string, number>();
  (raw.trials as unknown[]).forEach((trial, i) => {
    const at = `trials[${i}]`;
    if (!isObject(trial)) return problems.push(`${at} is not an object`);
    if (typeof trial.trial_id !== "string" || !TOKEN.test(trial.trial_id)) problems.push(`${at}.trial_id is not a token`);
    else if (trialIds.has(trial.trial_id)) problems.push(`${at}.trial_id ${trial.trial_id} is repeated`);
    else trialIds.add(trial.trial_id);
    if (letters) {
      if (trial.kind !== "letter" || trial.prompt !== undefined || trial.reference !== undefined) {
        problems.push(`${at} must be a blind letter without prompt or reference`);
      }
    } else if (trial.kind !== "pair" && trial.kind !== "score") return problems.push(`${at}.kind must be pair, score or letter`);
    const a = typeof trial.item_a === "string" ? units.get(trial.item_a) : undefined;
    if (!a) problems.push(`${at}.item_a is not a listed item`);
    else {
      const id = trial.item_a as string;
      used.add(id);
      usage.set(id, (usage.get(id) ?? 0) + 1);
    }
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
    if (mode === "paint" && (trial.kind !== "score" || trial.prompt !== undefined)) {
      problems.push(`${at} needs a single image without a prompt`);
    }
    if (mode !== undefined && mode !== "paint" && (trial.kind !== "score" || typeof trial.prompt !== "string")) {
      problems.push(`${at} needs a single image and a reading (empty for a missing line)`);
    }
    if (mode === "pointed" && (typeof trial.prompt !== "string" || !trial.prompt.trim())) {
      problems.push(`${at} needs a pointed reading or label`);
    }
    if (mode === "draft_check") {
      // A DEV round shows every reserved line, so its references are all checked: a draft may be empty (a blank line)
      // or agree with HeOCR. A TRAIN round shows only the doubtful lines.
      const every = raw.split === "dev";
      if (typeof trial.reference !== "string" || (!every && !trial.reference.trim()) || trial.reference.length > 300) {
        problems.push(every ? `${at} needs a draft of at most 300 characters` : `${at} needs a draft of 1–300 characters`);
      } else if (trial.prompt !== undefined && (typeof trial.prompt !== "string" || trial.prompt.length > 300 ||
          (!every && trial.prompt.normalize("NFC").trim() === trial.reference.normalize("NFC").trim()))) {
        problems.push(`${at} needs a HeOCR reading that differs from the draft`);
      }
    } else if (mode === "pointed_compare") {
      // Only lines where the two pointings differ: the letters are the same text, the points are not.
      if (typeof trial.reference !== "string" || !trial.reference.trim() || trial.reference.length > 300) {
        problems.push(`${at} needs a Dicta pointing of 1–300 characters`);
      } else if (typeof trial.prompt !== "string" || trial.prompt.length > 300 ||
          trial.prompt.normalize("NFC").trim() === trial.reference.normalize("NFC").trim()) {
        problems.push(`${at} needs our pointing, different from Dicta's`);
      }
    } else if (mode === "error_triage") {
      if (typeof trial.reference !== "string" || !trial.reference.trim() || trial.reference.length > 300) {
        problems.push(`${at} needs a reference of 1–300 characters`);
      } else if (typeof trial.prompt === "string" && trial.reference.normalize("NFC").trim() === trial.prompt.normalize("NFC").trim()) {
        problems.push(`${at} has no difference from the reference`);
      }
    } else if (trial.reference !== undefined) problems.push(`${at} cannot have a reference in this mode`);
  });
  if (publicRound || letters) {
    const stimuli = new Map<string,number[]>();
    (raw.trials as unknown[]).forEach((trial,position) => {
      if (!isObject(trial) || typeof trial.item_a !== "string") return;
      const key = ratingStimulus(trial.item_a,typeof trial.item_b === "string" ? trial.item_b : null,
        typeof trial.prompt === "string" ? trial.prompt : null,typeof trial.reference === "string" ? trial.reference : null);
      const positions = stimuli.get(key) ?? [];
      positions.push(position);
      stimuli.set(key,positions);
    });
    const repeats = [...stimuli.values()].filter(positions => positions.length > 1);
    if (repeats.some(p => p.length > 2) || repeats.length * 20 > trialIds.size) problems.push("at most 5% of trials may repeat the same stimulus once");
    if (repeats.some(([a,b]) => Math.floor(a! / HW_BATCH_SIZE) !== Math.floor(b! / HW_BATCH_SIZE))) {
      problems.push("put each repeat in its original trial's batch");
    }
  } else if (mode !== undefined) {
    const repeats = [...usage.values()].filter((n) => n > 1);
    if (mode === "paint" && repeats.length) problems.push("each paint item appears once");
    else if (repeats.some((n) => n > 2) || repeats.length * 20 > trialIds.size) {
      problems.push("at most 5% of trials may repeat an item, once per item");
    }
  }
  const unused = [...units.keys()].filter((id) => !used.has(id));
  if (unused.length) problems.push(`${unused.length} item(s) are in no trial, e.g. ${unused[0]}`);
  return problems;
}

export function ratingStimulus(a: string, b: string | null, prompt: string | null, reference: string | null) {
  return JSON.stringify([b === null ? [a] : [a,b].sort(),prompt,reference]);
}

export function parseManifest(raw: unknown, publicRound = false): HwManifest {
  const problems = manifestProblems(raw,publicRound);
  if (problems.length) throw new Error(`invalid ${HW_MANIFEST_SCHEMA}:\n- ${problems.slice(0, 20).join("\n- ")}`);
  return raw as HwManifest;
}

/** One answer row joined with its trial, as the export query returns it. */
export interface HwExportRow {
  receipt?: {consent_version:string;owner_dedication:string|null};
  noteReceipt?: {consent_version:string;owner_dedication:string|null};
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
  letter_json?: string | null;
  swapped: number;
  latency_ms: number | null;
  answered_at: number | null;
  note?: string | null;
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

const ratingExportSql = (includeNotes: boolean) => `SELECT t.trial_id, t.position,
    CASE WHEN t.blind_letter=1 THEN 'letter' ELSE t.kind END AS kind, t.unit, t.item_a, t.item_b, t.prompt,
    a.rater_id, a.value, a.skipped, a.flagged, a.flag_reason, a.letter_json, a.swapped, a.latency_ms, a.answered_at, a.note, b.batch
  FROM hw_rating_answers a JOIN hw_rating_trials t ON t.session_id = a.session_id AND t.position = a.position
    LEFT JOIN hw_rating_batches b ON b.session_id = a.session_id AND b.rater_id = a.rater_id
      AND a.position BETWEEN b.first_position AND b.last_position
  WHERE a.session_id = ?1 AND ${includeNotes ? "(a.answered_at IS NOT NULL OR a.note IS NOT NULL)" : "a.answered_at IS NOT NULL"}
  UNION ALL
  SELECT t.trial_id,t.position,CASE WHEN t.blind_letter=1 THEN 'letter' ELSE t.kind END,
    t.unit,t.item_a,t.item_b,t.prompt,v.rater_id,
    CASE WHEN t.blind_letter=1 THEN v.realism ELSE CAST(v.answer AS INTEGER) END,
    v.answer IS NULL,0,NULL,v.letter_json,0,NULL,v.answered_at,NULL,0
  FROM public_task_votes v JOIN public_stream_items i ON i.id=v.item
    JOIN public_task_rounds r ON r.id=i.round_id AND r.manifest_sha256=r.rating_manifest_sha256
    JOIN hw_rating_trials t ON t.session_id=r.id AND t.position=json_extract(i.positions,'$[0]')
  WHERE t.session_id=?1 AND i.kind IN ('letter','handwriting')
  ORDER BY 2,8`;

export const HW_EXPORT_SQL = ratingExportSql(false);
export const HW_EXPORT_WITH_NOTES_SQL = ratingExportSql(true);

export interface OcrExportRow {
  trial_id: string;
  position: number;
  item_a: string;
  prompt: string;
  reference_text: string | null;
  rater_id: string;
  value: number | null;
  reference_wrong?: number;
  fix_text?: string | null;
  skipped: number;
  note?: string | null;
  latency_ms: number | null;
  answered_at: number | null;
}

// Keep exports working while the new answer columns are being rolled out.
export const OCR_EXPORT_SQL = `SELECT t.trial_id, t.item_a, t.prompt, t.reference_text, a.*
  FROM hw_rating_answers a JOIN hw_rating_trials t ON t.session_id=a.session_id AND t.position=a.position
  WHERE a.session_id=?1
  ORDER BY t.position, a.rater_id`;

type ExportSession = { id: string; title: string; manifest_sha256: string; trials: number };
type ExportItem = { item_id: string; unit: HwUnit; sha256: string; meta_json: string };
const exportItems = (items: ExportItem[]) => items.map((i) => ({
  item_id: i.item_id, unit: i.unit, sha256: i.sha256, meta: JSON.parse(i.meta_json) as unknown,
}));

/** Every batch handed out in a round, with how many of its trials were answered. */
export const HW_BATCHES_SQL = `SELECT b.rater_id, b.batch, b.first_position, b.last_position, b.assigned_at,
    (SELECT COUNT(*) FROM hw_rating_answers a WHERE a.session_id = b.session_id AND a.rater_id = b.rater_id
      AND a.answered_at IS NOT NULL AND a.position BETWEEN b.first_position AND b.last_position) AS answered
  FROM hw_rating_batches b WHERE b.session_id = ?1
  ORDER BY b.batch, b.assigned_at, b.rater_id`;

export function hwExport(session: ExportSession, rows: HwExportRow[], items: ExportItem[], exportedAt: string,
  batches: HwBatchRow[] = [], includeNotes = false) {
  const answered = rows.filter((r): r is HwExportRow & { answered_at: number } => r.answered_at !== null);
  return {
    schema: HW_EXPORT_SCHEMA,
    session_id: session.id,
    title: session.title,
    manifest_sha256: session.manifest_sha256,
    exported_at: exportedAt,
    trials: session.trials,
    raters: [...new Set(answered.map((r) => r.rater_id))].sort(),
    batch_size: HW_BATCH_SIZE,
    batches: batches.map((b) => ({ rater: b.rater_id, batch: b.batch, first_position: b.first_position, last_position: b.last_position,
      assigned_at: new Date(b.assigned_at).toISOString(), answered: b.answered })),
    items: exportItems(items),
    ...(includeNotes ? { notes: rows.flatMap((r) => r.note == null ? [] :
      [{ trial_id: r.trial_id, position: r.position, rater: r.rater_id, note: r.note, ...r.noteReceipt }]) } : {}),
    answers: answered.map((r) => {
      const pair = r.kind === "pair";
      const outcome = !pair || r.value === null ? null : r.value === 2 ? "tie" : r.value === 0 ? "a" : "b";
      return {
        ...r.receipt,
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
        ...(r.kind === "letter" ? { letter: r.letter_json ? JSON.parse(r.letter_json) as LetterAnswer : null } : {}),
        skipped: r.skipped === 1,
        flagged: r.flagged === 1,
        flag_reason: r.flag_reason,
        shown_first: pair ? (r.swapped ? r.item_b : r.item_a) : r.item_a,
        latency_ms: r.latency_ms,
        answered_at: new Date(r.answered_at).toISOString(),
        ...(includeNotes ? { note: r.note ?? null } : {}),
      };
    }),
  };
}

/** Only completed, unskipped judgments count. Keep the source join keys in the private export. */
export function ocrReviewExport(mode: OcrReviewMode, session: ExportSession, rows: OcrExportRow[], items: ExportItem[], exportedAt: string) {
  const choices: readonly string[] = OCR_REVIEW_CHOICES[mode];
  const counts: Record<string, number> = Object.fromEntries(choices.map((choice) => [choice, 0]));
  const key = (row: OcrExportRow) => ({
    trial_id: row.trial_id, position: row.position, item_id: row.item_a, reviewer: row.rater_id,
  });
  const judgments = rows.flatMap((row) => {
    if (row.answered_at === null || row.skipped) return [];
    const choice = row.reference_wrong === 1 && (mode === "error_triage" || mode === "draft_check") ? "reference_wrong"
      : row.value === null ? undefined : choices[row.value];
    if (choice === undefined) return [];
    counts[choice] = counts[choice]! + 1;
    return [{ ...key(row), judgment: choice, ...(FIX_CHOICE[mode] !== undefined ? { fix: row.fix_text ?? null } : {}),
      note: row.note ?? null, latency_ms: row.latency_ms,
      answered_at: new Date(row.answered_at).toISOString() }];
  });
  return { schema: "ocr_review_decisions.v1", mode, session_id: session.id, manifest_sha256: session.manifest_sha256,
    exported_at: exportedAt, trials: session.trials, counts, skipped: rows.filter((r) => r.skipped).length,
    items: exportItems(items), judgments, notes: rows.flatMap((r) => r.note ? [{ ...key(r), note: r.note }] : []) };
}

/** A private DEV-only handoff. Do not include the reviewer's pseudonym or other answers. */
export function devReferenceCorrections(session: ExportSession, rows: OcrExportRow[], items: ExportItem[], exportedAt: string) {
  const byId = new Map(exportItems(items).map((i) => [i.item_id, i]));
  const corrections = rows.flatMap((r) => {
    if (r.answered_at === null || r.skipped || r.reference_wrong !== 1) return [];
    const item = byId.get(r.item_a);
    if (!item || !isObject(item.meta) || item.meta.split !== "dev" || typeof item.meta.source_id !== "string" ||
      !item.meta.source_id.trim() || r.reference_text === null) throw new Error("reference correction is missing verified DEV provenance");
    return [{ source_id: item.meta.source_id, crop_sha256: item.sha256, trial_id: r.trial_id, position: r.position,
      reading: r.prompt, reference: r.reference_text, note: r.note ?? null }];
  });
  return { schema: "ocr_dev_reference_corrections.v1", split: "dev", session_id: session.id,
    manifest_sha256: session.manifest_sha256, exported_at: exportedAt, corrections };
}
