-- Existing protected controls, OCR reviews, paint and staged imports are separate.
-- Closing a session stops both native assignments and linked public_task_due draws.
CREATE VIEW open_synthetic_ratings AS
SELECT s.id, s.imported_at FROM hw_rating_sessions s
WHERE s.mode='rating' AND s.review_split='train' AND s.public=1
  AND s.public_admission_sha256 IS NOT NULL AND s.status='open'
  AND EXISTS (SELECT 1 FROM hw_rating_items i WHERE i.session_id=s.id)
  AND NOT EXISTS (SELECT 1 FROM hw_rating_items i WHERE i.session_id=s.id
                  AND json_extract(i.meta_json,'$.synthetic') IS NOT 1);

UPDATE hw_rating_sessions SET status='closed' WHERE id IN
  (SELECT id FROM open_synthetic_ratings ORDER BY imported_at DESC,id DESC LIMIT -1 OFFSET 2);

-- Public admission can only be set by UPDATE after all items and trials exist.
CREATE TRIGGER rotate_synthetic_ratings AFTER UPDATE OF status,public,public_admission_sha256 ON hw_rating_sessions
WHEN NEW.status='open' AND NEW.mode='rating' AND NEW.public=1 AND NEW.public_admission_sha256 IS NOT NULL
BEGIN
  UPDATE hw_rating_sessions SET status='closed' WHERE id IN
    (SELECT id FROM open_synthetic_ratings ORDER BY imported_at DESC,id DESC LIMIT -1 OFFSET 2);
END;
