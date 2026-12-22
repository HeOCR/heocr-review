-- The first writers' packs on the adult page: 8 places, each with 3 sheets of 10 lines taken from the unissued DEV codes.
-- A row in adult_pack_writers is permanent: everything that person sends, by any route, is DEV, also after their place has
-- passed to someone else. The lines stay in R2 (public_hw_codes.lines_sha pins them) and are never in this repository.
CREATE TABLE adult_pack_sheets (
  place INTEGER NOT NULL CHECK(place BETWEEN 1 AND 8),
  sheet INTEGER NOT NULL CHECK(sheet BETWEEN 1 AND 3),
  n INTEGER NOT NULL UNIQUE REFERENCES public_hw_codes(n),
  PRIMARY KEY (place, sheet)
);
INSERT INTO adult_pack_sheets(place, sheet, n)
SELECT (i - 1) / 3 + 1, (i - 1) % 3 + 1, n FROM (
  SELECT n, ROW_NUMBER() OVER (ORDER BY n) AS i FROM public_hw_codes
  WHERE split='dev' AND sheets=1 AND issued_at IS NULL AND pulled_at IS NULL AND received_at IS NULL)
WHERE i <= 24;
-- These codes are used here, so the code route never issues them.
UPDATE public_hw_codes SET pulled_at=CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE n IN (SELECT n FROM adult_pack_sheets);

CREATE TABLE adult_pack_writers (
  writer_id TEXT PRIMARY KEY,
  place INTEGER NOT NULL CHECK(place BETWEEN 1 AND 8),
  assigned_at INTEGER NOT NULL
);
CREATE INDEX adult_pack_place ON adult_pack_writers(place);

-- SQLite cannot widen a CHECK in place: the same table with the kind 'pack'.
CREATE TABLE adult_uploads_new (
  id TEXT PRIMARY KEY,
  writer_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('sheet','prompt','free','pack')),
  sheet INTEGER,
  prompt_ids TEXT NOT NULL,
  free INTEGER NOT NULL CHECK(free IN (0,1)),
  sha256 TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  admin INTEGER NOT NULL DEFAULT 0 CHECK(admin IN (0,1)),
  ink TEXT CHECK(ink IN ('blue','black')),
  notebook INTEGER CHECK(notebook IN (0,1)),
  two_sided INTEGER CHECK(two_sided IN (0,1)),
  UNIQUE(writer_id, sha256)
);
INSERT INTO adult_uploads_new SELECT id,writer_id,kind,sheet,prompt_ids,free,sha256,r2_key,received_at,admin,ink,notebook,two_sided FROM adult_uploads;
DROP TABLE adult_uploads;
ALTER TABLE adult_uploads_new RENAME TO adult_uploads;
CREATE INDEX adult_uploads_writer ON adult_uploads(writer_id);
