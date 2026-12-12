-- Reference correction (docs/runbooks/ref-correct.md). Private pages, one assigned owner per round. Images are in the
-- protected bucket under image_key; nothing here is served to anyone else.
CREATE TABLE ref_correct_rounds (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256) = 64),
  reviewer_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed')),
  imported_at TEXT NOT NULL
);
CREATE TABLE ref_correct_pages (
  round_id TEXT NOT NULL REFERENCES ref_correct_rounds(id),
  page_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  image_key TEXT NOT NULL,
  image_type TEXT NOT NULL CHECK(image_type IN ('image/png', 'image/jpeg', 'image/webp')),
  image_sha256 TEXT NOT NULL CHECK(length(image_sha256) = 64),
  width INTEGER NOT NULL CHECK(width > 0),
  height INTEGER NOT NULL CHECK(height > 0),
  -- [{id,label,version}] in the order of each line's variants.
  readers_json TEXT NOT NULL,
  PRIMARY KEY (round_id, page_id),
  UNIQUE (round_id, position)
);
CREATE TABLE ref_correct_lines (
  round_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  n INTEGER NOT NULL CHECK(n >= 1),
  kind TEXT NOT NULL CHECK(kind IN ('text', 'table')),
  box_json TEXT,
  variants_json TEXT NOT NULL,
  proposed TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('agreed', 'numbers', 'text', 'single')),
  spread REAL NOT NULL,
  PRIMARY KEY (round_id, page_id, n),
  FOREIGN KEY (round_id, page_id) REFERENCES ref_correct_pages(round_id, page_id)
);
-- The owner's text for a line. Empty text removes the line; a newline adds lines; unreadable marks the whole line.
CREATE TABLE ref_correct_answers (
  round_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  text TEXT NOT NULL CHECK(length(text) <= 4000),
  unreadable INTEGER NOT NULL DEFAULT 0 CHECK(unreadable IN (0, 1)),
  source TEXT NOT NULL CHECK(source IN ('accepted', 'chip', 'edited', 'bulk')),
  revision INTEGER NOT NULL CHECK(revision >= 1),
  saved_at INTEGER NOT NULL,
  PRIMARY KEY (round_id, page_id, n),
  FOREIGN KEY (round_id, page_id, n) REFERENCES ref_correct_lines(round_id, page_id, n)
);
