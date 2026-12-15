-- Publication is the default intent. Neither a flag nor an existing private asset grants access.
-- The public API also requires an exact admission pin and verified public bytes.
DROP TRIGGER admit_rating_round;
DROP TRIGGER admit_rating_round_after_import;
ALTER TABLE hw_rating_sessions RENAME COLUMN public TO old_public;
ALTER TABLE hw_rating_sessions ADD COLUMN public INTEGER NOT NULL DEFAULT 1 CHECK(public IN (0,1));
UPDATE hw_rating_sessions SET public=old_public;
ALTER TABLE hw_rating_sessions DROP COLUMN old_public;
ALTER TABLE hw_rating_sessions ADD COLUMN public_credit TEXT;
ALTER TABLE hw_rating_sessions ADD COLUMN review_split TEXT NOT NULL DEFAULT 'train' CHECK(review_split IN ('train','dev'));
UPDATE hw_rating_sessions SET review_split='dev' WHERE id IN
  (SELECT session_id FROM hw_rating_items WHERE json_extract(meta_json,'$.split')='dev');
CREATE TABLE review_owner_accounts (reviewer_id TEXT PRIMARY KEY);
CREATE TRIGGER admit_rating_round BEFORE UPDATE OF public,public_admission_sha256 ON hw_rating_sessions
WHEN NEW.public=1 AND NEW.public_admission_sha256 IS NOT NULL AND (NEW.mode='paint' OR
  NOT EXISTS (SELECT 1 FROM hw_rating_items WHERE session_id=NEW.id) OR
  (SELECT COUNT(*) FROM hw_rating_trials WHERE session_id=NEW.id) <> NEW.trials OR
  EXISTS (SELECT 1 FROM hw_rating_items WHERE session_id=NEW.id AND r2_key <> (
    'public-contribution/rating/' || NEW.id || '/' || sha256 || CASE content_type
      WHEN 'image/png' THEN '.png' WHEN 'image/jpeg' THEN '.jpg' ELSE '.webp' END)))
BEGIN SELECT RAISE(ABORT,'public rating requires the complete admitted public namespace'); END;

CREATE TRIGGER admit_rating_round_after_import BEFORE INSERT ON hw_rating_sessions WHEN NEW.public_admission_sha256 IS NOT NULL
BEGIN SELECT RAISE(ABORT,'import all admitted items before opening the round'); END;


CREATE TABLE public_task_rounds (
  id TEXT PRIMARY KEY,
  manifest_sha256 TEXT NOT NULL UNIQUE CHECK(length(manifest_sha256)=64),
  bundle_sha256 TEXT NOT NULL CHECK(length(bundle_sha256)=64),
  admission_sha256 TEXT CHECK(length(admission_sha256)=64),
  total INTEGER NOT NULL CHECK(total>0),
  split TEXT NOT NULL DEFAULT 'train' CHECK(split IN ('train','dev')),
  rating_manifest_sha256 TEXT CHECK(length(rating_manifest_sha256)=64),
  public INTEGER NOT NULL DEFAULT 1 CHECK(public IN (0,1))
);
CREATE TABLE public_task_items (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL REFERENCES public_task_rounds(id),
  kind TEXT NOT NULL CHECK(kind IN ('handwriting','glyph','pair','correct','niqqud','transcribe','verify')),
  media TEXT NOT NULL,
  prompt TEXT,
  variant TEXT,
  attribution TEXT,
  positions TEXT,
  gold TEXT CHECK(gold IS NULL OR (kind='verify' AND gold IN ('yes','no')))
);
CREATE INDEX public_task_by_kind ON public_task_items(kind,round_id);
CREATE TABLE public_task_votes (
  item TEXT NOT NULL REFERENCES public_task_items(id),
  rater_id TEXT NOT NULL,
  answer TEXT, -- NULL skips this item for this person only
  answered_at INTEGER NOT NULL,
  PRIMARY KEY(item,rater_id)
);
CREATE INDEX public_task_by_rater ON public_task_votes(rater_id,answered_at);
CREATE TRIGGER public_tasks_complete BEFORE UPDATE OF public,admission_sha256 ON public_task_rounds
WHEN NEW.public=1 AND NEW.admission_sha256 IS NOT NULL AND ((SELECT COUNT(*) FROM public_task_items WHERE round_id=NEW.id)<>NEW.total
  OR (NEW.rating_manifest_sha256 IS NULL AND NOT EXISTS(SELECT 1 FROM public_task_items WHERE round_id=NEW.id AND gold IS NOT NULL))
  OR (NEW.rating_manifest_sha256 IS NOT NULL AND (
    NOT EXISTS(SELECT 1 FROM hw_rating_sessions s WHERE s.id=NEW.id AND s.manifest_sha256=NEW.rating_manifest_sha256
      AND s.review_split=NEW.split AND s.mode='rating')
    OR EXISTS(SELECT 1 FROM public_task_items i WHERE i.round_id=NEW.id AND (
      i.positions IS NULL OR json_array_length(i.positions)=0 OR EXISTS(
        SELECT 1 FROM json_each(i.positions) p WHERE NOT EXISTS(
          SELECT 1 FROM hw_rating_trials t JOIN hw_rating_items a ON a.session_id=t.session_id AND a.item_id=t.item_a
          LEFT JOIN hw_rating_items b ON b.session_id=t.session_id AND b.item_id=t.item_b
          WHERE t.session_id=NEW.id AND t.position=p.value
          AND a.sha256=json_extract(i.media,'$[0].sha256') AND b.sha256 IS json_extract(i.media,'$[1].sha256')
          AND i.kind=CASE WHEN t.kind='pair' THEN 'pair' WHEN t.unit='glyph' THEN 'glyph' ELSE 'handwriting' END
        )
      )
    ))
  )))
