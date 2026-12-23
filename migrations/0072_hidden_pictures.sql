-- Take single pictures out of the public task queue without closing their round. Items, votes and exports stay as they
-- are. A picture is matched by its SHA-256, so it also stays out of any later round. Filled by scripts/hide-pictures.ts.
CREATE TABLE hidden_pictures (
  sha256 TEXT PRIMARY KEY CHECK(length(sha256)=64),
  hidden_at TEXT NOT NULL
);

-- 0060's view plus the last condition. public_task_due reads this view, so discovery, draws, controls and the atomic
-- vote write all follow it. A pair is hidden when either of its pictures is.
DROP VIEW admitted_task_due;
CREATE VIEW admitted_task_due AS
  SELECT i.*,r.bundle_sha256,r.rating_manifest_sha256,coalesce(x.votes,0) AS votes
  FROM public_stream_items i JOIN public_task_rounds r ON r.id=i.round_id
  LEFT JOIN public_task_results x ON i.id=x.item
  WHERE r.public=1 AND r.split='train' AND r.admission_sha256 IS NOT NULL
  AND (r.rating_manifest_sha256 IS NULL OR EXISTS(SELECT 1 FROM hw_rating_sessions s WHERE s.id=r.id
    AND s.public=1 AND s.review_split='train' AND s.status='open' AND s.manifest_sha256=r.rating_manifest_sha256))
  AND (i.gold IS NOT NULL OR (x.consensus IS NULL AND coalesce(x.votes,0)<3))
  AND NOT EXISTS (SELECT 1 FROM json_each(i.media) m CROSS JOIN hidden_pictures h
    WHERE h.sha256=json_extract(m.value,'$.sha256'));
