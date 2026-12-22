import { ADULT_PACK_SHEETS, type AdultPackSheet } from "../shared/adult";
import { codeFor, LINES_PER_SHEET, linesKey } from "../shared/public-handwriting";
import { hash } from "./contributor/config";
import type { Env } from "./env";

/** A place whose writer has sent nothing by then goes to the next person. The writer stays DEV. */
export const PACK_HOLD_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Give this adult the lowest free place, if there is one. A place is held by a writer who has sent a photo from the page,
 * or who got it less than 14 days ago. Anyone with an enrolment already has a split, so they never get a place.
 * One statement, so two people arriving together cannot take the same place.
 */
export async function assignPack(env: Env, writer: { writerId: string; actor: string }, now: number): Promise<void> {
  if (!env.CONTRIBUTOR_DEV_MEDIA || !env.PUBLIC_HW_STAGING) return;
  await env.DB.prepare(`INSERT INTO adult_pack_writers(writer_id,place,assigned_at)
    SELECT ?1,free.place,?3 FROM (
      SELECT MIN(s.place) AS place FROM adult_pack_sheets s WHERE s.sheet=?5 AND NOT EXISTS (
        SELECT 1 FROM adult_pack_writers w WHERE w.place=s.place
          AND NOT EXISTS (SELECT 1 FROM contributor_enrolments e WHERE e.writer_id=w.writer_id AND e.withdrawn_at IS NOT NULL)
          AND (w.assigned_at>?4 OR EXISTS (SELECT 1 FROM adult_uploads u WHERE u.writer_id=w.writer_id)))
    ) AS free
    WHERE free.place IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contributor_enrolments WHERE writer_account=?2)
    ON CONFLICT(writer_id) DO NOTHING`)
    .bind(writer.writerId, writer.actor, now, now - PACK_HOLD_MS, ADULT_PACK_SHEETS).run();
}

/** The registered codes of this writer's sheets, in order; empty for everyone without a pack. */
export async function packCodes(db: D1Database, writerId: string) {
  return (await db.prepare(`SELECT s.sheet, c.n, c.lines_sha FROM adult_pack_writers w
    JOIN adult_pack_sheets s USING(place) JOIN public_hw_codes c ON c.n=s.n WHERE w.writer_id=? ORDER BY s.sheet`)
    .bind(writerId).all<{ sheet: number; n: number; lines_sha: string }>()).results;
}
export const packLineIds = (n: number) =>
  Array.from({ length: LINES_PER_SHEET }, (_, i) => `${codeFor(n)}-${String(i + 1).padStart(2, "0")}`);

/** The sheets to copy, each checked against its registered checksum. Null (the usual page) without a pack or if one is damaged. */
export async function packFor(env: Env, writerId: string): Promise<AdultPackSheet[] | null> {
  const codes = await packCodes(env.DB, writerId);
  if (codes.length !== ADULT_PACK_SHEETS) return null;
  const sent = new Set((await env.DB.prepare("SELECT DISTINCT sheet FROM adult_uploads WHERE writer_id=? AND kind='pack'")
    .bind(writerId).all<{ sheet: number }>()).results.map(r => r.sheet));
  const sheets = await Promise.all(codes.map(async ({ sheet, n, lines_sha }) => {
    const body = await (await env.PUBLIC_HW_STAGING?.get(linesKey(codeFor(n))))?.text();
    if (body === undefined || await hash(body) !== lines_sha) return null;
    const lines = JSON.parse(body) as string[];
    return lines.length === LINES_PER_SHEET ? { lines, sent: sent.has(sheet) } : null;
  }));
  if (sheets.every(s => s !== null)) return sheets;
  console.error("adult pack: a sheet's lines are missing or differ from their checksum");
  return null;
}
