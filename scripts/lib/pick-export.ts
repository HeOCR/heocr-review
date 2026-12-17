import {lit} from "./sql";

/**
 * One slice's deciding answers (fix: a confirm-mark "wrong" answer's fixed line, else null): the owner's, or a volunteer's who has not been dropped. One answer decides a line;
 * the owner may later answer a line a dropped rater had answered. Reviewer ids are never selected.
 */
export const exportSql=(round:string,slice:number)=>`SELECT a.item_id,i.line_id,i.crop_sha256,a.choice,a.note,a.fix,a.answered_at,
    CASE WHEN a.owner=1 THEN 'owner' ELSE 'public' END AS source,a.consent_version,a.licence
  FROM pick_valid_answers a JOIN pick_items i ON i.id=a.item_id
  WHERE i.round=${lit(round)} AND i.slice=${slice}
  ORDER BY i.ord,a.owner DESC,a.answered_at`;
