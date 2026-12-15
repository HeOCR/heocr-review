-- Withdraw earlier DEV flags without deleting private records or changing answers.
UPDATE public_task_rounds SET public=0 WHERE split<>'train';
UPDATE hw_rating_sessions SET public=0 WHERE review_split<>'train';
CREATE TRIGGER task_split_insert AFTER INSERT ON public_task_rounds
WHEN NEW.public=1 AND NEW.split<>'train' BEGIN
  UPDATE public_task_rounds SET public=0 WHERE id=NEW.id;
END;
CREATE TRIGGER task_split_update BEFORE UPDATE OF public,split,admission_sha256 ON public_task_rounds
WHEN NEW.public=1 AND NEW.split<>'train' BEGIN
  SELECT RAISE(ABORT,'public tasks require TRAIN');
END;
CREATE TRIGGER rating_split_insert AFTER INSERT ON hw_rating_sessions
WHEN NEW.public=1 AND NEW.review_split<>'train' BEGIN
  UPDATE hw_rating_sessions SET public=0 WHERE id=NEW.id;
END;
CREATE TRIGGER rating_split_update BEFORE UPDATE OF public,review_split,public_admission_sha256 ON hw_rating_sessions
WHEN NEW.public=1 AND NEW.review_split<>'train' BEGIN
  SELECT RAISE(ABORT,'public ratings require TRAIN');
END;

-- The same gate drives counts, hidden controls, media draws and atomic vote writes.
DROP VIEW public_task_due;
CREATE VIEW public_task_due AS
  SELECT i.*,r.bundle_sha256,r.rating_manifest_sha256,coalesce(x.votes,0) AS votes
  FROM public_stream_items i JOIN public_task_rounds r ON r.id=i.round_id
  LEFT JOIN public_task_results x ON i.id=x.item
  WHERE r.public=1 AND r.split='train' AND r.admission_sha256 IS NOT NULL
  AND (r.rating_manifest_sha256 IS NULL OR EXISTS(SELECT 1 FROM hw_rating_sessions s WHERE s.id=r.id
    AND s.public=1 AND s.review_split='train' AND s.status='open' AND s.manifest_sha256=r.rating_manifest_sha256))
  AND (i.gold IS NOT NULL OR (x.consensus IS NULL AND coalesce(x.votes,0)<3));
