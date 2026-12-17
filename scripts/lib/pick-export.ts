import {PICK_QUORUM} from "../../src/shared/pick-one";
import {lit} from "./sql";

/** One slice's answers with their source, the item's public vote count and status. Dropped raters' votes are left out. */
export const exportSql=(round:string,slice:number)=>`SELECT a.item_id,i.line_id,i.crop_sha256,a.choice,a.note,a.answered_at,
    CASE WHEN a.owner=1 THEN 'owner' ELSE 'public' END AS source,
    (SELECT count(*) FROM pick_public_votes v WHERE v.item_id=i.id) AS votes,
    CASE WHEN EXISTS (SELECT 1 FROM pick_answers o WHERE o.item_id=i.id AND o.owner=1) THEN 'owner'
      WHEN (SELECT count(*) FROM pick_public_votes v WHERE v.item_id=i.id)<${PICK_QUORUM} THEN 'open'
      WHEN (SELECT count(DISTINCT v.choice) FROM pick_public_votes v WHERE v.item_id=i.id)=1 THEN 'public'
      ELSE 'disputed' END AS status,
    a.consent_version,a.licence
  FROM pick_answers a JOIN pick_items i ON i.id=a.item_id
  WHERE i.round=${lit(round)} AND i.slice=${slice}
    AND (a.owner=1 OR a.item_id||char(0)||a.reviewer_id IN (SELECT item_id||char(0)||reviewer_id FROM pick_public_votes))
  ORDER BY i.ord,a.owner DESC,a.answered_at,a.choice`;
