import { paintDimensions, readPaintStrokes } from "../../shared/hw-paint";

export const PAINT_EXPORT_SQL = `SELECT i.sha256 AS crop_sha256, a.value, a.note, a.paint_strokes,
    a.paint_mask_key, a.paint_mask_sha256, a.consent_version, a.note_consent_version, o.dedication AS owner_dedication,
    json_extract(i.meta_json, '$.width') AS width, json_extract(i.meta_json, '$.height') AS height
  FROM hw_rating_answers a
  JOIN hw_rating_sessions s ON s.id=a.session_id AND s.mode='paint' AND s.paint_reviewer_id=a.rater_id
  LEFT JOIN owner_cc0_ratings o ON o.session_id=a.session_id AND o.position=a.position AND o.rater_id=a.rater_id
  JOIN hw_rating_trials t ON t.session_id=a.session_id AND t.position=a.position
  JOIN hw_rating_items i ON i.session_id=t.session_id AND i.item_id=t.item_a
  WHERE a.session_id=?1 AND a.answered_at IS NOT NULL AND a.skipped=0 ORDER BY t.position`;

export interface PaintExportRow {
  consent_version?: string;
  note_consent_version?: string;
  owner_dedication?: string|null;
  crop_sha256: string;
  value: number;
  note: string | null;
  paint_strokes: string;
  paint_mask_key: string;
  paint_mask_sha256: string;
  width: number;
  height: number;
}

export function paintExportEntry(row: PaintExportRow, session: string) {
  const sha = /^[a-f0-9]{64}$/;
  const { crop_sha256, paint_mask_sha256, paint_mask_key, width, height, note, value } = row;
  const suffix = paint_mask_key?.slice(`hw-paint/${session}/`.length);
  if (!sha.test(crop_sha256) || !sha.test(paint_mask_sha256) || !paint_mask_key?.startsWith(`hw-paint/${session}/`) ||
      !suffix || !/^[0-9a-f-]{36}\.png$/.test(suffix) || !paintDimensions(width, height) || (value !== 0 && value !== 1)) {
    throw new Error("Invalid saved paint answer");
  }
  const strokes = readPaintStrokes(JSON.parse(row.paint_strokes), width, height);
  if (!strokes || (value === 0) !== (strokes.length === 0)) throw new Error("Invalid saved paint strokes");
  return { crop_sha256, status: value === 0 ? "clean" : "painted", mask: `masks/${crop_sha256}.png`, mask_sha256: paint_mask_sha256,
    width, height, strokes, note, ...(row.consent_version ? {consent_version:row.consent_version,
      note_consent_version:row.note_consent_version,owner_dedication:row.owner_dedication} : {}) } as const;
}
