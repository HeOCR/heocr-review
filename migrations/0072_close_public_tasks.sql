-- Close one kind of a public round (docs/runbooks/public-tasks.md): its owner has the answers they need. The round's other
-- kinds and its known-answer checks stay open; votes and exports are untouched. Deleting the row opens it again.
CREATE TABLE closed_public_tasks (
  round_id TEXT NOT NULL REFERENCES public_task_rounds(id),
  kind TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 200),
  closed_at TEXT NOT NULL,
  PRIMARY KEY(round_id,kind)
);
DROP VIEW public_task_due;
DROP VIEW admitted_task_due;
CREATE VIEW admitted_task_due AS
  SELECT i.*,r.bundle_sha256,r.rating_manifest_sha256,coalesce(x.votes,0) AS votes
  FROM public_stream_items i JOIN public_task_rounds r ON r.id=i.round_id
  LEFT JOIN public_task_results x ON i.id=x.item
  WHERE r.public=1 AND r.split='train' AND r.admission_sha256 IS NOT NULL
  AND (r.rating_manifest_sha256 IS NULL OR EXISTS(SELECT 1 FROM hw_rating_sessions s WHERE s.id=r.id
    AND s.public=1 AND s.review_split='train' AND s.status='open' AND s.manifest_sha256=r.rating_manifest_sha256))
  AND (i.gold IS NOT NULL OR (x.consensus IS NULL AND coalesce(x.votes,0)<3
    AND NOT EXISTS (SELECT 1 FROM closed_public_tasks c WHERE c.round_id=i.round_id AND c.kind=i.kind)));
CREATE VIEW public_task_due AS
  SELECT i.* FROM admitted_task_due i WHERE (i.synthetic=0 AND i.rating_manifest_sha256 IS NULL) OR i.gold IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM retired_synthetic x WHERE x.round_id=i.round_id AND x.kind=i.kind);