BEGIN SELECT RAISE(ABORT,'incomplete public round or missing controls'); END;
CREATE TRIGGER public_tasks_staged BEFORE INSERT ON public_task_rounds WHEN NEW.admission_sha256 IS NOT NULL
BEGIN SELECT RAISE(ABORT,'stage the round before admission'); END;
CREATE TRIGGER public_tasks_sealed BEFORE UPDATE OF manifest_sha256,bundle_sha256,admission_sha256,total,id,split,rating_manifest_sha256 ON public_task_rounds
WHEN OLD.admission_sha256 IS NOT NULL
BEGIN SELECT RAISE(ABORT,'admitted public round is immutable'); END;
CREATE TRIGGER public_tasks_add BEFORE INSERT ON public_task_items
WHEN (SELECT admission_sha256 FROM public_task_rounds WHERE id=NEW.round_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT,'admitted public round is immutable'); END;
CREATE TRIGGER public_tasks_change BEFORE UPDATE ON public_task_items
BEGIN SELECT RAISE(ABORT,'public items are immutable'); END;
CREATE TRIGGER public_tasks_remove BEFORE DELETE ON public_task_items
WHEN (SELECT admission_sha256 FROM public_task_rounds WHERE id=OLD.round_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT,'admitted public round is immutable'); END;

-- Recompute after a rater is dropped. A third distinct vote without a match is held for review.
CREATE VIEW public_task_results AS
  SELECT v.item,COUNT(*) AS votes,CASE WHEN MIN(answer)=MAX(answer) AND COUNT(*)>=2 THEN MIN(answer)
    WHEN COUNT(*)=3 THEN (SELECT w.answer FROM public_task_votes w
      WHERE w.item=v.item AND w.answer IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=w.rater_id)
      GROUP BY w.answer HAVING COUNT(*)>=2 LIMIT 1) END AS consensus
  FROM public_task_votes v WHERE v.answer IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=v.rater_id) GROUP BY v.item;
CREATE VIEW public_task_due AS
  SELECT i.*,r.bundle_sha256,r.rating_manifest_sha256,coalesce(x.votes,0) AS votes
  FROM public_task_items i JOIN public_task_rounds r ON r.id=i.round_id
  LEFT JOIN public_task_results x ON i.id=x.item
  WHERE r.public=1 AND r.admission_sha256 IS NOT NULL
  AND (r.rating_manifest_sha256 IS NULL OR EXISTS(SELECT 1 FROM hw_rating_sessions s WHERE s.id=r.id
    AND s.public=1 AND s.status='open' AND s.manifest_sha256=r.rating_manifest_sha256))
  AND (i.gold IS NOT NULL OR (x.consensus IS NULL AND coalesce(x.votes,0)<3));

-- Operator-only D1 readback. Keep dropped answers for analysis, never return keys to the browser.
CREATE VIEW public_task_export AS
  SELECT i.round_id,i.kind,v.item,v.rater_id,v.answer,i.positions,r.split,
    EXISTS(SELECT 1 FROM review_owner_accounts o WHERE o.reviewer_id=v.rater_id) AS owner_answer,
    CASE r.split WHEN 'dev' THEN 'labels_only' ELSE 'train' END AS allowed_use,
    EXISTS(SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=v.rater_id) AS dropped,
    i.gold IS NOT NULL AS control,
    CASE WHEN i.gold IS NOT NULL AND v.answer IS NOT NULL THEN v.answer=i.gold END AS control_match,
    CASE WHEN i.gold IS NULL THEN x.consensus END AS consensus
  FROM public_task_votes v JOIN public_task_items i ON i.id=v.item
  JOIN public_task_rounds r ON r.id=i.round_id
  LEFT JOIN public_task_results x ON v.item=x.item;
