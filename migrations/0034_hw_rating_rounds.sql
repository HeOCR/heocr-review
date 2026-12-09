-- Handwriting rating, round format v1 (heocr-hw's spec, 2026-12-09; docs/runbooks/hw-rating.md). Replaces the
-- 0033 session, item, trial and answer tables, which held no rows in production when this was written. The rater
-- roster and invites stay.
DROP TABLE IF EXISTS hw_rating_answers;
DROP TABLE IF EXISTS hw_rating_trials;
DROP TABLE IF EXISTS hw_rating_items;
DROP TABLE IF EXISTS hw_rating_sessions;

-- One round from round.json. round_sha256 pins the round.json bytes; manifest_sha256 is the round's own field, verbatim.
CREATE TABLE hw_rating_rounds (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  round_sha256 TEXT NOT NULL CHECK(length(round_sha256) = 64),
  manifest_sha256 TEXT,
  status TEXT NOT NULL CHECK(status IN ('staged', 'open', 'closed')),
  trials INTEGER NOT NULL CHECK(trials > 0),
  imported_at TEXT NOT NULL
);

-- Each image path of the round, stored privately in R2.
CREATE TABLE hw_rating_images (
  round_id TEXT NOT NULL,
  path TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK(content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  width INTEGER NOT NULL CHECK(width > 0),
  height INTEGER NOT NULL CHECK(height > 0),
  PRIMARY KEY(round_id, path)
);

-- A task of round.json, or a hidden repeat of one (repeat = 1, same task_id). meta_json keeps the task's other fields
-- (anchor, question, …) for the export; raters never see it.
CREATE TABLE hw_rating_trials (
  round_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK(position > 0),
  task_id TEXT NOT NULL,
  repeat INTEGER NOT NULL DEFAULT 0 CHECK(repeat IN (0, 1)),
  type TEXT NOT NULL CHECK(type IN ('pair', 'line', 'sheet')),
  image_a TEXT NOT NULL,
  image_b TEXT,
  text TEXT,
  cells INTEGER,
  grid_cols INTEGER,
  grid_rows INTEGER,
  labels TEXT,
  cell_order TEXT CHECK(cell_order IS NULL OR cell_order IN ('rtl', 'ltr')),
  meta_json TEXT NOT NULL DEFAULT '{}',
  CHECK((type = 'pair') = (image_b IS NOT NULL)),
  CHECK((type = 'sheet') = (cells IS NOT NULL)),
  PRIMARY KEY(round_id, position),
  UNIQUE(round_id, task_id, repeat)
);

-- Each rater's own random order of the round's trials, written once when the rater first opens the round.
CREATE TABLE hw_rating_order (
  round_id TEXT NOT NULL,
  rater_id TEXT NOT NULL,
  step INTEGER NOT NULL CHECK(step > 0),
  position INTEGER NOT NULL,
  PRIMARY KEY(round_id, rater_id, step),
  UNIQUE(round_id, rater_id, position)
);

-- One row per rater and step; the last answer wins and `changed` counts how often a given answer was replaced.
-- choice (pair): 0 = image a, 1 = image b, 2 = about the same, as logical images whatever side they were shown on;
-- swapped = 1 when image b was shown first. readable and realism (line); realism and bad_cells, a JSON array of cell
-- indexes into the task's labels (sheet). All answer fields are NULL when skipped and after going back.
CREATE TABLE hw_rating_answers (
  round_id TEXT NOT NULL,
  rater_id TEXT NOT NULL,
  step INTEGER NOT NULL,
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  choice INTEGER CHECK(choice IS NULL OR choice IN (0, 1, 2)),
  readable INTEGER CHECK(readable IS NULL OR readable IN (0, 1)),
  realism INTEGER CHECK(realism IS NULL OR realism BETWEEN 1 AND 5),
  bad_cells TEXT,
  skipped INTEGER NOT NULL DEFAULT 0 CHECK(skipped IN (0, 1)),
  broken INTEGER NOT NULL DEFAULT 0 CHECK(broken IN (0, 1)),
  swapped INTEGER NOT NULL DEFAULT 0 CHECK(swapped IN (0, 1)),
  changed INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  answered_at INTEGER,
  PRIMARY KEY(round_id, rater_id, step)
);
