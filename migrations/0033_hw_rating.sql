-- Handwriting realism rating (docs/runbooks/hw-rating.md): a private, invite-only rater roster, sessions of glyph and
-- line trials (pairwise or a 1-5 score), and one answer row per rater and trial. Item metadata stays server-side.
CREATE TABLE hw_raters (
  reviewer_id TEXT PRIMARY KEY,
  added_at INTEGER NOT NULL,
  invite_sha256 TEXT
);

-- Only the SHA-256 of an invite code is stored. A code admits one signed-in reviewer, once, before it expires.
CREATE TABLE hw_rating_invites (
  invite_sha256 TEXT PRIMARY KEY CHECK(length(invite_sha256) = 64),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  claimed_by TEXT,
  claimed_at INTEGER
);

CREATE TABLE hw_rating_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256) = 64),
  status TEXT NOT NULL CHECK(status IN ('staged', 'open', 'closed')),
  trials INTEGER NOT NULL CHECK(trials > 0),
  imported_at TEXT NOT NULL
);

CREATE TABLE hw_rating_items (
  session_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  unit TEXT NOT NULL CHECK(unit IN ('glyph', 'line')),
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK(content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  meta_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY(session_id, item_id)
);

CREATE TABLE hw_rating_trials (
  session_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK(position > 0),
  trial_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('pair', 'score')),
  unit TEXT NOT NULL CHECK(unit IN ('glyph', 'line')),
  item_a TEXT NOT NULL,
  item_b TEXT,
  prompt TEXT,
  CHECK((kind = 'pair') = (item_b IS NOT NULL)),
  PRIMARY KEY(session_id, position),
  UNIQUE(session_id, trial_id)
);

-- value: for a pair 0 = item_a, 1 = item_b, 2 = tie (logical items, whatever side they were shown on);
-- for a score 1-5. NULL when skipped, and after an undo. swapped = 1 when item_b was shown first.
CREATE TABLE hw_rating_answers (
  session_id TEXT NOT NULL,
  rater_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  value INTEGER CHECK(value IS NULL OR value BETWEEN 0 AND 5),
  skipped INTEGER NOT NULL DEFAULT 0 CHECK(skipped IN (0, 1)),
  flagged INTEGER NOT NULL DEFAULT 0 CHECK(flagged IN (0, 1)),
  swapped INTEGER NOT NULL DEFAULT 0 CHECK(swapped IN (0, 1)),
  latency_ms INTEGER,
  answered_at INTEGER,
  PRIMARY KEY(session_id, rater_id, position)
);
