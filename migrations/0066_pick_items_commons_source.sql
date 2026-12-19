-- Public pick-one rounds can credit a Wikimedia Commons file page as well as an archive.org scan. SQLite cannot widen
-- a column CHECK in place, so pick_items is rebuilt with the CHECK widened to exactly those two hosts and every row
-- kept. pick_answers and pick_leases reference pick_items, and dropping a referenced table fails the commit even with
-- deferred keys, so their rows are parked in plain tables, emptied, and put back once the new table is in place.
CREATE TABLE pick_answers_park AS SELECT * FROM pick_answers;
CREATE TABLE pick_leases_park AS SELECT * FROM pick_leases;
DELETE FROM pick_answers;
DELETE FROM pick_leases;

CREATE TABLE pick_items_v2 (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 3 AND 80),
  round TEXT NOT NULL,
  slice INTEGER NOT NULL,
  ord INTEGER NOT NULL CHECK(ord>=0),
  line_id TEXT NOT NULL,
  crop_sha256 TEXT NOT NULL CHECK(length(crop_sha256)=64),
  crop_offset INTEGER NOT NULL CHECK(crop_offset>=0),
  crop_size INTEGER NOT NULL CHECK(crop_size BETWEEN 1 AND 4194304),
  reading_a TEXT NOT NULL CHECK(length(reading_a) BETWEEN 1 AND 2000),
  reading_gemini TEXT NOT NULL CHECK(length(reading_gemini) BETWEEN 1 AND 2000),
  diff TEXT NOT NULL CHECK(json_valid(diff)),
  type TEXT NOT NULL,
  category TEXT NOT NULL,
  letter_pairs TEXT NOT NULL CHECK(json_valid(letter_pairs)),
  source_url TEXT CHECK(source_url IS NULL OR source_url GLOB 'https://archive.org/*' OR source_url GLOB 'https://commons.wikimedia.org/*'),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  FOREIGN KEY(round,slice) REFERENCES pick_slices(round,slice)
);
INSERT INTO pick_items_v2(id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs,source_url,active)
  SELECT id,round,slice,ord,line_id,crop_sha256,crop_offset,crop_size,reading_a,reading_gemini,diff,type,category,letter_pairs,source_url,active FROM pick_items;
DROP TABLE pick_items;
ALTER TABLE pick_items_v2 RENAME TO pick_items;
CREATE UNIQUE INDEX pick_order ON pick_items(round,slice,ord);
CREATE INDEX pick_items_line ON pick_items(line_id);
INSERT INTO pick_answers SELECT * FROM pick_answers_park;
INSERT INTO pick_leases SELECT * FROM pick_leases_park;
DROP TABLE pick_answers_park;
DROP TABLE pick_leases_park;
