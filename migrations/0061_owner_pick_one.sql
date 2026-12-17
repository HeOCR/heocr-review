-- Owner-only pick-one review: choose between two readings of a private TRAIN line crop.
-- Crops stay inside their verified slice tar in TRAIN_CAPTURE_MEDIA; the Worker range-reads and re-hashes each one.
-- Nothing here is ever public: no public flag, no export endpoint, owner account only.
CREATE TABLE pick_slices (
  round TEXT NOT NULL CHECK(round GLOB '[a-z0-9]*' AND length(round) BETWEEN 3 AND 64),
  slice INTEGER NOT NULL CHECK(slice BETWEEN 0 AND 999),
  tar_sha256 TEXT NOT NULL CHECK(length(tar_sha256)=64),
  tar_size INTEGER NOT NULL CHECK(tar_size BETWEEN 1 AND 268435456),
  package_sha256 TEXT NOT NULL CHECK(length(package_sha256)=64),
  items INTEGER NOT NULL CHECK(items BETWEEN 1 AND 5000),
  active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
  PRIMARY KEY(round,slice)
);
CREATE TABLE pick_items (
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
  FOREIGN KEY(round,slice) REFERENCES pick_slices(round,slice)
);
CREATE UNIQUE INDEX pick_order ON pick_items(round,slice,ord);
CREATE TABLE pick_answers (
  item_id TEXT NOT NULL REFERENCES pick_items(id),
  reviewer_id TEXT NOT NULL REFERENCES reviewers(id),
  choice TEXT NOT NULL CHECK(choice IN ('A','Gemini','neither')),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=1000),
  answered_at TEXT NOT NULL,
  PRIMARY KEY(item_id,reviewer_id)
);
