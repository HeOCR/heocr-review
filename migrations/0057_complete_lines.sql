-- Only TRAIN intake. Neither pixels nor extracted text are static assets.
CREATE TABLE line_pages (
  id TEXT PRIMARY KEY CHECK(length(id)=64),
  split TEXT NOT NULL CHECK(split='train'),
  stream TEXT NOT NULL CHECK(stream IN ('public','owner')),
  handwriting INTEGER NOT NULL CHECK(handwriting IN (0,1)),
  rights TEXT NOT NULL CHECK(rights IN ('pd','cc0','own-synthetic','private-train')),
  screened INTEGER NOT NULL CHECK(screened IN (0,1)),
  manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256)=64),
  admission_sha256 TEXT NOT NULL CHECK(length(admission_sha256)=64),
  extraction_sha256 TEXT NOT NULL CHECK(length(extraction_sha256)=64),
  width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 12000),
  height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 12000),
  hints TEXT CHECK(hints IS NULL OR (stream='owner' AND json_valid(hints))),
  media_type TEXT NOT NULL DEFAULT 'image/png' CHECK(media_type IN ('image/png','image/jpeg')),
  original_count INTEGER NOT NULL CHECK(original_count BETWEEN 0 AND 500),
  active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
  CHECK(stream='owner' OR (screened=1 AND rights IN ('pd','cc0','own-synthetic')))
);
CREATE INDEX line_queue ON line_pages(stream,active,handwriting DESC,id);
CREATE TABLE line_answers (
  page_id TEXT NOT NULL REFERENCES line_pages(id),
  reviewer_id TEXT NOT NULL REFERENCES reviewers(id),
  revision TEXT NOT NULL CHECK(json_valid(revision)),
  consent_version TEXT NOT NULL,
  licence TEXT NOT NULL CHECK(licence='CC0-1.0'),
  count_confirmed INTEGER NOT NULL DEFAULT 0 CHECK(count_confirmed IN (0,1)),
  owner INTEGER NOT NULL CHECK(owner IN (0,1)),
  answered_at TEXT NOT NULL,
  PRIMARY KEY(page_id,reviewer_id)
);
CREATE VIEW line_due AS SELECT p.* FROM line_pages p
WHERE p.active=1 AND p.split='train'
 AND (p.stream='owner' OR (p.screened=1 AND p.rights IN ('pd','cc0','own-synthetic')))
 AND (SELECT count(*) FROM line_answers a WHERE a.page_id=p.id
      AND NOT EXISTS (SELECT 1 FROM hw_rater_drops d WHERE d.rater_id=a.reviewer_id))
     < CASE p.stream WHEN 'owner' THEN 1 ELSE 3 END;
