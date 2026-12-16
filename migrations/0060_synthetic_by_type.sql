-- 0058 closed both letter and line sessions when a single new pair launched.
-- Keep the original admission for media integrity and owner review. Restore only
-- the two known auto-closed predecessors, without changing their export eligibility.
DROP TRIGGER rotate_synthetic_ratings;
-- First publication order is sticky. Toggling a flag or withdrawing a round
-- must never promote an older one. Linked ratings enter via the native path
-- only. A multi-task bundle gets independent slots for each synthetic kind.
CREATE TABLE synthetic_publications (
  seq INTEGER PRIMARY KEY,
  round_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  UNIQUE(round_id,kind)
);
CREATE INDEX synthetic_by_kind ON synthetic_publications(kind,seq);
CREATE VIEW retired_synthetic AS
  SELECT p.round_id,p.kind FROM synthetic_publications p
  WHERE p.archived=1 OR EXISTS (SELECT 1 FROM synthetic_publications newer
    WHERE newer.kind=p.kind AND newer.seq>p.seq LIMIT 1 OFFSET 1);

CREATE VIEW synthetic_rating_kinds AS
  SELECT DISTINCT s.id AS round_id, CASE
    WHEN t.blind_letter=1 THEN 'letter' WHEN t.kind='pair' THEN 'pair'
    WHEN t.unit='glyph' THEN 'glyph' ELSE 'handwriting' END AS kind
  FROM open_synthetic_ratings s JOIN hw_rating_trials t ON t.session_id=s.id;

CREATE VIEW synthetic_bundle_kinds AS
  SELECT DISTINCT r.id AS round_id,i.kind FROM public_task_rounds r
  JOIN public_task_items i ON r.id=i.round_id
  WHERE r.rating_manifest_sha256 IS NULL AND r.public=1 AND r.split='train'
    AND r.admission_sha256 IS NOT NULL AND i.synthetic=1 AND i.gold IS NULL;

INSERT INTO synthetic_publications(round_id,kind,archived)
SELECT id, CASE WHEN id='hw-public-letters-01' THEN 'letter' ELSE 'handwriting' END,1 FROM hw_rating_sessions
WHERE public=1 AND status='closed' AND mode='rating' AND review_split='train'
  AND (id,public_admission_sha256) IN (
    ('hw-public-letters-01','6758a41d79713a71cad3f03fef0cd69b05c0ffbf0a6d07ff320763b6e4516692'),
    ('hw-public-gen3-01','c6d31a74f7287e3edacdee36a449ba70b80a74cc0dc2c2f0f3f9bf780e8d7583'))
  AND EXISTS (SELECT 1 FROM public_task_rounds r WHERE r.id=hw_rating_sessions.id
    AND r.rating_manifest_sha256=hw_rating_sessions.manifest_sha256
    AND r.admission_sha256=hw_rating_sessions.public_admission_sha256);

INSERT INTO synthetic_publications(round_id,kind)
  SELECT k.round_id,k.kind FROM synthetic_rating_kinds k
  JOIN hw_rating_sessions s ON s.id=k.round_id ORDER BY s.imported_at,s.id;
INSERT INTO synthetic_publications(round_id,kind)
  SELECT k.round_id,k.kind FROM synthetic_bundle_kinds k
  JOIN public_task_rounds r ON r.id=k.round_id ORDER BY r.rowid;

CREATE TRIGGER rotate_synthetic_ratings AFTER UPDATE OF status,public,public_admission_sha256 ON hw_rating_sessions
WHEN NEW.status='open' AND NEW.mode='rating' AND NEW.public=1 AND NEW.public_admission_sha256 IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO synthetic_publications(round_id,kind)
    SELECT round_id,kind FROM synthetic_rating_kinds WHERE round_id=NEW.id;
END;
CREATE TRIGGER rotate_synthetic_bundles AFTER UPDATE OF public,admission_sha256 ON public_task_rounds
WHEN NEW.public=1 AND NEW.admission_sha256 IS NOT NULL AND NEW.rating_manifest_sha256 IS NULL
BEGIN
  INSERT OR IGNORE INTO synthetic_publications(round_id,kind)
    SELECT round_id,kind FROM synthetic_bundle_kinds WHERE round_id=NEW.id;
END;

-- One eligibility check for discovery, draws and atomic vote writes. The
-- owner can still use retired standalone items subject to every 0056 gate.
DROP VIEW public_task_due;
CREATE VIEW admitted_task_due AS
  SELECT i.*,r.bundle_sha256,r.rating_manifest_sha256,coalesce(x.votes,0) AS votes
  FROM public_stream_items i JOIN public_task_rounds r ON r.id=i.round_id
  LEFT JOIN public_task_results x ON i.id=x.item
  WHERE r.public=1 AND r.split='train' AND r.admission_sha256 IS NOT NULL
  AND (r.rating_manifest_sha256 IS NULL OR EXISTS(SELECT 1 FROM hw_rating_sessions s WHERE s.id=r.id
    AND s.public=1 AND s.review_split='train' AND s.status='open' AND s.manifest_sha256=r.rating_manifest_sha256))
  AND (i.gold IS NOT NULL OR (x.consensus IS NULL AND coalesce(x.votes,0)<3));
CREATE VIEW public_task_due AS
  SELECT i.* FROM admitted_task_due i WHERE (i.synthetic=0 AND i.rating_manifest_sha256 IS NULL) OR i.gold IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM retired_synthetic x WHERE x.round_id=i.round_id AND x.kind=i.kind);

-- Reopen only for the owner after the public filter is installed.
UPDATE hw_rating_sessions SET status='open' WHERE id IN
  (SELECT round_id FROM synthetic_publications WHERE archived=1);
