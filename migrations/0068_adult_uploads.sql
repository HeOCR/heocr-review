-- Photos of adult handwriting (copy sheets, an on-screen prompt, or a free page), one row per stored photo.
-- writer_id is the hashed login id ("cw-..."), never shown; the count of distinct writers feeds the public counter.
CREATE TABLE adult_uploads (
  id TEXT PRIMARY KEY,
  writer_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('sheet','prompt','free')),
  sheet INTEGER,
  prompt_ids TEXT NOT NULL,
  free INTEGER NOT NULL CHECK(free IN (0,1)),
  sha256 TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  UNIQUE(writer_id, sha256)
);
CREATE INDEX adult_uploads_writer ON adult_uploads(writer_id);
