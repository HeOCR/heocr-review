-- Extend the existing mode CHECK without changing rating and OCR sessions.
CREATE TABLE hw_rating_sessions_new (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256) = 64),
  status TEXT NOT NULL CHECK(status IN ('staged', 'open', 'closed')),
  trials INTEGER NOT NULL CHECK(trials > 0),
  imported_at TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'rating' CHECK(mode IN ('rating', 'pointed', 'error_triage', 'paint')),
  notes_enabled INTEGER NOT NULL DEFAULT 0 CHECK(notes_enabled IN (0, 1)),
  paint_reviewer_id TEXT,
  paint_cohort_sha256 TEXT,
  CHECK ((mode = 'paint' AND paint_reviewer_id IS NOT NULL AND length(paint_reviewer_id) = 11
      AND substr(paint_reviewer_id, 1, 3) = 'rv_' AND substr(paint_reviewer_id, 4) NOT GLOB '*[^0-9a-f]*'
      AND paint_cohort_sha256 IS NOT NULL AND length(paint_cohort_sha256) = 64 AND paint_cohort_sha256 NOT GLOB '*[^0-9a-f]*')
    OR (mode <> 'paint' AND paint_reviewer_id IS NULL AND paint_cohort_sha256 IS NULL))
);
INSERT INTO hw_rating_sessions_new (id, title, manifest_sha256, status, trials, imported_at, mode, notes_enabled)
SELECT id, title, manifest_sha256, status, trials, imported_at, mode, notes_enabled FROM hw_rating_sessions;
DROP TABLE hw_rating_sessions;
ALTER TABLE hw_rating_sessions_new RENAME TO hw_rating_sessions;

ALTER TABLE hw_rating_answers ADD COLUMN paint_strokes TEXT;
ALTER TABLE hw_rating_answers ADD COLUMN paint_mask_key TEXT;
ALTER TABLE hw_rating_answers ADD COLUMN paint_mask_sha256 TEXT CHECK(paint_mask_sha256 IS NULL OR length(paint_mask_sha256) = 64);
